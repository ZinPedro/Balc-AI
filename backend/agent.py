import asyncio
import json
import logging
import os
import re
from typing import Any, Literal, Optional
from urllib.parse import quote, quote_plus

import httpx
from google import genai
from google.genai import types

from http_executor import (
    execute_client_action,
    fetch_consultative_context,
    find_action,
    sanitize_action_payload,
)
from schemas import BalcRequest, BalcResponse, LLMDecision, SiteAction, SiteManifest

logger = logging.getLogger("balc.agent")

ProviderName = Literal["groq", "cerebras", "openrouter", "gemini", "fallback_local"]

FAST_GEMINI_MODELS = [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash",
]

# Provedores OpenAI-compatíveis em ordem de prioridade (todos têm camada gratuita)
OPENAI_COMPAT_PROVIDERS = [
    {
        "name": "groq",
        "env_key": "GROQ_API_KEY",
        "url": "https://api.groq.com/openai/v1/chat/completions",
        "default_model": "llama-3.3-70b-versatile",
        "model_env": "BALC_GROQ_MODEL",
    },
    {
        "name": "cerebras",
        "env_key": "CEREBRAS_API_KEY",
        "url": "https://api.cerebras.ai/v1/chat/completions",
        "default_model": "llama-3.3-70b",
        "model_env": "BALC_CEREBRAS_MODEL",
    },
    {
        "name": "openrouter",
        "env_key": "OPENROUTER_API_KEY",
        "url": "https://openrouter.ai/api/v1/chat/completions",
        "default_model": "meta-llama/llama-3.3-70b-instruct:free",
        "model_env": "BALC_OPENROUTER_MODEL",
    },
]

_gemini_client_cache: dict[str, genai.Client] = {}
_openai_http_client: Optional[httpx.AsyncClient] = None
_JSON_FENCE_PATTERN = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def _get_openai_http_client() -> httpx.AsyncClient:
    global _openai_http_client
    if _openai_http_client is None or _openai_http_client.is_closed:
        _openai_http_client = httpx.AsyncClient(timeout=6.0)
    return _openai_http_client


def _get_gemini_client(api_key: str) -> genai.Client:
    """Reaproveita o cliente HTTP do Gemini para evitar handshake TLS a cada turno."""
    if api_key not in _gemini_client_cache:
        _gemini_client_cache[api_key] = genai.Client(
            api_key=api_key,
            http_options=types.HttpOptions(
                timeout=6_000,
                retry_options=types.HttpRetryOptions(attempts=1),
            ),
        )
    return _gemini_client_cache[api_key]


def _get_gemini_model_chain() -> list[str]:
    preferred = os.getenv("BALC_GEMINI_MODEL", "gemini-3.5-flash-lite").strip()
    chain = [preferred] if preferred else []
    for m in FAST_GEMINI_MODELS:
        if m not in chain:
            chain.append(m)
    return chain


def _parse_llm_decision(raw_content: str) -> LLMDecision:
    cleaned = _JSON_FENCE_PATTERN.sub("", (raw_content or "").strip())
    parsed = json.loads(cleaned)
    if isinstance(parsed, dict) and isinstance(parsed.get("dados_coletados_json"), dict):
        parsed["dados_coletados_json"] = json.dumps(parsed["dados_coletados_json"], ensure_ascii=False)
    return LLMDecision.model_validate(parsed)


async def _call_openai_compatible(
    provider_cfg: dict[str, str],
    api_key: str,
    turn_input: str,
    system_instruction: str,
) -> LLMDecision:
    model = os.getenv(provider_cfg["model_env"], provider_cfg["default_model"]).strip()
    schema_str = json.dumps(LLMDecision.model_json_schema(), ensure_ascii=False)
    json_system = (
        f"{system_instruction}\n\n"
        f"FORMATO DE SAÍDA OBRIGATÓRIO: Responda EXCLUSIVAMENTE com um objeto JSON válido "
        f"seguindo exatamente este schema:\n{schema_str}"
    )

    payload: dict[str, Any] = {
        "model": model,
        "messages": [
            {"role": "system", "content": json_system},
            {"role": "user", "content": turn_input},
        ],
        "temperature": 0.3,
        "response_format": {"type": "json_object"},
    }

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    client = _get_openai_http_client()
    resp = await client.post(provider_cfg["url"], json=payload, headers=headers)
    resp.raise_for_status()
    content = resp.json()["choices"][0]["message"]["content"]
    return _parse_llm_decision(content)


def _call_gemini_sync(
    api_key: str,
    turn_input: str,
    system_instruction: str,
) -> LLMDecision:
    client = _get_gemini_client(api_key)
    last_error: Optional[Exception] = None

    for model_name in _get_gemini_model_chain():
        try:
            interaction = client.interactions.create(
                model=model_name,
                input=turn_input,
                system_instruction=system_instruction,
                response_format={
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": LLMDecision.model_json_schema(),
                },
                store=False,
            )
            return _parse_llm_decision(interaction.output_text)
        except Exception as exc:
            logger.warning("Falha no modelo Gemini '%s': %s", model_name, exc)
            last_error = exc
            continue

    raise RuntimeError(f"Gemini indisponível: {last_error}")


async def _run_llm_cascade(
    turn_input: str,
    system_instruction: str,
) -> tuple[Optional[LLMDecision], ProviderName]:
    """Tenta provedores na ordem: Groq -> Cerebras -> OpenRouter -> Gemini."""
    for cfg in OPENAI_COMPAT_PROVIDERS:
        key = os.getenv(cfg["env_key"], "").strip()
        if not key or key.startswith("sua_chave"):
            continue
        try:
            decision = await _call_openai_compatible(cfg, key, turn_input, system_instruction)
            return decision, cfg["name"]  # type: ignore[return-value]
        except Exception as exc:
            logger.warning("Provedor '%s' falhou, tentando próximo da cascata: %s", cfg["name"], exc)
            continue

    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    if gemini_key and not gemini_key.startswith("sua_chave"):
        try:
            decision = await asyncio.to_thread(
                _call_gemini_sync,
                gemini_key,
                turn_input,
                system_instruction,
            )
            return decision, "gemini"
        except Exception as exc:
            logger.warning("Provedor 'gemini' falhou: %s", exc)

    logger.error("Todos os provedores de LLM falharam ou não estão configurados; ativando fallback_local.")
    return None, "fallback_local"


def _build_system_instruction(manifest: SiteManifest, consultative_context: Optional[str]) -> str:
    if not manifest.actions:
        return f"""
{manifest.persona}

MODO ATUAL: Atendimento Livre (BALC ainda NÃO acoplado a nenhum site cliente).

REGRAS DE OURO DE ACESSIBILIDADE DO BALC:
1. INFORMAÇÃO AOS POUCOS: Dê uma explicação ou faça APENAS UMA pergunta por resposta.
2. CLAREZA: Use frases curtas, acolhedoras e sem jargões técnicos (máximo 2 a 3 frases).
3. BOTÕES CONTEXTUAIS: Sugira de 2 a 3 opções curtas em `opcoes_botoes` que ajudem o usuário a continuar a conversa atual (ex: aprofundar uma dúvida, seguir no planejamento, resumir o plano).
4. NÃO INVENTE LOJA OU CATÁLOGO: Como nenhum site está acoplado agora, NÃO ofereça ações de "criar anúncio", "buscar no catálogo" ou "fazer login", a menos que o usuário pergunte como isso funciona em teoria.
5. PLANEJAMENTO CONSULTIVO: Se o usuário quiser planejar algo (uma compra, uma venda, uma tarefa do dia), ajude-o passo a passo, organizando as ideias em `dados_coletados_json` apenas se fizer sentido para o planejamento.
""".strip()

    def _serialize_field(field) -> dict[str, Any]:
        item = {
            "name": field.name,
            "label": field.label,
            "type": field.type,
            "required": field.required,
            "description": field.description,
        }
        if field.default is not None:
            item["default"] = field.default
        if field.options:
            item["options"] = field.options
        return item

    actions_summary = [
        {
            "id": a.id,
            "name": a.name,
            "description": a.description,
            "requires_auth": a.requires_auth,
            "consultative_hint": a.consultative_hint,
            "fields": [_serialize_field(f) for f in a.fields],
        }
        for a in manifest.actions
    ]

    routes_summary = [
        {
            "id": r.id,
            "name": r.name,
            "path": r.path,
            "description": r.description,
            "requires_auth": r.requires_auth,
        }
        for r in manifest.routes
    ]

    routes_block = ""
    if routes_summary:
        routes_block = (
            "\n7. NAVEGAÇÃO NO SITE (CO-NAVEGAÇÃO):\n"
            "   - Você pode navegar a página principal do site para mostrar telas reais ao usuário enquanto conversa.\n"
            "   - Sempre que o usuário pedir para abrir/ver uma página ou iniciar uma tarefa ligada a uma tela "
            "(ex: ver ofertas, meus anúncios, favoritos, perfil, produtores, anunciar, início), preencha `navegar_para` "
            "com o `path` exato da lista abaixo (pode incluir query string como `/mercado?q=soja` quando fizer sentido) "
            "e explique em 1 frase o que está aparecendo na tela.\n"
            "   - Se o usuário pedir para EDITAR ou abrir um lote específico dele (ex: 'editar o lote de café', "
            "'editar o lote de 100 sacas'), consulte `contexto_site.meusAnuncios`. Se encontrar um anúncio correspondente, "
            "preencha `navegar_para` com `/anuncios/{id}/editar` usando o `id` exato desse anúncio. Se houver mais de um "
            "anúncio parecido e ficar ambíguo, pergunte qual deles ele quer editar listando os títulos em `opcoes_botoes`.\n"
            "   - Se uma página exigir `requires_auth=true` e `usuario_autenticado=false`, peça para entrar na conta primeiro.\n"
            "   - Se não precisar mudar de página neste turno, deixe `navegar_para` como `null`.\n"
        )

    routes_section = (
        f"\nPÁGINAS DO SITE QUE VOCÊ PODE ABRIR:\n{json.dumps(routes_summary, ensure_ascii=False, indent=2)}\n"
        if routes_summary
        else ""
    )

    return f"""
{manifest.persona}

Você está acoplado ao site: "{manifest.site_name}".

REGRAS DE OURO DE ACESSIBILIDADE DO BALC:
1. INFORMAÇÃO AOS POUCOS: Faça APENAS UMA pergunta ou apresente UMA decisão por resposta.
2. CLAREZA: Use frases curtas, acolhedoras e sem jargões técnicos (máximo 2 a 3 frases).
3. BOTÕES GIGANTES: Sempre sugira de 2 a 4 opções curtas em `opcoes_botoes` para que o usuário possa tocar, falar ou escrever.
4. CONSULTORIA E PREENCHIMENTO NATURAL:
   - Se houver contexto de mercado/referência abaixo e o usuário precisar decidir um valor ou plano, ajude-o com conselhos práticos e sugira opções claras em `opcoes_botoes`.
   - Quando um campo tiver `options`, converta a fala natural do usuário para o valor exato da lista (ex: "café" -> "CAFE"). Se um campo tiver `default`, não incomode o usuário perguntando por ele a menos que ele mencione.
5. SEGURANÇA DE SENHA (ZERO-LEAK):
   - NUNCA peça para o usuário falar ou escrever a senha no chat comum.
   - Se o usuário quiser entrar na conta (ou se uma ação exigir `requires_auth=true` e `usuario_autenticado=false`), primeiro pergunte o identificador ({manifest.auth.identifier_label}).
   - Assim que ele informar o identificador, devolva `modo_entrada="senha_cofre"`, `acao_atual="autenticar"` e `identificador_login` preenchido, avisando: "Agora digite sua senha na caixa segura abaixo."
   - Se o usuário quiser criar uma conta (`cadastrar_conta`), colete apenas os campos sem senha (`name`, `email`, `phone`, `intent`). Assim que todos estiverem em `dados_coletados_json`, NÃO peça confirmação nem senha no chat: devolva `modo_entrada="senha_cofre"`, `acao_atual="cadastrar_conta"` e `identificador_login` com o e-mail, avisando: "Agora crie sua senha (mínimo 8 caracteres) na caixa segura abaixo para finalizar seu cadastro."
6. CONFIRMAÇÃO EXPLÍCITA E CAMPOS OPCIONAIS (HUMAN-IN-THE-LOOP):
   - Pergunte os campos da ação na ordem do manifesto, INCLUSIVE os campos opcionais (`required=false`), oferecendo o botão "Pular (deixar em branco)" em `opcoes_botoes` nos opcionais.
   - Só avance para `modo_entrada="confirmacao"` depois que todos os obrigatórios (`required=true`) estiverem preenchidos e os opcionais tiverem sido perguntados (ou pulados pelo usuário).
   - Quando estiver pronto para confirmar, resuma os dados de forma simples, defina `modo_entrada="confirmacao"`, `opcoes_botoes=["Confirmar", "Alterar dados", "Cancelar"]` e `executar_acao_confirmada=false`.
   - Somente quando o usuário confirmar explicitamente no turno seguinte ("Confirmar", "Sim", "Pode enviar"), defina `executar_acao_confirmada=true`.
   - Se o próximo campo a perguntar tiver `type="file"`, peça ao usuário para escolher/enviar o arquivo e defina `modo_entrada="arquivo"` (se for opcional, ofereça também a opção "Pular" em `opcoes_botoes`).
   - Em fluxos de edição ou envio de múltiplas fotos (`enviar_midia_anuncio`, `editar_perfil`), NUNCA encerre a edição sozinho após a primeira alteração: pergunte sempre se o usuário quer adicionar/alterar mais alguma coisa e só conclua quando ele disser que terminou.{routes_block}

AÇÕES DISPONÍVEIS NESTE SITE:
{json.dumps(actions_summary, ensure_ascii=False, indent=2)}
{routes_section}
CONTEXTO CONSULTIVO ATUAL:
{consultative_context or "Nenhum dado prévio consultado neste turno."}
""".strip()


def _sanitize_route(raw_path: Optional[str]) -> Optional[str]:
    """Permite apenas rotas relativas seguras da mesma origem (ex: '/mercado?q=soja')."""
    if not raw_path or not isinstance(raw_path, str):
        return None
    cleaned = raw_path.strip()
    if not cleaned.startswith("/") or cleaned.startswith("//"):
        return None
    if any(ch in cleaned for ch in ("\r", "\n")):
        return None
    return cleaned[:500]


def _format_route_template(
    template: Optional[str],
    params: dict[str, Any],
    items: Optional[list[dict[str, Any]]] = None,
) -> Optional[str]:
    """Substitui placeholders como {q} ou {id} na rota definida no manifesto."""
    if not template:
        return None
    first_item = items[0] if items and isinstance(items[0], dict) else {}

    path_part, sep, query_part = template.partition("?")

    def _lookup(key: str) -> Optional[str]:
        val = params.get(key)
        if val is None or val == "":
            val = first_item.get(key)
        if val is None or val == "":
            return None
        return str(val).strip()

    missing_path = False

    def _replace_path(match: re.Match[str]) -> str:
        nonlocal missing_path
        val = _lookup(match.group(1))
        if not val:
            missing_path = True
            return ""
        return quote(val, safe="")

    resolved_path = re.sub(r"\{([a-zA-Z0-9_]+)\}", _replace_path, path_part)
    if missing_path:
        return None

    if not sep:
        return _sanitize_route(resolved_path)

    missing_query = False

    def _replace_query(match: re.Match[str]) -> str:
        nonlocal missing_query
        val = _lookup(match.group(1))
        if not val:
            missing_query = True
            return ""
        return quote_plus(val)

    resolved_query = re.sub(r"\{([a-zA-Z0-9_]+)\}", _replace_query, query_part)
    if missing_query:
        return _sanitize_route(resolved_path)

    return _sanitize_route(f"{resolved_path}?{resolved_query}")


def _parse_collected_json(
    raw_json: str,
    previous: dict[str, Any],
    *,
    action_cleared: bool = False,
) -> dict[str, Any]:
    if action_cleared:
        return {}
    merged = dict(previous)
    try:
        parsed = json.loads(raw_json)
        if isinstance(parsed, dict):
            for k, v in parsed.items():
                if v is None or v == "":
                    merged.pop(k, None)
                else:
                    merged[k] = v
    except Exception:
        pass
    return merged


def _fallback_local_decision(req: BalcRequest, manifest: SiteManifest) -> BalcResponse:
    """Fallback determinístico se nenhum provedor de IA estiver configurado ou todos estiverem ocupados."""
    txt = req.texto_usuario.strip()
    lower = txt.lower()
    is_authenticated = bool(req.token_usuario and req.token_usuario.strip())

    if lower in ("cancelar", "voltar", "sair", "voltar ao início", "voltar ao inicio"):
        return BalcResponse(
            mensagem_balconista="Tudo bem! Cancelei o passo anterior. Como posso te ajudar agora?",
            modo_entrada="normal",
            opcoes_botoes=manifest.initial_options or ["Começar de novo"],
            acao_atual=None,
            acao_pendente=None,
            dados_coletados={},
            origem_motor="fallback_local",
        )

    if manifest.auth.enabled and ("entrar" in lower or "login" in lower or "conta" in lower):
        return BalcResponse(
            mensagem_balconista=(
                f"Claro! Para entrar na sua conta em {manifest.site_name}, "
                f"qual é {manifest.auth.identifier_label}?"
            ),
            modo_entrada="normal",
            opcoes_botoes=["Cancelar"],
            acao_atual="autenticar",
            acao_pendente=req.acao_pendente,
            dados_coletados=req.dados_coletados,
            origem_motor="fallback_local",
        )

    if manifest.auth.enabled and req.acao_atual == "autenticar" and not is_authenticated:
        return BalcResponse(
            mensagem_balconista="Encontrei seu acesso! Agora digite sua senha na caixa segura abaixo. Ela vai direto para o site, sem passar pela IA.",
            modo_entrada="senha_cofre",
            opcoes_botoes=["Cancelar"],
            acao_atual="autenticar",
            acao_pendente=req.acao_pendente,
            identificador_login=txt,
            dados_coletados=req.dados_coletados,
            origem_motor="fallback_local",
        )

    return BalcResponse(
        mensagem_balconista=(
            "Nossos servidores de inteligência estão um pouco ocupados neste segundo. "
            "Pode tentar enviar novamente ou tocar em uma das opções abaixo!"
        ),
        modo_entrada="normal",
        opcoes_botoes=manifest.initial_options or ["Tentar novamente"],
        acao_atual=req.acao_atual,
        acao_pendente=req.acao_pendente,
        dados_coletados=req.dados_coletados,
        origem_motor="fallback_local",
    )


def _error_recovery_state(
    feedback: str,
    action: SiteAction,
    dados: dict[str, Any],
) -> tuple[str, list[str], Optional[str], dict[str, Any]]:
    """Define botões e estado adequados conforme o tipo de erro da API."""
    lower = feedback.lower()
    if "sessão expirou" in lower or "entrar na sua conta" in lower:
        return "normal", ["Entrar na minha conta", "Voltar ao início"], None, {}
    if "não consegui concluir agora" in lower:
        return "confirmacao", ["Confirmar", "Alterar dados", "Cancelar"], action.id, dados
    if not action.fields:
        return "normal", ["Tentar novamente", "Voltar ao início"], None, {}
    return "normal", ["Corrigir dado", "Cancelar"], action.id, dados


def _success_action_response(
    manifest: SiteManifest,
    action: SiteAction,
    itens: list[dict[str, Any]],
    feedback: str,
    post_nav: Optional[str],
    provider_used: str,
) -> BalcResponse:
    """Após criar um anúncio, encadeia direto para envio opcional de fotos/vídeos."""
    if action.id in ("criar_anuncio", "criar_anuncio_animal") and itens:
        created_id = itens[0].get("id") if isinstance(itens[0], dict) else None
        media_action = find_action(manifest, "enviar_midia_anuncio")
        if created_id and media_action:
            return BalcResponse(
                mensagem_balconista=(
                    "Lote publicado com sucesso! Quer enviar fotos ou vídeos desse anúncio agora? "
                    "Se preferir, clique em Pular (opcional) para concluir."
                ),
                modo_entrada="arquivo",
                opcoes_botoes=["Pular (opcional)"],
                acao_atual="enviar_midia_anuncio",
                acao_pendente=None,
                dados_coletados={"id": str(created_id)},
                arquivo_campo={
                    "name": "arquivo",
                    "label": "Fotos ou vídeos do lote (opcional)",
                    "accept": "image/*,video/*",
                    "upload_endpoint": f"/api/vendedor/anuncios/{created_id}/midias",
                    "required": False,
                },
                acao_concluida=True,
                itens_catalogo=[],
                navegar_para=None,
                origem_motor=provider_used,
            )

    return BalcResponse(
        mensagem_balconista=feedback,
        modo_entrada="normal",
        opcoes_botoes=manifest.initial_options or ["Começar de novo"],
        acao_atual=None,
        acao_pendente=None,
        dados_coletados={},
        acao_concluida=True,
        itens_catalogo=itens if action.method == "GET" else [],
        navegar_para=post_nav,
        origem_motor=provider_used,
    )


async def process_balc_turn(req: BalcRequest, manifest: SiteManifest) -> BalcResponse:
    is_authenticated = bool(req.token_usuario and req.token_usuario.strip())

    active_action = find_action(manifest, req.acao_atual)

    # Execução determinística quando o usuário clica/responde "Confirmar" na tela de confirmação
    if (
        req.modo_entrada_anterior == "confirmacao"
        and active_action
        and active_action.method != "GET"
    ):
        clean_confirm = req.texto_usuario.strip().lower().rstrip(".!")
        if clean_confirm in {
            "confirmar",
            "sim",
            "sim, pode confirmar",
            "pode confirmar",
            "pode enviar",
            "pode publicar",
            "confirmar envio",
            "ok",
            "tudo certo",
        }:
            if active_action.requires_auth and not is_authenticated:
                return BalcResponse(
                    mensagem_balconista=(
                        f"Para continuar com '{active_action.name}', você precisa entrar na sua conta em "
                        f"{manifest.site_name}. Qual é {manifest.auth.identifier_label}?"
                    ),
                    modo_entrada="normal",
                    opcoes_botoes=["Cancelar"],
                    acao_atual="autenticar",
                    acao_pendente=active_action.id,
                    dados_coletados=req.dados_coletados,
                    acao_concluida=False,
                    itens_catalogo=[],
                    navegar_para=None,
                    origem_motor="fallback_local",
                )

            sanitized_dados, missing_labels = sanitize_action_payload(active_action, req.dados_coletados)
            if not missing_labels:
                ok, itens, feedback = await execute_client_action(
                    manifest, active_action, sanitized_dados, req.token_usuario
                )
                post_nav = (
                    _format_route_template(active_action.success_route, sanitized_dados, itens)
                    if ok
                    else None
                )
                if ok:
                    return _success_action_response(
                        manifest, active_action, itens, feedback, post_nav, "fallback_local"
                    )
                err_modo, err_botoes, err_acao, err_dados = _error_recovery_state(
                    feedback, active_action, req.dados_coletados
                )
                return BalcResponse(
                    mensagem_balconista=feedback,
                    modo_entrada=err_modo,
                    opcoes_botoes=err_botoes,
                    acao_atual=err_acao,
                    acao_pendente=None,
                    dados_coletados=err_dados,
                    acao_concluida=False,
                    itens_catalogo=itens,
                    navegar_para=None,
                    origem_motor="fallback_local",
                )

    consultative_context = None
    if active_action:
        consultative_context = await fetch_consultative_context(
            manifest, active_action, req.dados_coletados, req.token_usuario
        )

    system_instruction = _build_system_instruction(manifest, consultative_context)

    recent_history = [f"{t.role}: {t.text}" for t in req.historico[-6:]]
    turn_input = (
        f"ESTADO ATUAL DA SESSÃO:\n"
        f"- usuario_autenticado: {is_authenticated}\n"
        f"- modo_entrada_anterior: {req.modo_entrada_anterior}\n"
        f"- acao_atual: {req.acao_atual}\n"
        f"- dados_coletados: {json.dumps(req.dados_coletados, ensure_ascii=False)}\n"
        f"- contexto_site: {json.dumps(req.contexto_site, ensure_ascii=False)}\n"
        f"- historico_recente: {json.dumps(recent_history, ensure_ascii=False)}\n\n"
        f"MENSAGEM ATUAL DO USUÁRIO:\n{req.texto_usuario}"
    )

    decision, provider_used = await _run_llm_cascade(turn_input, system_instruction)
    if decision is None:
        return _fallback_local_decision(req, manifest)

    action_cleared = req.acao_atual is not None and decision.acao_atual is None
    dados_atualizados = _parse_collected_json(
        decision.dados_coletados_json,
        req.dados_coletados,
        action_cleared=action_cleared,
    )

    target_action = find_action(manifest, decision.acao_atual)
    llm_nav = _sanitize_route(decision.navegar_para)

    # Bloqueio determinístico de autenticação para ações protegidas
    if target_action and target_action.requires_auth and not is_authenticated:
        if decision.executar_acao_confirmada or target_action.method == "GET":
            return BalcResponse(
                mensagem_balconista=(
                    f"Para continuar com '{target_action.name}', você precisa entrar na sua conta em "
                    f"{manifest.site_name}. Qual é {manifest.auth.identifier_label}?"
                ),
                modo_entrada="normal",
                opcoes_botoes=["Cancelar"],
                acao_atual="autenticar",
                acao_pendente=target_action.id,
                dados_coletados=dados_atualizados,
                acao_concluida=False,
                itens_catalogo=[],
                navegar_para=None,
                origem_motor=provider_used,
            )

    # Bloqueio determinístico antes de coletar dados de anúncio se a conta não for vendedor habilitado
    if (
        target_action
        and target_action.id in ("criar_anuncio", "criar_anuncio_animal")
        and is_authenticated
        and isinstance(req.contexto_site, dict)
        and "vendedorEstado" in req.contexto_site
    ):
        vendedor_estado = req.contexto_site.get("vendedorEstado")
        if vendedor_estado != "HABILITADO":
            if vendedor_estado == "PENDENTE":
                msg = (
                    "Sua solicitação de vendedor ainda está em análise. "
                    "Assim que for aprovada, você poderá anunciar sua safra aqui!"
                )
                rota = "/perfil"
                botoes = ["Ver meu perfil", "Buscar ofertas"]
                next_acao = None
                next_pendente = None
            elif vendedor_estado in ("SUSPENSO", "BANIDO"):
                msg = (
                    f"Sua conta de vendedor está com status {vendedor_estado.lower()} no momento. "
                    "Vou abrir seu perfil para você verificar os detalhes."
                )
                rota = "/perfil"
                botoes = ["Ver meu perfil", "Buscar ofertas"]
                next_acao = None
                next_pendente = None
            else:
                msg = (
                    "Antes de anunciar um lote, sua conta precisa ser habilitada como vendedor. "
                    "Abri a tela de habilitação, mas já podemos fazer tudo por aqui passo a passo agora! Qual é o seu CPF?"
                )
                rota = "/habilitar-vendedor"
                botoes = ["Cancelar", "Buscar ofertas"]
                next_acao = "habilitar_vendedor"
                next_pendente = target_action.id

            return BalcResponse(
                mensagem_balconista=msg,
                modo_entrada="normal",
                opcoes_botoes=botoes,
                acao_atual=next_acao,
                acao_pendente=next_pendente,
                dados_coletados={},
                acao_concluida=False,
                itens_catalogo=[],
                navegar_para=rota,
                origem_motor=provider_used,
            )

    # Cadastro de conta nunca deve ser executado no backend sem senha: abre o cofre direto no frontend
    if target_action and target_action.id == "cadastrar_conta":
        sanitized_reg, missing_reg = sanitize_action_payload(target_action, dados_atualizados)
        if not missing_reg:
            email_reg = str(sanitized_reg.get("email") or "").strip()
            return BalcResponse(
                mensagem_balconista=(
                    "Perfeito! Agora crie sua senha (mínimo de 8 caracteres) na caixa segura abaixo para finalizar seu cadastro."
                ),
                modo_entrada="senha_cofre",
                opcoes_botoes=["Cancelar"],
                acao_atual="cadastrar_conta",
                acao_pendente=req.acao_pendente,
                identificador_login=email_reg or decision.identificador_login,
                dados_coletados=sanitized_reg,
                acao_concluida=False,
                itens_catalogo=[],
                navegar_para=None,
                origem_motor=provider_used,
            )
        if decision.executar_acao_confirmada:
            campos = ", ".join(missing_reg)
            return BalcResponse(
                mensagem_balconista=f"Para criar sua conta, ainda preciso saber: {campos}.",
                modo_entrada="normal",
                opcoes_botoes=["Cancelar"],
                acao_atual="cadastrar_conta",
                acao_pendente=req.acao_pendente,
                dados_coletados=sanitized_reg,
                acao_concluida=False,
                itens_catalogo=[],
                navegar_para=llm_nav,
                origem_motor=provider_used,
            )

    # Quando o usuário conclui ou pula o envio de mídias (pular uma foto pula o grupo de fotos)
    if (
        req.acao_atual == "enviar_midia_anuncio"
        and req.texto_usuario.strip().lower().rstrip(".!") in {
            "concluir edição",
            "concluir",
            "finalizar",
            "pronto",
            "já terminei",
            "terminei",
            "só isso",
            "pular este anexo opcional",
            "pular (opcional)",
            "pular",
            "nao",
            "não",
        }
    ):
        return BalcResponse(
            mensagem_balconista="Edição de mídias concluída! Todas as suas fotos/vídeos já estão no anúncio.",
            modo_entrada="normal",
            opcoes_botoes=manifest.initial_options or ["Ver meus anúncios", "Anunciar safra"],
            acao_atual=None,
            acao_pendente=None,
            dados_coletados={},
            acao_concluida=True,
            itens_catalogo=[],
            navegar_para="/meus-anuncios",
            origem_motor="fallback_local",
        )

    # Quando FileUploadInput já fez o upload multipart direto para upload_endpoint, mantém na edição perguntando se quer enviar outra
    if (
        target_action
        and target_action.id == "enviar_midia_anuncio"
        and dados_atualizados.get("arquivo")
        and req.modo_entrada_anterior == "arquivo"
    ):
        anuncio_id = dados_atualizados.get("id")
        return BalcResponse(
            mensagem_balconista="Foto/vídeo anexado ao anúncio! Quer enviar mais uma foto ou vídeo, ou já terminou?",
            modo_entrada="normal",
            opcoes_botoes=["Enviar outra foto/vídeo", "Concluir edição"],
            acao_atual="enviar_midia_anuncio",
            acao_pendente=None,
            dados_coletados={"id": anuncio_id} if anuncio_id else {},
            acao_concluida=False,
            itens_catalogo=[],
            navegar_para=None,
            origem_motor=provider_used,
        )

    if decision.executar_acao_confirmada and target_action:
        sanitized_dados, missing_labels = sanitize_action_payload(target_action, dados_atualizados)

        # Impede bypass de confirmação (ex: prompt injection ou alucinação da LLM no 1º turno)
        if target_action.method != "GET" and req.modo_entrada_anterior != "confirmacao":
            if missing_labels:
                campos = ", ".join(missing_labels)
                return BalcResponse(
                    mensagem_balconista=f"Antes de confirmar, ainda preciso saber: {campos}.",
                    modo_entrada="normal",
                    opcoes_botoes=["Cancelar"],
                    acao_atual=target_action.id,
                    acao_pendente=None,
                    dados_coletados=sanitized_dados,
                    acao_concluida=False,
                    itens_catalogo=[],
                    navegar_para=llm_nav,
                    origem_motor=provider_used,
                )
            resumo = ", ".join(f"{k}: {v}" for k, v in sanitized_dados.items())
            return BalcResponse(
                mensagem_balconista=(
                    f"Confira os dados antes de concluir ({resumo}). Posso confirmar?"
                ),
                modo_entrada="confirmacao",
                opcoes_botoes=["Confirmar", "Alterar dados", "Cancelar"],
                acao_atual=target_action.id,
                acao_pendente=None,
                dados_coletados=sanitized_dados,
                acao_concluida=False,
                itens_catalogo=[],
                navegar_para=llm_nav,
                origem_motor=provider_used,
            )

        ok, itens, feedback = await execute_client_action(
            manifest, target_action, sanitized_dados, req.token_usuario
        )
        post_nav = (
            _format_route_template(target_action.success_route, sanitized_dados, itens)
            if ok
            else llm_nav
        )
        if ok:
            return _success_action_response(
                manifest, target_action, itens, feedback, post_nav, provider_used
            )
        err_modo, err_botoes, err_acao, err_dados = _error_recovery_state(
            feedback, target_action, dados_atualizados
        )
        return BalcResponse(
            mensagem_balconista=feedback,
            modo_entrada=err_modo,
            opcoes_botoes=err_botoes,
            acao_atual=err_acao,
            acao_pendente=None,
            dados_coletados=err_dados,
            acao_concluida=False,
            itens_catalogo=itens,
            navegar_para=llm_nav,
            origem_motor=provider_used,
        )

    if target_action and target_action.method == "GET":
        sanitized_dados, missing_labels = sanitize_action_payload(target_action, dados_atualizados)
        if not missing_labels:
            ok, itens, feedback = await execute_client_action(
                manifest, target_action, sanitized_dados, req.token_usuario
            )
            get_nav = (
                _format_route_template(
                    target_action.success_route or target_action.site_route,
                    sanitized_dados,
                    itens,
                )
                if ok
                else llm_nav
            )
            return BalcResponse(
                mensagem_balconista=feedback,
                modo_entrada="normal",
                opcoes_botoes=["Fazer outra busca", "Voltar ao início"],
                acao_atual=None,
                acao_pendente=None,
                dados_coletados={},
                acao_concluida=ok,
                itens_catalogo=itens,
                navegar_para=get_nav,
                origem_motor=provider_used,
            )

    # Garante que modo_entrada="senha_cofre" só seja ativado se o site suportar autenticação
    modo_saida = decision.modo_entrada
    identificador_saida = decision.identificador_login
    if modo_saida == "senha_cofre" and not manifest.auth.enabled:
        modo_saida = "normal"
        identificador_saida = None

    acao_pendente_saida = req.acao_pendente if decision.acao_atual == "autenticar" else None

    nav_saida = llm_nav
    if (
        not nav_saida
        and modo_saida != "senha_cofre"
        and target_action
        and target_action.site_route
        and req.acao_atual != target_action.id
        and (not target_action.requires_auth or is_authenticated)
    ):
        nav_saida = _sanitize_route(target_action.site_route)

    # Não redireciona a página enquanto o usuário precisa digitar a senha no Modo Cofre
    if modo_saida == "senha_cofre":
        nav_saida = None

    arquivo_campo_saida = None
    if modo_saida == "arquivo" and target_action:
        next_file_field = next(
            (
                f
                for f in target_action.fields
                if f.type == "file" and not dados_atualizados.get(f.name)
            ),
            None,
        )
        if next_file_field:
            resolved_upload_endpoint = next_file_field.upload_endpoint
            if resolved_upload_endpoint:
                for k, v in dados_atualizados.items():
                    if v is not None and f"{{{k}}}" in resolved_upload_endpoint:
                        resolved_upload_endpoint = resolved_upload_endpoint.replace(f"{{{k}}}", str(v).strip())
            arquivo_campo_saida = {
                "name": next_file_field.name,
                "label": next_file_field.label,
                "accept": next_file_field.accept or "image/*,.pdf",
                "upload_endpoint": resolved_upload_endpoint,
                "required": next_file_field.required,
            }
        else:
            modo_saida = "normal"
    elif modo_saida == "arquivo":
        modo_saida = "normal"

    return BalcResponse(
        mensagem_balconista=decision.mensagem_balconista,
        modo_entrada=modo_saida,
        opcoes_botoes=decision.opcoes_botoes,
        acao_atual=decision.acao_atual,
        acao_pendente=acao_pendente_saida,
        dados_coletados=dados_atualizados,
        identificador_login=identificador_saida,
        arquivo_campo=arquivo_campo_saida,
        acao_concluida=False,
        itens_catalogo=[],
        navegar_para=nav_saida,
        origem_motor=provider_used,
    )
