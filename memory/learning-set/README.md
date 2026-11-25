# Learning set — curated business-only (Nov 25, 2026)

<!-- Manifest for Kumwai's learning set. Local rebuild only — nothing here goes live until Seth approves the deploy in plain words. -->

## What this is
A small, curated set of files Kumwai learns from, so she knows the business cold without carrying Geas's whole memory. Every file here is business-only: Tether, the pilot terms, prospecting, and public SHAETHON facts. She reads these through the normal block search (`searchBlocks` reads every `.md` under `memory/`), and the Cognee adapter can ingest them later via `remember` or via the COGX import path.

## Files in this set
- `tether-product.md` — what Tether is, what it is not, the verticals, the public proof.
- `tether-icp-pilot-terms.md` — buyer profile + pilot terms. Same substance as `memory/tether-icp-pilot-terms.md` (Nov 22), copied here so the learning set stands alone. Pilot terms are NOT public — disclose to a prospect only when Seth says so.
- `prospecting-playbook.md` — how prospecting works: one task at a time, dossier check, hard rules.
- `shaethon-public.md` — public SHAETHON facts and the public founder story.
- `cognee-1gb-fit.md` — the Cognee fit verdict for the 1GB live box, and how Cognee knowledge gets in instead.
- `cogx-imported.md` — created by `scripts/cogx-import.js` when a COGX archive is imported. Not present until an import runs.

## What is deliberately NOT in here
- No Geas memory export. The Nov 15 HOLD stands: Geas's memory is bundled once, when the rented brain is ready — not now, not twice.
- No private health material (cancer, chemo, stroke).
- No family personal details, no farewell letter held in trust, no Linda executor/contingency details.
- No home address, no personal phone, no safe words, no keys, no credentials.
- No `~/MEMORY.md` or daily logs wholesale. If a future fact needs to move from Geas's memory into this set, Seth approves it by name first, and it lands here as one line, not as a file copy.

## Privacy rule (Nov 21, 2026 — still stands)
Nobody else may access Kumwai's memory or soul. Her chat is still public to anyone with the link until server-side auth is added. Nothing private goes in this set, because anything in it is one prompt away from a chat reply.

## How facts get in here
1. Seth approves the fact by name, or it comes from a source already in this rebuild (`tether-icp-pilot-terms.md`, `prospecting-prompts.md`, the Nov 24 research).
2. It lands as a file in this directory, with its source named in the file header.
3. COGX imports land in `cogx-imported.md` via `scripts/cogx-import.js`, which skips, counts, and reports blocked records — it never writes them.
