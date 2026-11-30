# BALC — Site de apresentação

Landing page independente para apresentar o BALC à banca avaliadora do Hackathon 2026 e a potenciais parceiros.

## Como visualizar

Não há dependências ou processo de build. Abra `index.html` no navegador ou execute na pasta do projeto:

```bash
python -m http.server 4173
```

Depois acesse `http://localhost:4173`.

## Estrutura

- `index.html`: conteúdo e estrutura semântica da landing page.
- `styles.css`: identidade visual responsiva e animações.
- `script.js`: menu móvel, animações de entrada e demonstração interativa ilustrativa.
- `assets/safra-capa.jpeg`: fotografia agrícola usada na seção do caso SafraDireta.

## Decisões de conteúdo

O site distingue recursos implementados/configurados de melhorias futuras. A demonstração no navegador é explicitamente ilustrativa: não acessa o backend do SafraDireta, não consulta o catálogo e não publica anúncios.

O código analisado do BALC contém ações configuradas para consultar `GET /api/anuncios` e publicar lotes de grãos por `POST /api/vendedor/anuncios`. O endpoint de publicação exige conta autenticada e habilitada como vendedor. A incorporação do widget no `frontend/index.html` do SafraDireta e a sincronização de sessão pelo evento esperado pelo embed ainda precisam ser concluídas.

Não foram incluídas estatísticas de mercado, depoimentos, clientes pagantes, preços comerciais ou métricas de impacto sem fonte verificável.
