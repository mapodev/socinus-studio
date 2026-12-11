"""Start of a BUILT bundle on the data folder of an older release (docs/RELEASE.md, "Release tests").

    python3 -I scripts/release/old_data_probe.py prepare <data dir> <user.db fixture .sql> <shelf file>
    python3 -I scripts/release/old_data_probe.py check <data dir> <log dir> <expected app version>

`prepare` writes what a user of 0.3.1 has on disk: a user.db of schema 13 with notes, highlights,
bookmarks, documents and a book project (src-tauri/src/user/fixtures/user-0.3.1.sql), and a
`sessions.json`/`windows.json` as 0.3.1 wrote them, whose workspace holds a reader and the shelf "My books" with the
one-shot request 0.3.1 saved after a Finder drop (`drop: [path]`, `nav`). That saved request is
issue #16: every start replayed it, `books_create` refused the path of an earlier run with
`[module:pick]`, and no import worked any more. `<shelf file>` is a real document at that path,
never approved in this run, a valid Word document, so a replayed import would succeed and show up as an imported book. (No `add`/`paste` requests: a regressed build would open the native
dialog or read the clipboard of the machine.)

The caller then starts the bundle with that data folder until the reader shows a chapter, gives
the window some seconds and quits it. `check` then requires:
- user.db migrated to the current schema with every row of the fixture still there, and the
  snapshot `user-<ms>-schema13.db` taken before the migration holding the old schema;
- `user-backups/app-version` = the bundle's version;
- the app log free of failed shelf commands (`books_create`, `books_pick`, `[module:pick]`) and of
  panics / React render errors;
- the dropped path gone from the saved workspace (the shelf strips the old request on mount and
  the workspace is saved again), the book not imported behind the user's back.
Exit code 1 unless everything holds."""
import glob
import json
import os
import sqlite3
import sys
import zipfile

# Rows of the 0.3.1 fixture that must survive the upgrade (table → count).
FIXTURE_ROWS = {
    "note_document": 3,
    "note": 2,
    "highlight": 4,
    "bookmark": 1,
    "saved_search": 3,
    "memory_verse": 1,
    "book_block": 2,
}


def docx(path):
    """A minimal valid Word document with a title and two references (what the shelf imports)."""
    body = "".join(
        f'<w:p><w:r><w:t xml:space="preserve">{line}</w:t></w:r></w:p>'
        for line in ("Die Formen des Gesetzes", "Wie Joh 3,16 sagt, hat Gott die Welt geliebt.", "Vgl. Röm 8,28.")
    )
    document = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body}</w:body></w:document>'
    rels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    types = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", types)
        z.writestr("_rels/.rels", rels)
        z.writestr("word/document.xml", document)


def prepare(data_dir, fixture, shelf_file):
    os.makedirs(data_dir, exist_ok=True)
    docx(shelf_file)
    db = os.path.join(data_dir, "user.db")
    if os.path.exists(db):
        sys.exit(f"old_data_probe: {db} exists already")
    with open(fixture, encoding="utf-8") as f, sqlite3.connect(db) as c:
        c.executescript(f.read())
    # The files as 0.3.1 wrote them (src-tauri/src/sessions.rs and windows.rs at v0.3.1): the window
    # shows a session, the session holds the dock layout with the saved shelf request.
    now = 1765400000000
    with open(os.path.join(data_dir, "sessions.json"), "w", encoding="utf-8") as f:
        json.dump({"sessions": [{"id": "s-rel031", "name": "Trinität", "renamed": False, "created": now, "lastUsed": now, "layout": layout(shelf_file), "links": None, "linkedTo": None, "meta": None}], "seq": 1}, f)
    with open(os.path.join(data_dir, "windows.json"), "w", encoding="utf-8") as f:
        json.dump({"windows": [{"label": "main", "bounds": None, "session": "s-rel031"}]}, f)
    print(f"old_data_probe: data folder of 0.3.1 prepared (schema {schema(db)})")


def layout(shelf_file):
    """Dockview JSON as 0.3.1's `saveCurrent` wrote it: a reader and the shelf with a saved drop."""
    return {
        "grid": {
            "root": {
                "type": "branch",
                "data": [
                    {"type": "leaf", "data": {"views": ["reader-main"], "activeView": "reader-main", "id": "1"}, "size": 700},
                    {"type": "leaf", "data": {"views": ["mybooks-1"], "activeView": "mybooks-1", "id": "2"}, "size": 500},
                ],
                "size": 800,
            },
            "width": 1200,
            "height": 800,
            "orientation": "HORIZONTAL",
        },
        "panels": {
            "reader-main": {"id": "reader-main", "contentComponent": "reader", "title": "Bibel", "params": {"group": "A"}},
            "mybooks-1": {"id": "mybooks-1", "contentComponent": "mybooks", "title": "Eigene Bücher", "params": {"group": None, "drop": [shelf_file], "nav": 1765400000000}},
        },
        "activeGroup": "2",
    }


def schema(db):
    with sqlite3.connect(f"file:{db}?mode=ro", uri=True) as c:
        return c.execute("SELECT max(version) FROM schema_version").fetchone()[0]


failures = []


def check_that(name, ok, detail=""):
    print(f"old-data:   {name}: {'OK' if ok else 'FAILED'}{(' - ' + str(detail)) if detail and not ok else ''}")
    if not ok:
        failures.append(name)


def check(data_dir, log_dir, version):
    db = os.path.join(data_dir, "user.db")
    with sqlite3.connect(f"file:{db}?mode=ro", uri=True) as c:
        current = c.execute("SELECT max(version) FROM schema_version").fetchone()[0]
        check_that("user.db migrated past schema 13", current > 13, current)
        for table, n in FIXTURE_ROWS.items():
            got = c.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
            check_that(f"{table}: {n} rows kept", got == n, f"{got} rows")
        titles = [r[0] for r in c.execute("SELECT title FROM note_document ORDER BY id")]
        check_that("note documents keep their titles", any(t.startswith("Alte Notiz") for t in titles), titles)
    snaps = glob.glob(os.path.join(data_dir, "user-backups", "user-*-schema13.db"))
    check_that("snapshot user-<ms>-schema13.db taken", len(snaps) == 1, os.listdir(os.path.join(data_dir, "user-backups")) if os.path.isdir(os.path.join(data_dir, "user-backups")) else "no user-backups")
    if snaps:
        check_that("snapshot holds schema 13", schema(snaps[0]) == 13, schema(snaps[0]))
    try:
        with open(os.path.join(data_dir, "user-backups", "app-version"), encoding="utf-8") as f:
            app_version = f.read().strip()
    except OSError as e:
        app_version = str(e)
    check_that(f"app-version = {version}", app_version == version, app_version)

    logs = sorted(glob.glob(os.path.join(log_dir, "*.log")))
    text = "".join(open(p, encoding="utf-8", errors="replace").read() for p in logs)
    check_that("app log written", bool(logs), log_dir)
    bad = [l for l in text.splitlines() if any(k in l for k in ("books_create", "books_pick", "books_from_clipboard", "[module:pick]", " panic: ", "panicked", "ui:react:"))]
    check_that("no failed shelf command, panic or render error in the log", not bad, "\n      ".join(bad[:5]))

    saved = ""
    for name in ("windows.json", "sessions.json"):
        p = os.path.join(data_dir, name)
        if os.path.exists(p):
            saved += open(p, encoding="utf-8").read()
    check_that("workspace saved again", '"mybooks' in saved, "no shelf panel in windows.json/sessions.json")
    check_that("the old drop request is gone from the saved workspace", '"drop"' not in saved and "Formen des Gestzes" not in saved)
    index = os.path.join(data_dir, "modules", "index.db")
    books = 0
    if os.path.exists(index):
        with sqlite3.connect(f"file:{index}?mode=ro", uri=True) as c:
            books = c.execute("SELECT count(*) FROM module").fetchone()[0]
    check_that("no book imported behind the user's back", books == 0, f"{books} modules")
    print(f"old-data: {'PASSED' if not failures else 'FAILED: ' + ', '.join(failures)}")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    if len(sys.argv) == 5 and sys.argv[1] == "prepare":
        prepare(*sys.argv[2:])
    elif len(sys.argv) == 5 and sys.argv[1] == "check":
        check(*sys.argv[2:])
    else:
        sys.exit(__doc__)
