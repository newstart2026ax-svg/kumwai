# Cognee — 1GB fit verdict (Nov 25, 2026)

<!-- Verdict for the live Vultr box (1GB RAM, 1 vCPU). Sources: the Nov 24 rebuild research + Cognee docs checked Nov 25, 2026. -->

## Verdict: DOES NOT FIT as a co-resident service on 1GB
Cognee is Python-first. The TS client is a thin client to a Python API server, not a native TS library. Cognee 1.0 runs the whole layer on a single Postgres (pgvector + Postgres graph backend) instead of Neo4j + Redis + a vector DB — that is lighter than the old stack, and still a Python service + Postgres alongside Node on a 1GB box. The Nov 24 research flagged it MARGINAL on 1GB for exactly that reason. Cognee is NOT installed here, Postgres is NOT installed here, and neither is installed on the live server by this work.

## How Cognee is implemented in this rebuild instead
- `src/memory/cognee.js` — a plain `fetch` adapter to Cognee's documented HTTP API (POST /api/v1/remember, POST /api/v1/recall, POST /api/v1/forget, POST /api/v1/add, POST /api/v1/cognify, POST /api/v1/search). It only runs when `COGNEE_URL` is set in the environment, pointing at a Cognee server running ELSEWHERE (a separate host, a local dev machine, or Cognee Cloud).
- When `COGNEE_URL` is unset (the default, including on the 1GB live box), Cognee reports offline WITH the reason, and the file record + JSON recall in `src/memory/recall.js` stays the primary memory. A Cognee failure never breaks file memory: `search-memory` still returns block + JSON recall hits and reports the Cognee reason alongside.
- `/api/learning-status` now reports both layers: the file learning layer, and `cognee: { configured, online, reason }`.

## How Cognee knowledge gets in without a live service
- `scripts/cogx-import.js` reads a COGX archive (Cognee's open exchange format; Cognee ships source adapters for Zep/Graphiti, Mem0, Letta, LangMem) and lands its facts in `memory/learning-set/cogx-imported.md` as curated files. No live Cognee service is needed for the import. Blocked (non-business) records are skipped, counted, and reported — never written.
- Zep/Graphiti facts keep their validity windows (`valid_at` / `invalid_at`) in the imported lines, so time-aware facts survive the move.

## What would change the verdict
A bigger box (2GB+), or Cognee running on a separate host the Node box talks to over HTTP, would make a live Cognee layer safe. Until then, the fallback is the primary: file blocks as the source of truth + JSON recall (OpenRouter `text-embedding-3-small`, 1536 dims) + the extract → grade → record learning pipeline, all of which already pass their tests locally.

## What Mastra is, in this rebuild
Mastra is OUT. This rebuild has zero dependencies (`package.json`: `"dependencies": {}`), no bundler, no Mem0. The agent is plain functions in `src/agent.js`, routing is structural (the chat function literally has no web tools), and memory is files + JSON recall. Cognee is an optional external layer on top of that — it does not replace the file record, and it is never required for Kumwai to answer.
