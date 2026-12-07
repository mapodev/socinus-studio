"""Headless content check for smoke tests: runs `<binary> --mcp` (docs/MCP.md), reads John 3:16
and searches the works. Exit code 1 unless both calls return the expected text.
Usage: python3 -I scripts/release/mcp_probe.py [launcher …] <path to sozzini-studio binary>
(e.g. `wine` before a Windows .exe)
AI access must be enabled in the app data dir (`mcp.json` with {"enabled": true})."""
import json
import subprocess
import sys

MESSAGES = [
    {"jsonrpc": "2.0", "id": 1, "method": "initialize",
     "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "smoke", "version": "1"}}},
    {"jsonrpc": "2.0", "method": "notifications/initialized"},
    {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
     "params": {"name": "bible_passage", "arguments": {"reference": "John 3:16"}}},
    {"jsonrpc": "2.0", "id": 3, "method": "tools/call",
     "params": {"name": "search_works", "arguments": {"query": "Rechtfertigung"}}},
]
EXPECT = {2: "loved", 3: "Rechtfertigung"}

proc = subprocess.Popen([*sys.argv[1:], "--mcp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                        stderr=subprocess.DEVNULL, text=True)
replies = {}
try:
    for m in MESSAGES:
        proc.stdin.write(json.dumps(m) + "\n")
        proc.stdin.flush()
        if "id" in m:
            reply = json.loads(proc.stdout.readline())
            replies[reply.get("id")] = reply
finally:
    proc.stdin.close()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()

ok = True
for rid, want in EXPECT.items():
    result = replies.get(rid, {}).get("result", {})
    text = (result.get("content") or [{}])[0].get("text", "")
    good = not result.get("isError") and want.lower() in text.lower()
    ok = ok and good
    print(f"smoke:   {MESSAGES[rid]['params']['name']}: {'OK' if good else 'FAILED'} - {text[:160]!r}")
sys.exit(0 if ok else 1)
