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

# Every tool of the MCP server (src-tauri/src/mcp/tools.rs, write.rs, study.rs). The coverage gate
# (scripts/release/flows/coverage.test.mjs) checks this list against the Rust definitions and that
# each tool has a valid (`expect`) and an invalid (`refused`) call below.
READ_TOOLS = {"bible_passage", "bible_search", "compare_editions", "list_editions", "word_study", "lexicon_entry", "original_text", "cross_references", "passage_guide", "search_works", "get_quote", "meaning_search", "cited_answer", "socinians_on_verse", "dispute_dossier", "catechism_on_verse", "list_works", "list_authors", "my_notes", "my_highlights", "verse_list", "topic_paths", "illustrations", "sermon_outline", "preaching_log", "trainer_stats", "quizzes", "own_cross_references", "chain", "reading_progress", "library_echoes", "saved_searches", "memory_verses"}
WRITE_TOOLS = {"list_highlight_colors", "my_lists", "highlight_verses", "remove_highlights", "add_note", "update_note", "create_note_document", "append_to_document", "add_bookmark", "create_verse_list", "add_to_verse_list", "create_study", "create_sermon", "create_slide_deck", "add_memory_verse", "add_prayer_item", "set_reading_plan_day", "open_in_app", "export_pdf", "set_verse_list_note", "add_verse_list_heading", "create_smart_list", "create_topic_path", "add_topic_path_station", "create_illustration", "add_preaching_log_entry", "create_quiz_draft", "create_cross_reference", "delete_cross_reference", "mark_chapters_read", "unmark_chapters_read", "create_chain", "update_chain", "delete_chain", "add_chain_passage", "update_chain_passage", "remove_chain_passage", "reorder_chain", "review_memory_verse", "remove_memory_verses", "add_run_sheet_cue", "update_run_sheet_cue", "remove_run_sheet_cue"}


# Public CI logs (GitHub Actions) get the check names only: a detail may quote a work or the RNT 1630.
QUIET = os.environ.get("GITHUB_ACTIONS") == "true"


def check(name, ok, detail=""):
    if QUIET:
        detail = "details withheld in CI logs"
    print(f"smoke:   {name}: {'OK' if ok else 'FAILED'}{(' - ' + detail) if detail and not ok else ''}")
    if not ok:
        failures.append(name)


def settings(enabled, user_data=False, write=False, control=False):
    with open(os.path.join(data_dir, "mcp.json"), "w", encoding="utf-8") as f:
        json.dump({"enabled": enabled, "userData": user_data, "allowWrite": write, "allowControl": control}, f)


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
    check("tools/list has every documented tool", (READ_TOOLS | WRITE_TOOLS) <= names, f"missing {sorted((READ_TOOLS | WRITE_TOOLS) - names)}")
    check("tools/list has no tool this probe does not test", names <= (READ_TOOLS | WRITE_TOOLS), f"untested {sorted(names - READ_TOOLS - WRITE_TOOLS)}")
    unknown = server.request("no/such/method")
    check("unknown method is -32601", unknown.get("error", {}).get("code") == -32601, json.dumps(unknown)[:200])
    refused(server, "while AI access is off", "bible_passage", {"reference": "John 3:16"}, "")
    # Tools without required arguments: their invalid call is the call while AI access is off.
    for name in ("list_editions", "list_works", "list_authors", "list_highlight_colors", "my_lists"):
        refused(server, "while AI access is off", name, {})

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
        # Echoes in the library: other authors' paragraphs, short cited excerpts, at most `limit`.
        expect(server, "of the first hit", "library_echoes", {"work": c["workId"], "block": c["block"], "limit": 5}, lambda v: len(v["echoes"]) <= 5 and all(len(e["excerpt"]) <= 302 and e["citation"]["link"].startswith("socinusstudio://work/") for e in v["echoes"]))
    refused(server, "without a paragraph or a text", "library_echoes", {}, "give")
    expect(server, "John 1:1", "socinians_on_verse", {"reference": "John 1:1", "lang": "en"}, lambda v: v["total"] > 5 and len(v["passages"]) <= 5)
    expect(server, "all", "dispute_dossier", {}, lambda v: len(v["dossiers"]) == 63)
    expect(server, "joh-1-1", "dispute_dossier", {"id": "joh-1-1", "lang": "en"}, lambda v: v["dossier"]["reference"] == "John 1:1")
    expect(server, "John 1:1", "catechism_on_verse", {"reference": "John 1:1", "lang": "de"}, lambda v: v["total"] > 0)
    expect(server, "de", "list_works", {"lang": "de"}, lambda v: v["total"] > 20)
    expect(server, "", "list_authors", {}, lambda v: len(v["authors"]) > 3)
    expect(server, "", "meaning_search", {"query": "Der Sohn empfängt alles vom Vater", "lang": "de", "limit": 5}, lambda v: v["verses"])
    answer = expect(server, "", "cited_answer", {"question": "Ist Christus der höchste Gott?", "lang": "de"}, lambda v: v["scopeWorks"] is None and all(len(e["excerpt"]) <= 300 for e in v["excerpts"]))
    if answer and answer.get("excerpts"):
        # "Ask this work": the optional scope keeps every excerpt in the work and in the same bounds.
        work = answer["excerpts"][0]["citation"]["workId"]
        expect(server, "within one work", "cited_answer", {"question": "Ist Christus der höchste Gott?", "lang": "de", "scope": {"kind": "work", "workId": work}}, lambda v: v["scopeWorks"] == 1 and 0 < len(v["excerpts"]) <= 3 and all(e["citation"]["workId"] == work and len(e["excerpt"]) <= 300 for e in v["excerpts"]))
    # Invalid input of the reading tools: a readable tool error, never a crash or a result.
    refused(server, "without a query", "bible_search", {})
    refused(server, "of an invalid reference", "compare_editions", {"reference": "Xyz 99,99", "editions": ["KJV", "LUT1912"]})
    refused(server, "without strong or lemma", "word_study", {})
    refused(server, "with an invalid Strong number", "lexicon_entry", {"strong": "X1"})
    refused(server, "of an invalid reference", "original_text", {"reference": "Xyz 99,99"})
    refused(server, "of an invalid reference", "cross_references", {"reference": "Xyz 99,99"})
    refused(server, "of an invalid reference", "passage_guide", {"reference": "Xyz 99,99"})
    refused(server, "without a query", "search_works", {})
    refused(server, "of an unknown work", "get_quote", {"work": 999999999, "section": 1, "block": 1})
    refused(server, "without a query", "meaning_search", {})
    refused(server, "without a question", "cited_answer", {})
    refused(server, "with an unknown work in the scope", "cited_answer", {"question": "Ist Christus Gott?", "scope": {"kind": "work", "workId": 999999999}}, "unknown work")
    refused(server, "with more than 50 works in the scope", "cited_answer", {"question": "Ist Christus Gott?", "scope": {"kind": "works", "workIds": list(range(1, 52))}})
    refused(server, "of an invalid reference", "socinians_on_verse", {"reference": "Xyz 99,99"})
    refused(server, "of an unknown dossier", "dispute_dossier", {"id": "no-such-dossier"})
    refused(server, "of an invalid reference", "catechism_on_verse", {"reference": "Xyz 99,99"})
    # RNT 1630 is a free edition like LUT1912 (ADR 0010): whole chapters, several chapters, untruncated hits.
    expect(server, "RNT1630 is free", "bible_passage", {"reference": "Joh 1", "edition": "RNT1630", "lang": "de"}, lambda v: len(v["verses"]) >= 40 and chars(v["verses"]) > 1502 and v["truncated"] is False)
    expect(server, "RNT1630 over two chapters", "bible_passage", {"reference": "Joh 1-2", "edition": "RNT1630"}, lambda v: len(v["verses"]) > 60 and v["truncated"] is False)
    expect(server, "RNT1630 search", "bible_search", {"query": "Wort", "edition": "RNT1630", "limit": 30}, lambda v: len(v["hits"]) > 5)
    # Resources.
    res = server.request("resources/read", {"uri": "socinusstudio://catalogue/editions"})
    check("resources/read editions", "RNT1630" in json.dumps(res.get("result", {})), json.dumps(res)[:200])
    # The user's data: off unless the second switch is on.
    refused(server, "while 'Notes and highlights' is off", "my_notes", {})
    refused(server, "while 'Notes and highlights' is off", "my_highlights", {"reference": "John 3:16"})
    refused(server, "while 'Notes and highlights' is off", "trainer_stats", {}, "notes and highlights")
    refused(server, "while 'Allow changes to my data' is off", "add_bookmark", {"reference": "John 3:16"}, "changes")
    refused(server, "while 'Allow controlling the app' is off", "export_pdf", {"reference": "John 3:16"}, "controlling")
    settings(True, True)
    if seed:
        expect(server, "of the seeded user.db", "my_notes", {}, lambda v: any(d["title"].startswith("Alte Notiz") for d in v["documents"]) and v["notes"])
        expect(server, "search", "my_notes", {"query": "Hirte"}, lambda v: v["total"] >= 1)
        expect(server, "John 3:16", "my_highlights", {"reference": "John 3:16"}, lambda v: any(h["color"] == "yellow" for h in v["highlights"]))
    else:
        expect(server, "without user data", "my_notes", {}, lambda v: isinstance(v["notes"], list))
    settings(True, True, write=True, control=True)
    if seed:
        acting(server)
    else:
        refused(server, "without a user.db", "add_bookmark", {"reference": "John 3:16"}, "no user data")
    server.close()


def acting(server):
    """The acting tools (src-tauri/src/mcp/write.rs) on the seeded user.db, each with a valid and an
    invalid call. `open_in_app` needs the running app: here it is refused as such; the release tests
    of stage ui (scripts/release/flows/mcp.mjs) open a passage in the running window with it."""
    expect(server, "", "list_highlight_colors", {}, lambda v: "yellow" in json.dumps(v["colors"]) and "fill" in v["styles"])
    expect(server, "", "my_lists", {}, lambda v: isinstance(v["verseLists"], list) and any(p["planId"] == "nt-90" for p in v["readingPlans"]))
    expect(server, "John 3:16 green", "highlight_verses", {"reference": "John 3:16", "color": "green"}, lambda v: v["created"] and v["undoEntry"] is not None)
    refused(server, "of an invalid reference", "highlight_verses", {"reference": "Xyz 99,99"})
    expect(server, "John 3:16 green", "remove_highlights", {"reference": "John 3:16", "color": "green"}, lambda v: v["removed"])
    refused(server, "without ids or reference", "remove_highlights", {})
    note = expect(server, "on John 3:16", "add_note", {"reference": "John 3:16", "text": "Release probe note"}, lambda v: v["created"]["noteId"] > 0)
    refused(server, "without text", "add_note", {"reference": "John 3:16"})
    if note:
        nid = note["created"]["noteId"]
        expect(server, "append", "update_note", {"id": nid, "text": " – appended", "mode": "append"}, lambda v: v["updated"]["noteId"] == nid)
    refused(server, "of an unknown note", "update_note", {"id": 999999999, "text": "x"})
    doc = expect(server, "", "create_note_document", {"title": "Release probe", "text": "# Heading\n\n- first point\n- second point"}, lambda v: v["created"]["documentId"] > 0 and v["created"]["blocks"] >= 2)
    refused(server, "without text", "create_note_document", {"title": "Release probe"})
    if doc:
        did = doc["created"]["documentId"]
        expect(server, "", "append_to_document", {"id": did, "text": "One more paragraph."}, lambda v: v["updated"]["documentId"] == did and v["updated"]["blocksAdded"] >= 1)
    refused(server, "of an unknown document", "append_to_document", {"id": 999999999, "text": "x"})
    expect(server, "John 3:16", "add_bookmark", {"reference": "John 3:16", "label": "probe"}, lambda v: v["bookmarkId"] > 0)
    refused(server, "in an unknown category", "add_bookmark", {"reference": "John 3:16", "category": "no such category"})
    lst = expect(server, "with two passages", "create_verse_list", {"name": "Release probe list", "references": "Eph 2:8-9; Rom 3:24"}, lambda v: v["created"]["items"] == 2)
    refused(server, "without a name", "create_verse_list", {})
    if lst:
        expect(server, "", "add_to_verse_list", {"list": lst["created"]["listId"], "references": "John 3:16"}, lambda v: len(v["addedItemIds"]) == 1)
    refused(server, "of an unknown list", "add_to_verse_list", {"list": "no such list", "references": "John 3:16"})
    expect(server, "", "create_study", {"title": "Release probe study", "reference": "John 1:1-3", "edition": "KJV", "questions": [{"text": "Who is the Word?", "section": "observe"}]}, lambda v: v["created"]["questions"] == 1)
    refused(server, "without questions", "create_study", {"title": "x", "reference": "John 1:1"})
    sermon = expect(server, "", "create_sermon", {"title": "Release probe sermon", "points": [{"text": "Grace", "level": 0, "references": "Eph 2:8"}]}, lambda v: v["created"]["points"] == 1)
    refused(server, "without points", "create_sermon", {"title": "x"})
    expect(server, "Ps 23 KJV", "create_slide_deck", {"title": "Release probe deck", "reference": "Ps 23", "edition": "KJV"}, lambda v: v["created"]["slides"] >= 6)
    refused(server, "over more than 3 chapters", "create_slide_deck", {"title": "x", "reference": "Gen 1-4", "edition": "KJV"})
    expect(server, "John 3:16", "add_memory_verse", {"reference": "John 3:16", "edition": "KJV"}, lambda v: v["memoryVerseId"] > 0)
    refused(server, "of more than 30 verses", "add_memory_verse", {"reference": "Ps 119", "edition": "KJV"})
    expect(server, "", "add_prayer_item", {"title": "Release probe", "list": "Release probe prayers", "schedule": "daily"}, lambda v: v["prayerItemId"] > 0)
    refused(server, "with an invalid schedule", "add_prayer_item", {"title": "x", "schedule": "hourly"})
    expect(server, "nt-90 day 2", "set_reading_plan_day", {"plan": "nt-90", "day": 2}, lambda v: v["planId"] == "nt-90" and v["done"] is True and v["chaptersCounted"]["chapters"] == 2)
    refused(server, "of a plan not started", "set_reading_plan_day", {"plan": "no-such-plan", "day": 1})
    refused(server, "without a target", "open_in_app", {})
    refused(server, "while the app is not running", "open_in_app", {"reference": "John 3:16"}, "not running")
    pdf = expect(server, "John 3:16 KJV", "export_pdf", {"reference": "John 3:16", "editions": ["KJV"], "path": f"~/socinus-release-probe-{os.getpid()}.pdf"}, lambda v: v["bytes"] > 1000 and v["pages"] >= 1)
    if pdf and pdf.get("path") and os.path.exists(pdf["path"]):
        os.remove(pdf["path"])
    refused(server, "without reference or document", "export_pdf", {})
    study(server, lst, sermon)


def study(server, lst, sermon):
    """The study tools (src-tauri/src/mcp/study.rs) on the seeded user.db: each with a valid and an
    invalid call (unknown fields, unknown ids, impossible input)."""
    # Verse lists: entries, notes, headings, smart lists.
    refused(server, "with an unknown field", "verse_list", {"list": 1, "sql": "SELECT 1"}, "unknown argument")
    if lst:
        lid = lst["created"]["listId"]
        rows = expect(server, "of the probe list", "verse_list", {"list": lid}, lambda v: v["total"] == 3 and v["rows"][0]["type"] == "entry")
        if rows and rows.get("rows"):
            item = rows["rows"][0]["itemId"]
            expect(server, "", "set_verse_list_note", {"itemId": item, "note": "Release probe note"}, lambda v: v["updated"]["itemId"] == item and v["undoEntry"] is not None)
        expect(server, "", "add_verse_list_heading", {"list": lid, "title": "Release probe heading", "before": 0}, lambda v: v["created"]["headingId"] > 0)
    refused(server, "of an unknown entry", "set_verse_list_note", {"itemId": 999999999, "note": "x"})
    refused(server, "of an unknown list", "add_verse_list_heading", {"list": "no such list", "title": "x"})
    smart = expect(server, "of green and yellow highlights", "create_smart_list", {"name": "Release probe smart", "rule": {"kind": "highlight", "colors": ["green", "yellow"]}}, lambda v: v["created"]["smartListId"] > 0)
    if smart:
        expect(server, "of the smart list", "verse_list", {"smartList": smart["created"]["smartListId"]}, lambda v: isinstance(v["references"], list))
    refused(server, "of a search rule", "create_smart_list", {"name": "x", "rule": {"kind": "search"}})
    # Topic paths.
    path = expect(server, "with three stations", "create_topic_path", {"title": "Release probe path", "stations": [{"reference": "John 1:1-14", "comment": "The Word"}, {"dossier": "joh-1-1"}, {"strong": "G3056"}]}, lambda v: v["created"]["stations"] == 3)
    refused(server, "with a station of two targets", "create_topic_path", {"title": "x", "stations": [{"reference": "John 1:1", "strong": "G26"}]}, "exactly one")
    if path:
        pid = path["created"]["topicPathId"]
        expect(server, "", "add_topic_path_station", {"path": pid, "station": {"reference": "Phil 2:5-11"}}, lambda v: v["updated"]["stations"] == 4)
        expect(server, "the probe path", "topic_paths", {"id": pid}, lambda v: v["total"] == 4 and v["stations"][1]["kind"] == "dossier" and v["stations"][2]["kind"] == "entity")
    refused(server, "of an unknown path", "add_topic_path_station", {"path": 999999999, "station": {"reference": "John 1:1"}})
    refused(server, "of an unknown path", "topic_paths", {"id": 999999999})
    # Illustrations, sermons, the preaching log.
    expect(server, "", "create_illustration", {"kind": "story", "title": "Release probe story", "body": "A son comes home.", "tags": ["probe"], "references": "Luke 15:11-32"}, lambda v: v["created"]["illustrationId"] > 0)
    refused(server, "of an unknown kind", "create_illustration", {"title": "x", "kind": "joke"})
    expect(server, "by tag", "illustrations", {"tag": "probe"}, lambda v: v["total"] == 1)
    refused(server, "of an unknown id", "illustrations", {"id": 999999999})
    if sermon:
        expect(server, "of the probe sermon", "sermon_outline", {"documentId": sermon["created"]["documentId"]}, lambda v: v["outline"]["items"] == 1)
    refused(server, "of an unknown document", "sermon_outline", {"documentId": 999999999})
    if sermon:
        sid = sermon["created"]["documentId"]
        cue = expect(server, "song", "add_run_sheet_cue", {"documentId": sid, "kind": "song", "title": "Release probe hymn", "notes": "No. 1"}, lambda v: v["created"]["plannedSeconds"] == 240 and v["undoEntry"] is not None)
        if cue:
            cid = cue["created"]["cueId"]
            expect(server, "length", "update_run_sheet_cue", {"documentId": sid, "cueId": cid, "plannedSeconds": 180}, lambda v: v["updated"]["plannedSeconds"] == 180 and v["updated"]["fixed"] is True)
            expect(server, "of the probe sermon", "sermon_outline", {"documentId": sid, "part": "runSheet"}, lambda v: v["runSheet"]["rows"][0]["cueId"] == cid)
            expect(server, "", "remove_run_sheet_cue", {"documentId": sid, "cueId": cid}, lambda v: v["cues"] == 0)
    refused(server, "of an unknown kind", "add_run_sheet_cue", {"documentId": 999999999, "kind": "dance", "title": "x"})
    refused(server, "without a change", "update_run_sheet_cue", {"documentId": 999999999, "cueId": "x"})
    refused(server, "of an unknown document", "remove_run_sheet_cue", {"documentId": 999999999, "cueId": "x"})
    expect(server, "", "add_preaching_log_entry", {"title": "Release probe sermon", "date": "2026-12-06", "references": "Jas 1:19-27"}, lambda v: v["created"]["date"] == "2026-12-06")
    refused(server, "of an impossible date", "add_preaching_log_entry", {"title": "x", "date": "2026-02-30"}, "YYYY-MM-DD")
    expect(server, "on James 1:22", "preaching_log", {"reference": "Jas 1:22"}, lambda v: v["total"] >= 1)
    refused(server, "of an unknown entry", "preaching_log", {"id": 999999999})
    # Trainer and quizzes.
    expect(server, "", "trainer_stats", {}, lambda v: isinstance(v["decks"], list) and v["cards"]["total"] >= 0)
    refused(server, "with an unknown field", "trainer_stats", {"deck": 1}, "unknown argument")
    quiz = expect(server, "John 3 KJV", "create_quiz_draft", {"title": "Release probe quiz", "reference": "John 3", "edition": "KJV", "count": 5}, lambda v: 0 < v["created"]["questions"] <= 5)
    refused(server, "of a kind the generator does not make", "create_quiz_draft", {"title": "x", "reference": "John 3", "kinds": ["speaker"]})
    if quiz:
        expect(server, "the probe quiz", "quizzes", {"id": quiz["created"]["quizId"]}, lambda v: v["edition"] == "KJV" and v["questions"])
    refused(server, "of an unknown quiz", "quizzes", {"id": 999999999})
    # Own cross references and chains.
    link = expect(server, "John 3:16 → Rom 5:8", "create_cross_reference", {"from": "John 3:16", "to": "Rom 5:8", "kind": "parallel"}, lambda v: v["created"] is True)
    refused(server, "to itself", "create_cross_reference", {"from": "John 3:16", "to": "John 3:16"})
    expect(server, "at Rom 5", "own_cross_references", {"reference": "Rom 5"}, lambda v: v["total"] >= 1)
    refused(server, "of an invalid reference", "own_cross_references", {"reference": "Xyz 99,99"})
    if link:
        lid = link["crossReference"]["id"]
        expect(server, "", "delete_cross_reference", {"id": lid}, lambda v: v["deleted"]["id"] == lid)
    refused(server, "of an unknown link", "delete_cross_reference", {"id": 999999999})
    chain = expect(server, "of three passages", "create_chain", {"title": "Release probe chain", "passages": [{"reference": "Rom 3:23", "note": "All"}, {"reference": "Rom 6:23"}, {"reference": "Rom 5:8"}]}, lambda v: v["created"]["passages"] == 3 and v["undoEntry"] is not None)
    refused(server, "without a title", "create_chain", {"title": " "})
    if chain:
        cid = chain["created"]["chainId"]
        m = chain["memberIds"]
        expect(server, "list", "chain", {}, lambda v: any(c["id"] == cid for c in v["chains"]))
        expect(server, "rename", "update_chain", {"id": cid, "title": "Release probe chain (renamed)"}, lambda v: v["updated"]["title"] == "Release probe chain (renamed)")
        added = expect(server, "Rom 10:9", "add_chain_passage", {"chain": cid, "reference": "Rom 10:9", "position": 1}, lambda v: v["added"]["step"] == 2)
        expect(server, "note", "update_chain_passage", {"memberId": m[1], "note": "Wages"}, lambda v: v["memberId"] == m[1])
        expect(server, "reverse", "reorder_chain", {"chain": cid, "memberIds": [m[2], m[1], m[0]] + ([added["added"]["memberId"]] if added else [])}, lambda v: v["memberIds"][0] == m[2])
        expect(server, "", "remove_chain_passage", {"memberId": m[0]}, lambda v: v["removed"]["memberId"] == m[0])
        expect(server, "walked", "chain", {"id": cid}, lambda v: v["steps"][0]["memberId"] == m[2])
        expect(server, "", "delete_chain", {"id": cid}, lambda v: v["deleted"]["chainId"] == cid)
    refused(server, "of an unknown chain", "chain", {"id": 999999999})
    refused(server, "without title or intro", "update_chain", {"id": 999999999})
    refused(server, "of an unknown chain", "delete_chain", {"id": 999999999})
    refused(server, "of two passages", "add_chain_passage", {"chain": 999999999, "reference": "John 3:16; Rom 1:1"})
    refused(server, "of an unknown step", "update_chain_passage", {"memberId": 999999999, "note": "x"})
    refused(server, "of an unknown step", "remove_chain_passage", {"memberId": 999999999})
    refused(server, "of an unknown chain", "reorder_chain", {"chain": 999999999, "memberIds": [1]})
    # Reading progress.
    expect(server, "Gen 1-3", "mark_chapters_read", {"reference": "Gen 1-3", "edition": "KJV"}, lambda v: v["chapters"] == 3 and v["undoEntry"] is not None)
    refused(server, "of a chapter that does not exist", "mark_chapters_read", {"reference": "Gen 51"})
    expect(server, "of Genesis", "reading_progress", {"book": "Gen"}, lambda v: v["chaptersRead"] >= 3 and len(v["book"]["read"]) >= 3)
    refused(server, "of an unknown period", "reading_progress", {"period": "decade"})
    expect(server, "Gen 2", "unmark_chapters_read", {"reference": "Gen 2"}, lambda v: v["readingsRemoved"] >= 1)
    refused(server, "without a reference", "unmark_chapters_read", {})
    # Memory verses: the fixture's John 3:16 (LUT1912, deck "Grundverse") and the probe's own.
    mem = expect(server, "of the deck", "memory_verses", {"deck": "Grundverse"}, lambda v: v["total"] >= 1 and v["verses"][0]["edition"] == "LUT1912" and "text" not in v["verses"][0])
    refused(server, "with an unknown field", "memory_verses", {"text": True}, "unknown argument")
    if mem:
        mid = mem["verses"][0]["id"]
        expect(server, "good", "review_memory_verse", {"id": mid, "grade": "good"}, lambda v: v["reviewed"]["reviews"] >= 1 and v["undoEntry"] is not None)
        expect(server, "", "remove_memory_verses", {"ids": [mid]}, lambda v: v["removed"] == 1)
    refused(server, "with an unknown grade", "review_memory_verse", {"id": 1, "grade": "perfect"})
    refused(server, "of unknown ids", "remove_memory_verses", {"ids": [999999999]})
    # Saved searches of the 0.3.1 fixture: 1 Bible "Liebe" (LUT1912), 2 Strong H430, 3 works.
    expect(server, "list", "saved_searches", {}, lambda v: v["total"] >= 3 and {s["kind"] for s in v["searches"]} >= {"bible", "strong", "works"})
    expect(server, "Bible search 'Liebe'", "saved_searches", {"id": 1, "limit": 5}, lambda v: v["edition"] == "LUT1912" and 0 < len(v["references"]) <= 5 and "text" not in v["references"][0])
    expect(server, "Strong search H430", "saved_searches", {"id": 2, "limit": 5}, lambda v: v["total"] > 100 and all(r["canonId"] < 40000000 for r in v["references"]))
    expect(server, "works search", "saved_searches", {"id": 3, "limit": 3}, lambda v: len(v["hits"]) <= 3 and all(len(h["excerpt"]) <= 302 for h in v["hits"]))
    refused(server, "of an unknown search", "saved_searches", {"id": 999999999})
    refused(server, "over the page size", "saved_searches", {"id": 1, "limit": 51}, "out of range")


if data_dir:
    full()
else:
    basic()
print(f"smoke: MCP {'PASSED' if not failures else 'FAILED: ' + ', '.join(failures)}")
sys.exit(1 if failures else 0)
