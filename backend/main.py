import asyncio
import base64
import logging
import os
import time
from collections import defaultdict, deque
from pathlib import Path

import edge_tts
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from google.genai import types as genai_types
from pydantic import BaseModel, Field

from agent import _get_gemini_client, _get_gemini_model_chain, process_balc_turn
from http_executor import list_available_manifests, load_manifest
from schemas import AllowedVoice, BalcRequest, BalcResponse, PublicSiteConfig

load_dotenv(Path(__file__).parent / ".env")

logger = logging.getLogger("balc.api")

DEFAULT_ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:5174",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
]


def _parse_allowed_origins() -> list[str]:
    raw = os.getenv("BALC_ALLOWED_ORIGINS", "").strip()
    if not raw:
        return DEFAULT_ALLOWED_ORIGINS
    origins = [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]
    return origins or DEFAULT_ALLOWED_ORIGINS


app = FastAPI(
    title="BALC API — Balconista Virtual Consultivo",
    description="Camada portátil e agnóstica de acessibilidade conversacional para qualquer plataforma web.",
    version="0.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_parse_allowed_origins(),
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


# Rate limiter leve em memória (janela deslizante de 60s por IP e bucket, com limpeza periódica)
_rate_limit_buckets: dict[str, deque[float]] = defaultdict(deque)
_RATE_WINDOW_SECONDS = 60.0
_last_rate_cleanup = 0.0


def _extract_client_ip(request: Request) -> str:
    trust_proxy = os.getenv("BALC_TRUST_PROXY", "").strip().lower() in ("1", "true", "yes")
    if trust_proxy:
        forwarded_for = request.headers.get("x-forwarded-for", "")
        if forwarded_for:
            first_ip = forwarded_for.split(",")[0].strip()
            if first_ip:
                return first_ip
    return request.client.host if request.client else "unknown"


def _cleanup_stale_buckets(now: float) -> None:
    global _last_rate_cleanup
    if (now - _last_rate_cleanup) < _RATE_WINDOW_SECONDS:
        return
    _last_rate_cleanup = now
    stale_keys = [
        key
        for key, hits in _rate_limit_buckets.items()
        if not hits or (now - hits[-1]) > _RATE_WINDOW_SECONDS
    ]
    for key in stale_keys:
        _rate_limit_buckets.pop(key, None)


def _make_rate_limiter(bucket: str, default_limit: int):
    limit = int(os.getenv(f"BALC_RATE_LIMIT_{bucket.upper()}", str(default_limit)))

    async def _check_limit(request: Request) -> None:
        now = time.monotonic()
        _cleanup_stale_buckets(now)
        client_ip = _extract_client_ip(request)
        key = f"{bucket}:{client_ip}"
        hits = _rate_limit_buckets[key]
        while hits and (now - hits[0]) > _RATE_WINDOW_SECONDS:
            hits.popleft()
        if len(hits) >= limit:
            raise HTTPException(
                status_code=429,
                detail="Muitas requisições em pouco tempo. Aguarde alguns segundos e tente novamente.",
            )
        hits.append(now)

    return _check_limit


limit_chat = _make_rate_limiter("chat", 40)
limit_tts = _make_rate_limiter("tts", 80)


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "service": "balc-backend",
        "sites_disponiveis": list_available_manifests(),
    }


@app.get("/balc/config/{site_id}", response_model=PublicSiteConfig)
async def get_site_config(site_id: str):
    """Retorna a configuração pública do manifesto para o Frontend Modo Foco inicializar."""
    try:
        manifest = load_manifest(site_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Configuração do site não encontrada.")

    return PublicSiteConfig(
        site_id=manifest.site_id,
        site_name=manifest.site_name,
        api_base_url=manifest.api_base_url,
        simulation_mode=manifest.simulation_mode,
        greeting=manifest.greeting,
        initial_options=manifest.initial_options,
        theme=manifest.theme,
        auth=manifest.auth,
        item_detail_route=manifest.item_detail_route,
        routes=manifest.routes,
    )


@app.post("/balc/conversar", response_model=BalcResponse, dependencies=[Depends(limit_chat)])
async def conversar(req: BalcRequest):
    """Endpoint stateless que processa 1 turno da conversa consultiva com o BALC."""
    try:
        manifest = load_manifest(req.site_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Configuração do site não encontrada.")

    try:
        return await process_balc_turn(req, manifest)
    except Exception:
        logger.exception("Erro interno ao processar turno do BALC para site_id=%s", req.site_id)
        raise HTTPException(
            status_code=500,
            detail="Não foi possível processar sua mensagem agora. Tente novamente em instantes.",
        )


class TTSRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    voice: AllowedVoice = "pt-BR-FranciscaNeural"


async def _stream_tts(text: str, voice: AllowedVoice):
    clean_text = (text or "").strip()
    if not clean_text:
        raise HTTPException(status_code=400, detail="Texto vazio para síntese de voz.")
    if len(clean_text) > 600:
        clean_text = clean_text[:600]

    communicate = edge_tts.Communicate(clean_text, voice)
    stream = communicate.stream()

    # Busca o primeiro chunk antes de enviar 200 OK para falhar com HTTP 502 caso o TTS esteja indisponível
    first_audio_chunk: bytes | None = None
    try:
        async for chunk in stream:
            if chunk["type"] == "audio" and chunk["data"]:
                first_audio_chunk = chunk["data"]
                break
    except Exception:
        logger.exception("Erro ao iniciar áudio TTS com voz=%s", voice)
        raise HTTPException(status_code=502, detail="Não foi possível gerar o áudio agora.")

    if not first_audio_chunk:
        raise HTTPException(status_code=502, detail="Nenhum áudio foi gerado para o texto informado.")

    async def audio_generator():
        yield first_audio_chunk
        try:
            async for chunk in stream:
                if chunk["type"] == "audio" and chunk["data"]:
                    yield chunk["data"]
        except Exception:
            logger.exception("Erro durante o streaming de áudio TTS com voz=%s", voice)

    return StreamingResponse(
        audio_generator(),
        media_type="audio/mpeg",
        headers={"Cache-Control": "private, no-store"},
    )


@app.get("/balc/tts", dependencies=[Depends(limit_tts)])
async def text_to_speech_get(
    text: str = Query(..., min_length=1, max_length=2000),
    voice: AllowedVoice = Query(default="pt-BR-FranciscaNeural"),
):
    """Gera áudio neural em português brasileiro via GET para streaming progressivo no <audio>."""
    return await _stream_tts(text, voice)


@app.post("/balc/tts", dependencies=[Depends(limit_tts)])
async def text_to_speech(req: TTSRequest):
    """Gera áudio neural em português brasileiro usando edge-tts."""
    return await _stream_tts(req.text, req.voice)


class STTRequest(BaseModel):
    audio_base64: str = Field(..., min_length=16, max_length=10_000_000)
    mime_type: str = Field(default="audio/webm", max_length=64)


def _transcribe_audio_sync(api_key: str, audio_bytes: bytes, mime_type: str) -> str:
    client = _get_gemini_client(api_key)
    last_error: Exception | None = None
    for model_name in _get_gemini_model_chain():
        try:
            resp = client.models.generate_content(
                model=model_name,
                contents=[
                    (
                        "Transcreva exatamente o que foi falado neste áudio em português do Brasil. "
                        "Retorne apenas o texto transcrito, sem aspas nem comentários."
                    ),
                    genai_types.Part.from_bytes(data=audio_bytes, mime_type=mime_type),
                ],
            )
            return (resp.text or "").strip()
        except Exception as exc:
            logger.warning("Falha na transcrição STT com modelo '%s': %s", model_name, exc)
            last_error = exc
    raise RuntimeError(f"STT indisponível: {last_error}")


@app.post("/balc/stt", dependencies=[Depends(limit_tts)])
async def speech_to_text(req: STTRequest):
    """Transcreve áudio gravado pelo navegador (fallback para Firefox/Safari sem Web Speech API)."""
    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not gemini_key or gemini_key.startswith("sua_chave"):
        raise HTTPException(
            status_code=503,
            detail="Transcrição de áudio no servidor indisponível (GEMINI_API_KEY não configurada).",
        )

    base_mime = req.mime_type.split(";", 1)[0].strip().lower()
    if not base_mime.startswith("audio/"):
        raise HTTPException(status_code=400, detail="Formato de áudio inválido.")

    try:
        audio_bytes = base64.b64decode(req.audio_base64, validate=True)
    except Exception:
        raise HTTPException(status_code=400, detail="Áudio em base64 inválido.")

    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Áudio vazio.")

    try:
        transcript = await asyncio.to_thread(_transcribe_audio_sync, gemini_key, audio_bytes, base_mime)
    except Exception:
        logger.exception("Erro ao transcrever áudio no endpoint /balc/stt")
        raise HTTPException(
            status_code=502,
            detail="Não foi possível transcrever sua fala agora. Tente novamente.",
        )

    return {"transcript": transcript}
