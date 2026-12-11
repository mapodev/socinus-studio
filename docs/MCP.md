# AI access through MCP

Socinus Studio contains an MCP server (Model Context Protocol). AI clients such as Claude Desktop,
Claude Code, Cursor or VS Code can use it to look up Bible passages, the Hebrew/Greek lexicon, the
original text, cross references, dispute dossiers and the Socinian works, always with exact
citations.

The server is the installed program itself, started with `--mcp`. It speaks JSON-RPC 2.0 over
stdio, opens no window and does not start the Tauri event loop. The protocol layer is
[`rmcp`](https://crates.io/crates/rmcp), the official Rust SDK (Apache-2.0).

## Turning it on

Access is **off by default**. In Socinus Studio, open **Settings → AI access (MCP)** (German UI:
*Einstellungen → KI-Zugriff (MCP)*):

- **Allow AI access** turns all tools on. While it is off, clients can still connect and list the
  tools, but every call returns a message asking the user to enable access.
- **Notes and highlights** additionally allows `my_notes` and `my_highlights`. Both tools only read
  and are off by default.

Both switches live in `mcp.json` in the app data directory. The server reads the file on every
call, so a change applies immediately, even to clients that are already running.

## Setup per client

The settings panel shows ready-to-copy snippets containing the absolute path of the installed
program. Typical paths:

| OS | Program |
| --- | --- |
| macOS | `/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio` |
| Windows | `C:\Program Files\Socinus Studio\sozzini-studio.exe` |
| Linux | `/usr/bin/sozzini-studio` (deb/rpm) or the AppImage path |

### Claude Desktop

Click **Add to Claude Desktop** and confirm, then restart Claude Desktop. The app merges this entry
into `claude_desktop_config.json` and keeps all other entries. Before writing, it saves a copy of
the existing file as `claude_desktop_config.json.bak-<unix time>`. A file that is not valid JSON is
left untouched.

```json
{
  "mcpServers": {
    "socinus-studio": { "command": "/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio", "args": ["--mcp"] }
  }
}
```

The file is at `~/Library/Application Support/Claude/` on macOS, `%APPDATA%\Claude\` on Windows and
`~/.config/Claude/` on Linux.

### Claude Code

```sh
claude mcp add socinus-studio -- "/Applications/Socinus Studio.app/Contents/MacOS/sozzini-studio" --mcp
```

### Cursor, Windsurf and other `mcpServers` clients

Use the same JSON as for Claude Desktop, for example in `~/.cursor/mcp.json`.

### VS Code

`.vscode/mcp.json` (workspace) or the user-level MCP configuration:

```json
{ "servers": { "socinus-studio": { "type": "stdio", "command": "<program>", "args": ["--mcp"] } } }
```

### Any other client

Start `"<program>" --mcp` as a stdio server.

## Content and protection

The server opens the same encrypted packages as the app: from `SOZZINI_CONTENT_DIR` if set,
otherwise from the resource directory of the installed bundle. Every tool calls the same Rust
functions as the app's commands, so the protection layer (`src-tauri/src/guard/`) applies
unchanged:

- **Free texts** (Luther 1912, KJV, BSB, Elberfelder 1905, Biblia Gdańska, Septuagint and the
  public-domain editions of `bibles.szdb`, lexicon) are returned per passage. A call can return at
  most **3 chapters** and 24,000 characters of verse text.
- **Racovian NT 1630:** one chapter per call, at most 12 verses and 1,500 characters (the limits
  of the app's share function). Every call is also counted by the export rule and its hourly and
  daily rate limit (`guard::check_export`, kind `ai`; `docs/adr/0001-export-rule-v2.md`).
- **Works:** search results and passage lists return short excerpts of at most 300 characters,
  at most 5–8 per call. Excerpts are counted by the read throttle (`guard::check_read`).
  `get_quote` returns one quote of at most 1,200 characters from a single section and goes
  through `check_export`.
- **Rate limits are shared with the app.** The app and the server are separate processes. They
  share one budget through the HMAC-protected `guard.state` file in the app data directory: before
  each check, a process reloads the file under a file lock. When the budget runs out, the tool
  returns the pause message, for example "Export pause: … Please try again in 12 minutes."
- No tool accepts SQL. No tool returns whole works, databases, files or key material. Every tool
  result is capped at 40,000 characters.

Every quote carries an exact citation:

- **Works:** author, work, section, block and language, plus `workId`, `sectionId` and `block` for
  `get_quote`.
- **Bible text:** reference and edition code and title.

Results also include `socinusstudio://` links in the scheme of FEATURES N45:

- `socinusstudio://ref/John.3.16-John.3.18?edition=KJV`
- `socinusstudio://word/G26`
- `socinusstudio://work/<slug>?lang=de&section=<id>#block-<id>`
- `socinusstudio://dossier/<id>`

## Call log

The server appends each call to `mcp-log.jsonl` in the app data directory. An entry records the
time, the tool, its shortened arguments, success or error, the number of characters returned and
the client name. The returned text is never logged. The file keeps the last 200–400 entries. The
settings panel shows the most recent calls and can clear the log.

## Tools

All tools only read. Arguments named `lang` take `de`, `en` or `pl` and control book names,
reference notation and which work editions are searched.

References can be written in German, English or Polish notation:

- German: `Joh 3,16-18`, `1. Kor 13`, `Röm 3,21-4,8`, `Joh 3,16.18`
- English: `John 3:16`, `1 John 4:8`, `I Cor 13:4-7`
- Polish: `J 3,16`, `1 Kor 13,4`, `Ewangelia według Jana 1,14`
- OSIS: `John.3.16`

Separate several references with `;`.

| Tool | Arguments | Returns |
| --- | --- | --- |
| `bible_passage` | `reference`, `edition?`, `lang?` | Verses with citation and link. The default edition is LUT1912 for `de`, BSB for `en` and PLBG for `pl`. RNT1630 is limited as described above. |
| `bible_search` | `query`, `edition?`, `limit?` (≤ 30), `lang?` | Matching verses. Search words are combined with AND; the syntax supports `"phrase"`, `prefix*`, `-excluded` and `a OR b`. RNT1630 returns at most 5 hits of ≤ 300 characters. |
| `compare_editions` | `reference` (≤ 1 chapter), `editions[]` (≤ 6) | The passage side by side, up to 40 verses per edition. |
| `list_editions` | — | Code, title, language, licence, testaments and protection of each edition. |
| `word_study` | `strong` or `lemma`, `lang?` | Lexicon summary, occurrences, books, renderings per edition, morphology, forms, and the works citing verses with the word (titles and ids). A lemma also matches without diacritics, so `agape` finds `agapē`. |
| `lexicon_entry` | `strong`, `lang?` | Lemma, transliteration, pronunciation, and gloss and definition in de/en/pl. |
| `original_text` | `reference` (≤ 1 chapter), `lang?` | Hebrew or Greek words (TR) with Strong number, lemma, transliteration, gloss and morphology. |
| `cross_references` | `reference` (≤ 3 chapters), `edition?`, `lang?` | Cross references from the Treasury of Scripture Knowledge (TSK) with a preview of each target. |
| `passage_guide` | `reference` (≤ 3 chapters), `lang?` | Current outline headings, rare key words, repeated words and phrases, dossiers, the number of cross references, and 3 work excerpts. |
| `search_works` | `query`, `lang?`, `author?`, `limit?` (≤ 8) | Full-text hits in the works as cited excerpts of ≤ 300 characters, plus hit counts per work. |
| `get_quote` | `work` (id or slug), `block`, `section?`, `following?` (≤ 5), `lang?` | One quote of ≤ 1,200 characters from one section, with citation. |
| `meaning_search` | `query`, `scope?` (`bible`, `works` or `all`), `lang?`, `limit?` (≤ 10) | Verses and work paragraphs closest in meaning (semantic index), with cited excerpts. |
| `cited_answer` | `question`, `lang?`, `cursor?` | Up to 3 verbatim excerpts with citations, plus related verses. The answer is extractive: no generated text. |
| `socinians_on_verse` | `reference`, `lang?`, `offset?` | Ranked work passages citing the verse or range, 5 per call. |
| `dispute_dossier` | `id?` or `reference?`, `lang?` | Without arguments, all 63 dossiers. Otherwise the dossier with its question, work excerpts and catechism questions. |
| `catechism_on_verse` | `reference`, `lang?` | Questions of the Racovian Catechism that cite the passage. To read a question with its answer, call `get_quote` with the question's block and `following`. |
| `list_works` | `lang?`, `author?`, `limit?` (≤ 400) | Catalogue metadata: id, slug, language, title, author and year. |
| `list_authors` | — | Authors with the number of works and their languages. |
| `my_notes` | `query?`, `limit?` | The user's notes and note documents, read-only. Requires the second switch. |
| `my_highlights` | `reference?`, `limit?` | The user's highlights as references and colours, without text. Requires the second switch. |

**Resources** are small catalogues delivered as JSON: `socinusstudio://catalogue/editions`,
`…/works`, `…/authors` and `…/dossiers`.

**Errors:**

- Unknown methods and unknown tools are JSON-RPC errors; unknown methods return `-32601`.
- Problems a user can fix are returned as tool results with `isError: true` and a readable message,
  so the client shows them: access switched off, an invalid reference, a limit reached or a
  reading pause.

## Checking by hand

```sh
cd src-tauri && cargo build --bin sozzini-studio
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"cli","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | SOZZINI_CONTENT_DIR=../content target/debug/sozzini-studio --mcp
```

`SOZZINI_DATA_DIR` points the server at a different app data directory, which is useful for
testing without touching the real settings. A debug build never uses the real one anyway: like the
debug app it runs under the identifier `de.mapodev.socinusstudio.dev` (`run_identifier` in `lib.rs`).

## Code

| Path | Contents |
| --- | --- |
| `src-tauri/src/mcp/mod.rs` | Server: `rmcp` handler, stdio entry point, headless content lookup |
| `src-tauri/src/mcp/tools.rs` | Tool definitions and implementations |
| `src-tauri/src/mcp/refs.rs` | Reference parser for DE/EN/PL. The book table and the DE/EN aliases are read from `src/core/bibleref/*.ts` at compile time. |
| `src-tauri/src/mcp/settings.rs` | `mcp.json`, call log, Claude Desktop entry |
| `src-tauri/src/commands/mcp.rs` | Commands for the settings panel |
| `src/app/McpSettings.tsx` | Settings panel |
| `src/app/mcpSnippets.ts` | Client snippets |

Tests:

- `cargo test --lib mcp`: protocol round trips over an in-memory pipe, the switches, user data, and,
  with real packages, every tool plus the guard limits and pauses.
- `cargo test --lib guard`: shared counters between two processes.
