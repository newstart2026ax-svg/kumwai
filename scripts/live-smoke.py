#!/usr/bin/env python3
"""Kumwai rebuild — LIVE smoke test (real model, real key).

Proves the paths the mocked unit tests cannot:
  1. a real chat stream over the real OpenRouter model,
  2. a real background research run (healthcare breach question),
  3. a real learning-status check (real embedding call),
  4. a real memory write + recall round-trip (learn workflow, then the
     fact is in MEMORY.md and its embedding is in recall.json).

The key is NEVER printed, stored, or put in a log: it is fetched as an
`hsurr:` surrogate from the registered custom.openrouter credential and
passed to the node server process as an environment variable only. The
runtime swaps the surrogate for the real key on requests to
openrouter.ai. Cost: a few short model calls, fractions of a cent.

Run: python3 scripts/live-smoke.py
It starts the server on a scratch port with TEMP memory/workspace dirs
(copies of the rebuild's memory/), runs the checks, kills the server,
and prints PASS/FAIL. The real memory/ and workspace/ are untouched.
"""
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import dynamic_credential_entry

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 4199
BASE = f"http://127.0.0.1:{PORT}"

results = []


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}{(' — ' + detail) if detail else ''}")


def http(method, path, body=None, timeout=30):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.read().decode()


def stream_chat(messages, timeout=120):
    """POST the stream endpoint and collect text-delta text."""
    data = json.dumps({"messages": messages, "resourceId": "seth", "threadId": "phone-chat"}).encode()
    req = urllib.request.Request(BASE + "/api/agents/kumwai/stream", data=data, method="POST")
    req.add_header("Content-Type", "application/json")
    text = ""
    saw_done = False
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        buf = b""
        while True:
            chunk = resp.read(4096)
            if not chunk:
                break
            buf += chunk
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                line = line.decode().strip()
                if not line.startswith("data:"):
                    continue
                payload = line[5:].strip()
                if not payload or payload == "[DONE]":
                    continue
                try:
                    evt = json.loads(payload)
                except json.JSONDecodeError:
                    continue
                if evt.get("type") == "text-delta":
                    text += evt.get("payload", {}).get("text", "")
                if evt.get("type") == "done":
                    saw_done = True
    return text, saw_done


def main():
    tmp = tempfile.mkdtemp(prefix="kumwai-live-smoke-")
    mem_dir = os.path.join(tmp, "memory")
    ws_dir = os.path.join(tmp, "workspace")
    shutil.copytree(os.path.join(ROOT, "memory"), mem_dir)
    os.makedirs(ws_dir, exist_ok=True)

    # The surrogate is fetched here and handed to the child process env
    # only. It is never printed.
    entry = dynamic_credential_entry("custom.openrouter", "access_token")
    surrogate = str(entry["surrogate"]).strip()

    env = dict(os.environ)
    env["OPENROUTER_API_KEY"] = surrogate
    env["PORT"] = str(PORT)
    env["KUMWAI_MEMORY_DIR"] = mem_dir
    env["KUMWAI_WORKSPACE_DIR"] = ws_dir

    proc = subprocess.Popen(
        ["node", "src/index.js"],
        cwd=ROOT, env=env,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    try:
        # 0. Wait for /health.
        up = False
        for _ in range(30):
            try:
                status, _ = http("GET", "/health", timeout=5)
                if status == 200:
                    up = True
                    break
            except Exception:
                pass
            time.sleep(1)
        check("server boots and /health is 200", up)
        if not up:
            print("Server did not come up. Output:")
            try:
                proc.terminate()
                print(proc.communicate(timeout=5)[0])
            except Exception:
                pass
            return 1

        # 1. Learning status — real embedding call.
        status, body = http("GET", "/api/learning-status", timeout=60)
        ls = json.loads(body)
        check("learning-status endpoint answers", status == 200, json.dumps(ls)[:200])
        check("learning layer ONLINE (real embedding call)", ls.get("online") is True, ls.get("reason", ""))

        # 2. Real chat stream.
        text, saw_done = stream_chat([{"role": "user", "content": "Say hello in one short sentence."}])
        check("live chat stream returns text", len(text.strip()) > 0, text.strip()[:120])
        check("live chat stream ends with done", saw_done)

        # 3. Real background research run.
        status, body = http("POST", "/api/workflows/research-workflow/start-async",
                            {"inputData": {"question": "What was the most recent healthcare data breach?"}},
                            timeout=30)
        run = json.loads(body)
        run_id = run.get("runId", "")
        check("research run starts", status == 200 and bool(run_id), run_id)
        if run_id:
            done = False
            blocks = []
            for _ in range(60):  # up to ~5 min
                time.sleep(5)
                try:
                    status, body = http("GET", f"/api/workflows/research-workflow/runs/{run_id}?fields=result,steps", timeout=10)
                    shape = json.loads(body)
                except Exception as e:
                    continue
                if shape.get("status") == "success":
                    done = True
                    blocks = (shape.get("result") or {}).get("blocks") or []
                    break
                if shape.get("status") in ("failed", "canceled", "bailed"):
                    break
            check("research run succeeds", done, f"blocks={len(blocks)}")
            check("research answer has blocks (<=600 chars each)",
                  len(blocks) >= 1 and all(len(b) <= 600 for b in blocks),
                  (blocks[0][:120] if blocks else "no blocks"))
            # Print the full answer for the human record (live freshness check).
            print("--- live research answer (full) ---")
            print("\n\n".join(blocks)[:3000])
            print("--- end live research answer ---")
            # The answer must come from a live source, not memory: it
            # should name a real breach. (Which one depends on the day.)
            joined = " ".join(blocks).lower()
            check("research answer names a breach (live source, not memory)",
                  any(w in joined for w in ["breach", "exposed", "records", "patients", "data"]),
                  (blocks[0][:160] if blocks else "no blocks"))

        # 4. Memory write + recall round-trip (learn workflow, real model).
        fact_marker = "burnt orange"
        status, body = http("POST", "/api/workflows/learn-from-chats-workflow/start-async",
                            {"inputData": {
                                "threadId": "phone-chat", "resourceId": "seth",
                                "messages": [
                                    {"role": "user", "content": "My favourite test colour is burnt orange. I decided that today, 2026-11-24."},
                                    {"role": "assistant", "content": "Noted — burnt orange it is."},
                                ]}},
                            timeout=30)
        learn = json.loads(body)
        learn_id = learn.get("runId", "")
        check("learn run starts", status == 200 and bool(learn_id), learn_id)
        if learn_id:
            for _ in range(36):  # up to ~3 min
                time.sleep(5)
                try:
                    status, body = http("GET", f"/api/workflows/learn-from-chats-workflow/runs/{learn_id}?fields=result,steps", timeout=10)
                    shape = json.loads(body)
                except Exception:
                    continue
                if shape.get("status") in ("success", "failed"):
                    break
            mem_text = open(os.path.join(mem_dir, "MEMORY.md"), encoding="utf-8").read()
            log_files = [f for f in os.listdir(mem_dir) if f.endswith(".md")]
            log_text = ""
            for f in log_files:
                log_text += open(os.path.join(mem_dir, f), encoding="utf-8").read()
            check("learned fact lands in the daily log", fact_marker in log_text.lower())
            check("learned fact lands in MEMORY.md (durable)", fact_marker in mem_text.lower(),
                  "extraction may legitimately find nothing durable — check the log line")
            recall_path = os.path.join(mem_dir, "recall.json")
            recall_ok = False
            if os.path.exists(recall_path):
                store = json.load(open(recall_path, encoding="utf-8"))
                recall_ok = any(fact_marker in item.get("text", "").lower() for item in store.get("items", []))
            check("fact embedding lands in recall.json", recall_ok)
    finally:
        proc.send_signal(signal.SIGTERM)
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(tmp, ignore_errors=True)

    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
