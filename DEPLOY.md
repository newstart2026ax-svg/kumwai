# Deploy — Kumwai plain-Node rebuild (`plain-node` branch)

**Do NOT deploy until Seth says so.** The live Mastra Kumwai on `main`
keeps running until this is deployed. These steps run on the Chromebook,
in the server's terminal (`ssh` into the Vultr box, then the commands
below). One command at a time — wait for each result before the next.

Expected results are stated after each command. `systemctl restart`
prints nothing on success — that IS the success signal.

## Before you start

The branch ships a snapshot of the memory files (Nov 24). The live
server's `memory/` has newer entries, so back it up first and restore
it after checkout. `.env` is NOT in the branch (gitignored) — checkout
will not touch it, but back it up anyway as cheap insurance.

## Deploy

**1. Go to the project and back up the live state:**

```sh
cd kumwai
```

Expected: no output (just the prompt changing).

```sh
cp -r memory /tmp/kumwai-memory-backup
```

Expected: no output.

```sh
cp -r workspace /tmp/kumwai-workspace-backup
```

Expected: no output.

```sh
cp .env /tmp/kumwai-env-backup
```

Expected: no output.

**2. Fetch the new branch:**

```sh
git fetch origin
```

Expected: lines mentioning the new `plain-node` branch.

**3. Check out the rebuild branch:**

```sh
git checkout plain-node
```

Expected: `Switched to branch 'plain-node'`.

**4. Restore the LIVE memory and workspace (the branch snapshot must NOT overwrite them):**

```sh
rm -rf memory && cp -r /tmp/kumwai-memory-backup memory
```

Expected: no output.

```sh
rm -rf workspace && cp -r /tmp/kumwai-workspace-backup workspace
```

Expected: no output.

**5. Check the Node version:**

```sh
node --version
```

Expected: `v22.x.x` (any 22.x works; `--env-file` needs 20.6+).

No `npm install` — the rebuild has **zero dependencies**. Nothing to install.

**6. Point the service at the new entry point:**

```sh
cp kumwai.service /etc/systemd/system/kumwai.service
```

Expected: no output.

```sh
systemctl daemon-reload
```

Expected: no output.

**7. Restart:**

```sh
systemctl restart kumwai.service
```

Expected: no output (silence = success).

**8. Check it is running:**

```sh
systemctl status kumwai.service
```

Expected: `active (running)`, and the log shows
`Kumwai (plain Node rebuild) listening on port 4111`.

## Smoke test (in the chat page, after the restart)

1. **"What was the most recent healthcare data breach?"**
   Expected: a short reply naming the run, ending with a `RUN:` line —
   then "Working on it…" — then the answer in short blocks. The correct
   breach on Nov 24 was **SBC Medical Group**.
2. **"Is your learning layer online now?"**
   Expected: yes, with the reason (OpenRouter embeddings, 1536 dims).
   If it says offline, it must say WHY — that is the loud health check
   working. Report the exact reason to Geas.
3. **Recall test:** tell her a fact you have never told her before
   (e.g. "My favourite test colour is burnt orange"), wait a minute,
   then ask "What is my favourite test colour?"
   Expected: she answers "burnt orange" (or says she does not know —
   never a confident wrong answer).

## Rollback (if anything is wrong)

Back to the Mastra build — one command at a time:

```sh
cd kumwai
```

```sh
git checkout main
```

Expected: `Switched to branch 'main'`.

```sh
rm -rf memory && cp -r /tmp/kumwai-memory-backup memory
```

```sh
rm -rf workspace && cp -r /tmp/kumwai-workspace-backup workspace
```

```sh
cp kumwai.service /etc/systemd/system/kumwai.service
```

Expected: no output (the `main` branch's service file points back at
the Mastra build).

```sh
systemctl daemon-reload
```

```sh
systemctl restart kumwai.service
```

Expected: no output (silence = success).

```sh
systemctl status kumwai.service
```

Expected: `active (running)`.

Rollback is just `git checkout main` + restart — the live Mastra code
was never deleted.
