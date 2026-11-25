# PROGRESS.md

<!-- Run state. Decisions, dead ends, next checks — so a session survives a crash, a context reset, or the ~100s cutoff. Append-only: never rewrite history, only add to it. -->

## 2026-11-25 — Cognee memory layer + curated learning set (local only, Seth approved Nov 25)
- Cognee in as memory layer (Mastra stays out). Adapter src/memory/cognee.js: plain fetch client to Cognee HTTP API (remember/recall/forget), only when COGNEE_URL set; unset = offline with reason, file+JSON recall stays primary. Wired into search-memory (cognee hits ride alongside, never break file memory) and /api/learning-status (reports both layers).
- 1GB fit verdict: DOES NOT FIT co-resident (Python service + Postgres on 1GB marginal, per Nov 24 research). Cognee/Postgres NOT installed here or on live. COGX import path is the 1GB-safe way in: scripts/cogx-import.js (business-only blocklist, blocked/duplicate/empty counted, never written).
- Curated learning set memory/learning-set/: README manifest, tether-product, tether-icp-pilot-terms, prospecting-playbook, shaethon-public, cognee-1gb-fit. No Geas memory export (Nov 15 HOLD stands), no private material. Seth approves the list first before use.
- Tests: 17 -> 21 (added 8a-8d: Cognee unconfigured loud, Cognee mocked HTTP API, COGX convert + missing-file throw, COGX write + dry-run).
- NOT done: no push (still BLOCKED until Seth approves in plain words), no live deploy, no full memory export, no Cognee service installed anywhere.
