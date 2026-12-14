"""Headless content check of a BUILT bundle through its MCP server (`<binary> --mcp`, docs/MCP.md).

    python3 -I scripts/release/mcp_probe.py [--data-dir DIR [--data-dir-as PATH]] [--seed SQL]
                                            [launcher …] <path to sozzini-studio binary>

(e.g. `wine` before a Windows .exe). Exit code 1 unless every check passes.

Without --data-dir (old smoke usage): the caller has enabled AI access in the app data folder
(`mcp.json` with {"enabled": true}); only the basic checks run (John 3:16, a search in the works).

With --data-dir the probe owns that folder (it is the server's SOZZINI_DATA_DIR; --data-dir-as is
the same folder as the binary sees it, e.g. `Z:\\tmp\\data` under Wine) and runs the release suite
(docs/RELEASE.md, "Release tests"): every tool of docs/MCP.md with expected results from the shipped
content (free editions LUT1912/KJV/BSB/PLBG, lexicon, original text, TSK, works, dossiers,
catechism, semantic index), the free RNT 1630 and the limits of work excerpts, the
protocol errors, and the two switches of mcp.json. --seed loads a user.db fixture (SQL, e.g.
src-tauri/src/user/fixtures/user-0.3.1.sql) unless the folder already has a user.db: then
`my_notes` and `my_highlights` must return the fixture's notes and highlights."""
import json
import os
import queue
import sqlite3
import subprocess
import sys
import threading

# Longest wait for one answer (Wine under emulation is slow; a hung server must fail, not stall).
REPLY_SECONDS = float(os.environ.get("MCP_PROBE_TIMEOUT", "120"))
# Pipes on Windows default to the ANSI code page, which has no "→" for the check names (`-I` also
# ignores PYTHONIOENCODING): write UTF-8 everywhere.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

args = sys.argv[1:]
data_dir = data_dir_as = seed = None
while args and args[0].startswith("--"):
    flag = args.pop(0)
    if flag == "--data-dir":
        data_dir = args.pop(0)
    elif flag == "--data-dir-as":
        data_dir_as = args.pop(0)
    elif flag == "--seed":
        seed = args.pop(0)
    else:
        sys.exit(f"mcp_probe: unknown option {flag}")
command = [*args, "--mcp"]
if not args:
    sys.exit(__doc__)

failures = []


# Public CI logs (GitHub Actions) get the check names only: a detail may quote a work or the RNT 1630.
QUIET = os.environ.get("GITHUB_ACTIONS") == "true"


def check(name, ok, detail=""):
    if QUIET:
        detail = "details withheld in CI logs"
    print(f"smoke:   {name}: {'OK' if ok else 'FAILED'}{(' - ' + detail) if detail and not ok else ''}")
    if not ok:
        failures.append(name)


def settings(enabled, user_data=False):
    with open(os.path.join(data_dir, "mcp.json"), "w", encoding="utf-8") as f:
        json.dump({"enabled": enabled, "userData": user_data}, f)


class Server:
    """One `--mcp` process; requests are answered in order (JSON-RPC over stdio)."""

    def __init__(self):
        env = dict(os.environ)
        if data_dir:
            env["SOZZINI_DATA_DIR"] = data_dir_as or data_dir
        self.proc = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8", env=env)
        self.lines = queue.Queue()
        threading.Thread(target=self.read, daemon=True).start()
        self.next_id = 1
        init = self.request("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "release-probe", "version": "1"}})
        check("initialize", "result" in init and init["result"].get("serverInfo", {}).get("name") == "socinus-studio", json.dumps(init)[:200])
        self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def read(self):
        for line in self.proc.stdout:
            self.lines.put(line)
        self.lines.put("")

    def send(self, message):
        self.proc.stdin.write(json.dumps(message) + "\n")
        self.proc.stdin.flush()

    def request(self, method, params=None):
        self.next_id += 1
        message = {"jsonrpc": "2.0", "id": self.next_id, "method": method}
        if params is not None:
            message["params"] = params
        try:
            self.send(message)
        except OSError as e:  # the server is gone (crashed, or killed after a timeout)
            return {"error": {"message": f"cannot send to the server: {type(e).__name__}"}, "transport": True}
        try:
            line = self.lines.get(timeout=REPLY_SECONDS)
        except queue.Empty:
            self.proc.kill()
            return {"error": {"message": f"no answer within {REPLY_SECONDS:.0f} s"}, "transport": True}
        if not line:
            return {"error": {"message": f"server closed the connection (exit code {self.proc.poll()})"}, "transport": True}
        try:
            reply = json.loads(line)
        except ValueError:
            return {"error": {"message": "the server wrote a line that is not JSON-RPC to stdout"}, "transport": True}
        if reply.get("id") != self.next_id:
            return {"error": {"message": f"reply for id {reply.get('id')}, expected {self.next_id}"}}
        return reply

    def tool(self, name, arguments):
        """(is_error, text, parsed JSON or None) of a tool call. is_error is True for a tool error
        (`result.isError`), None for a protocol or transport failure."""
        reply = self.request("tools/call", {"name": name, "arguments": arguments})
        if "error" in reply:
            return None, json.dumps(reply["error"]), None
        result = reply.get("result", {})
        text = (result.get("content") or [{}])[0].get("text", "")
        try:
            parsed = json.loads(text)
        except ValueError:
            parsed = None
        return bool(result.get("isError")), text, parsed

    def close(self):
        self.proc.stdin.close()
        try:
            self.proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            self.proc.kill()


def expect(server, label, name, arguments, test):
    """A tool call that must succeed, stay within 40,000 characters and pass `test(json)`."""
    is_error, text, v = server.tool(name, arguments)
    ok = is_error is False and v is not None and len(text) <= 40_000
    detail = text[:240]
    if ok:
        try:
            ok = bool(test(v))
        except (KeyError, IndexError, TypeError, ValueError, AttributeError) as e:
            ok, detail = False, f"{type(e).__name__}: {e} in {text[:200]}"
    check(f"{name} {label}", ok, detail)
    return v


def refused(server, label, name, arguments, needle=""):
    """A call the server must refuse with a readable tool error (isError), not a crash."""
    is_error, text, _ = server.tool(name, arguments)
    check(f"{name} {label} is refused", is_error is True and needle.lower() in text.lower(), text[:240])


def basic():
    server = Server()
    expect(server, "John 3:16", "bible_passage", {"reference": "John 3:16"}, lambda v: "loved" in v["verses"][0]["text"])
    expect(server, "Rechtfertigung", "search_works", {"query": "Rechtfertigung"}, lambda v: v["hits"])
    server.close()


def chars(verses):
    return sum(len(x["text"]) for x in verses)


def full():
    os.makedirs(data_dir, exist_ok=True)
    db = os.path.join(data_dir, "user.db")
    if seed and not os.path.exists(db):
        with open(seed, encoding="utf-8") as f, sqlite3.connect(db) as c:
            c.executescript(f.read())
    settings(False)
    server = Server()
    tools = server.request("tools/list").get("result", {}).get("tools", [])
    names = {t["name"] for t in tools}
    want = {"bible_passage", "bible_search", "compare_editions", "list_editions", "word_study", "lexicon_entry", "original_text", "cross_references", "passage_guide", "search_works", "get_quote", "meaning_search", "cited_answer", "socinians_on_verse", "dispute_dossier", "catechism_on_verse", "list_works", "list_authors", "my_notes", "my_highlights"}
    check("tools/list has every documented tool", want <= names, f"missing {sorted(want - names)}")
    unknown = server.request("no/such/method")
    check("unknown method is -32601", unknown.get("error", {}).get("code") == -32601, json.dumps(unknown)[:200])
    refused(server, "while AI access is off", "bible_passage", {"reference": "John 3:16"}, "")

    settings(True)  # read on every call: no restart needed
    # Free editions, default edition per language.
    expect(server, "de → LUT1912", "bible_passage", {"reference": "Joh 3,16", "lang": "de"}, lambda v: v["edition"] == "LUT1912" and v["verses"][0]["text"].startswith("Also hat Gott die Welt geliebt") and v["link"].startswith("socinusstudio://ref/John.3.16"))
    expect(server, "en → BSB", "bible_passage", {"reference": "John 3:16", "lang": "en"}, lambda v: v["edition"] == "BSB" and "loved the world" in v["verses"][0]["text"])
    expect(server, "pl → PLBG", "bible_passage", {"reference": "J 3,16", "lang": "pl"}, lambda v: v["edition"] == "PLBG" and "Bóg" in v["verses"][0]["text"])
    expect(server, "KJV three chapters", "bible_passage", {"reference": "Ps 117-119", "edition": "KJV"}, lambda v: len(v["verses"]) > 170)
    refused(server, "four chapters", "bible_passage", {"reference": "Gen 1-4"})
    refused(server, "an invalid reference", "bible_passage", {"reference": "Xyz 99,99"})
    expect(server, "phrase", "bible_search", {"query": "\"only begotten\"", "edition": "KJV"}, lambda v: v["total"] >= 5)
    expect(server, "Liebe", "bible_search", {"query": "Liebe", "edition": "LUT1912", "limit": 30}, lambda v: v["total"] > 200 and len(v["hits"]) <= 30)
    expect(server, "John 1:1", "compare_editions", {"reference": "John 1:1", "editions": ["KJV", "LUT1912", "PLBG"]}, lambda v: v["editions"][0]["verses"][0]["text"] == "In the beginning was the Word, and the Word was with God, and the Word was God." and len(v["editions"]) == 3)
    expect(server, "", "list_editions", {}, lambda v: any(e["code"] == "RNT1630" and e["protected"] is False for e in v["editions"]) and {"LUT1912", "KJV", "BSB", "ELB1905", "PLBG"} <= {e["code"] for e in v["editions"]})
    # Lexicon and original text.
    expect(server, "G26", "word_study", {"strong": "G26", "lang": "en"}, lambda v: v["occurrences"] > 100)
    expect(server, "agape", "word_study", {"lemma": "agape"}, lambda v: v["strong"] == "G26")
    expect(server, "G26 pl", "lexicon_entry", {"strong": "G26", "lang": "pl"}, lambda v: v["strong"] == "G26" and isinstance(v["gloss"], str) and v["gloss"])
    expect(server, "H430", "lexicon_entry", {"strong": "H430", "lang": "de"}, lambda v: v["strong"] == "H430")
    expect(server, "John 1:1", "original_text", {"reference": "John 1:1", "lang": "de"}, lambda v: any(w["strong"] == "G3056" for w in v["words"]))
    expect(server, "Gen 1:1", "original_text", {"reference": "Gen 1:1"}, lambda v: any(w["strong"] == "H430" for w in v["words"]))
    expect(server, "John 3:16", "cross_references", {"reference": "John 3:16"}, lambda v: v["crossReferences"])
    expect(server, "John 1:1-3", "passage_guide", {"reference": "John 1:1-3", "lang": "de"}, lambda v: any(d["id"] == "joh-1-1" for d in v["dossiers"]))
    # Works: short cited excerpts, one bounded quote.
    hits = expect(server, "Rechtfertigung", "search_works", {"query": "Rechtfertigung", "lang": "de"}, lambda v: 0 < len(v["hits"]) <= 8 and all(len(h["excerpt"]) <= 300 and h["citation"]["link"].startswith("socinusstudio://work/") for h in v["hits"]))
    if hits and hits.get("hits"):
        c = hits["hits"][0]["citation"]
        expect(server, "of the first hit", "get_quote", {"work": c["workId"], "section": c["sectionId"], "block": c["block"], "following": 5}, lambda v: 0 < len(v["text"]) <= 1202 and v["citation"]["block"] == c["block"])
    expect(server, "John 1:1", "socinians_on_verse", {"reference": "John 1:1", "lang": "en"}, lambda v: v["total"] > 5 and len(v["passages"]) <= 5)
    expect(server, "all", "dispute_dossier", {}, lambda v: len(v["dossiers"]) == 63)
    expect(server, "joh-1-1", "dispute_dossier", {"id": "joh-1-1", "lang": "en"}, lambda v: v["dossier"]["reference"] == "John 1:1")
    expect(server, "John 1:1", "catechism_on_verse", {"reference": "John 1:1", "lang": "de"}, lambda v: v["total"] > 0)
    expect(server, "de", "list_works", {"lang": "de"}, lambda v: v["total"] > 20)
    expect(server, "", "list_authors", {}, lambda v: len(v["authors"]) > 3)
    expect(server, "", "meaning_search", {"query": "Der Sohn empfängt alles vom Vater", "lang": "de", "limit": 5}, lambda v: v["verses"])
    expect(server, "", "cited_answer", {"question": "Ist Christus der höchste Gott?", "lang": "de"}, lambda v: all(len(e["excerpt"]) <= 300 for e in v["excerpts"]))
    # RNT 1630 is a free edition like LUT1912 (ADR 0010): whole chapters, several chapters, untruncated hits.
    expect(server, "RNT1630 is free", "bible_passage", {"reference": "Joh 1", "edition": "RNT1630", "lang": "de"}, lambda v: len(v["verses"]) >= 40 and chars(v["verses"]) > 1502 and v["truncated"] is False)
    expect(server, "RNT1630 over two chapters", "bible_passage", {"reference": "Joh 1-2", "edition": "RNT1630"}, lambda v: len(v["verses"]) > 60 and v["truncated"] is False)
    expect(server, "RNT1630 search", "bible_search", {"query": "Wort", "edition": "RNT1630", "limit": 30}, lambda v: len(v["hits"]) > 5)
    # Resources.
    res = server.request("resources/read", {"uri": "socinusstudio://catalogue/editions"})
    check("resources/read editions", "RNT1630" in json.dumps(res.get("result", {})), json.dumps(res)[:200])
    # The user's data: off unless the second switch is on.
    refused(server, "while 'Notes and highlights' is off", "my_notes", {})
    settings(True, True)
    if seed:
        expect(server, "of the seeded user.db", "my_notes", {}, lambda v: any(d["title"].startswith("Alte Notiz") for d in v["documents"]) and v["notes"])
        expect(server, "search", "my_notes", {"query": "Hirte"}, lambda v: v["total"] >= 1)
        expect(server, "John 3:16", "my_highlights", {"reference": "John 3:16"}, lambda v: any(h["color"] == "yellow" for h in v["highlights"]))
    else:
        expect(server, "without user data", "my_notes", {}, lambda v: isinstance(v["notes"], list))
    server.close()


if data_dir:
    full()
else:
    basic()
print(f"smoke: MCP {'PASSED' if not failures else 'FAILED: ' + ', '.join(failures)}")
sys.exit(1 if failures else 0)
