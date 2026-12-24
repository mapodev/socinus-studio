-- user.db of the PUBLISHED Socinus Studio 0.5.0 (schema 25), for the upgrade tests (user/tests_release_upgrade.rs).
-- Schema: the migration steps of the source at tag v0.5.0, compiled from there and run on an empty file, then
-- invented test data inserted in that version's schema (the rows of user-0.3.1.sql and one or two of every kind 0.4
-- and 0.5 added), dumped with `sqlite3 user.db .dump`. Do not edit the schema part by hand: it is what installed
-- copies of 0.5.0 have on disk.
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE schema_version (version INTEGER NOT NULL);
INSERT INTO schema_version VALUES(25);
CREATE TABLE highlight (id INTEGER PRIMARY KEY, anchor_type TEXT NOT NULL CHECK (anchor_type IN ('bible', 'work')),
         version     TEXT,
         canon_from  INTEGER,
         canon_to    INTEGER,
         word_from   INTEGER,
         word_to     INTEGER,
         work_slug   TEXT,
         lang        TEXT,
         block_id    INTEGER,
         char_start  INTEGER,
         char_end    INTEGER, color TEXT NOT NULL CHECK (color IN ('yellow', 'green', 'teal', 'blue', 'violet')),
           style TEXT NOT NULL CHECK (style IN ('fill', 'underline')),
           created_at INTEGER NOT NULL,
           updated_at INTEGER NOT NULL, CHECK ((anchor_type = 'bible' AND canon_from IS NOT NULL AND canon_to IS NOT NULL AND canon_to >= canon_from)
             OR (anchor_type = 'work' AND work_slug IS NOT NULL AND lang IS NOT NULL AND block_id IS NOT NULL
                 AND char_start IS NOT NULL AND char_end IS NOT NULL AND char_end > char_start)));
INSERT INTO highlight VALUES(1,'bible','LUT1912',43003016,43003016,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'yellow','fill',1765000008000,1765000008000);
INSERT INTO highlight VALUES(2,'bible','KJV',45005008,45005008,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'blue','underline',1765000009000,1765000009000);
INSERT INTO highlight VALUES(3,'bible','RNT1630',43001001,43001003,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'green','fill',1765000010000,1765000010000);
INSERT INTO highlight VALUES(4,'work',NULL,NULL,NULL,NULL,NULL,'sozzini-de-jesu-christo-servatore','de',12,5,30,'violet','fill',1765000011000,1765000011000);
CREATE TABLE note (id INTEGER PRIMARY KEY, anchor_type TEXT NOT NULL CHECK (anchor_type IN ('bible', 'work')),
         version     TEXT,
         canon_from  INTEGER,
         canon_to    INTEGER,
         word_from   INTEGER,
         word_to     INTEGER,
         work_slug   TEXT,
         lang        TEXT,
         block_id    INTEGER,
         char_start  INTEGER,
         char_end    INTEGER, body TEXT NOT NULL,
           created_at INTEGER NOT NULL,
           updated_at INTEGER NOT NULL, CHECK ((anchor_type = 'bible' AND canon_from IS NOT NULL AND canon_to IS NOT NULL AND canon_to >= canon_from)
             OR (anchor_type = 'work' AND work_slug IS NOT NULL AND lang IS NOT NULL AND block_id IS NOT NULL
                 AND char_start IS NOT NULL AND char_end IS NOT NULL AND char_end > char_start)));
INSERT INTO note VALUES(1,'bible','LUT1912',45008028,45008028,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'Denen, die Gott lieben – Trost in Röm 8,28.',1765000006000,1765000006000);
INSERT INTO note VALUES(2,'work',NULL,NULL,NULL,NULL,NULL,'sozzini-de-jesu-christo-servatore','de',12,0,40,'Notiz zu einem Werk (Sozzini).',1765000007000,1765000007000);
CREATE TABLE note_document (
       id         INTEGER PRIMARY KEY,
       title      TEXT NOT NULL,
       doc_json   TEXT NOT NULL,
       plain_text TEXT NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'study', 'sermon')), folder_id INTEGER);
INSERT INTO note_document VALUES(1,'Alte Notiz – Johannes','{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Siehe "},{"type":"text","text":"Joh 3,16","marks":[{"type":"passageLink","attrs":{"from":43003016,"to":43003016}}]},{"type":"text","text":" – Gottes Liebe zur Welt."}]}]}','Siehe Joh 3,16 – Gottes Liebe zur Welt.',1765000000000,1765000001000,'note',NULL);
INSERT INTO note_document VALUES(2,'Römerbrief-Studie','{"type":"study","passage":{"canonFrom":45003023,"canonTo":45003024},"version":"LUT1912","lang":"de","intro":"Alle haben gesündigt.","sections":[{"kind":"observe","title":"Beobachten","questions":[{"id":"q1","text":"Was sagt der Text über die Sünde?","answer":"","anchor":null,"label":""}]}],"quotes":[],"noteLines":4}','Alle haben gesündigt. Was sagt der Text über die Sünde?',1765000002000,1765000003000,'study',NULL);
INSERT INTO note_document VALUES(3,'Predigt über Psalm 23','{"type":"sermon","passage":{"canonFrom":19023001,"canonTo":19023006},"version":"LUT1912","lang":"de","items":[{"id":"i1","kind":"point","level":0,"text":"Der gute Hirte","refs":[{"canonFrom":43010011,"canonTo":43010011}]}]}','Der gute Hirte',1765000004000,1765000005000,'sermon',1);
CREATE TABLE tag (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(name)) > 0),
       created_at INTEGER NOT NULL);
INSERT INTO tag VALUES(1,'Gnade',1765000012000);
INSERT INTO tag VALUES(2,'Trinität',1765000012000);
CREATE TABLE tag_link (
       tag_id   INTEGER NOT NULL,
       owner    TEXT NOT NULL CHECK (owner IN ('document', 'note')),
       owner_id INTEGER NOT NULL,
       PRIMARY KEY (tag_id, owner, owner_id));
INSERT INTO tag_link VALUES(1,'document',1);
INSERT INTO tag_link VALUES(2,'document',2);
INSERT INTO tag_link VALUES(1,'note',1);
CREATE TABLE collection (
       id          INTEGER PRIMARY KEY,
       name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
       description TEXT NOT NULL DEFAULT '',
       position    INTEGER NOT NULL,
       created_at  INTEGER NOT NULL,
       updated_at  INTEGER NOT NULL);
INSERT INTO collection VALUES(1,'Trostverse','Für Krankenbesuche',0,1765000013000,1765000013000);
CREATE TABLE collection_item (id INTEGER PRIMARY KEY, collection_id INTEGER NOT NULL, anchor_type TEXT NOT NULL CHECK (anchor_type IN ('bible', 'work')),
         version     TEXT,
         canon_from  INTEGER,
         canon_to    INTEGER,
         word_from   INTEGER,
         word_to     INTEGER,
         work_slug   TEXT,
         lang        TEXT,
         block_id    INTEGER,
         char_start  INTEGER,
         char_end    INTEGER, label TEXT NOT NULL DEFAULT '',
           position INTEGER NOT NULL,
           added_at INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 4000), CHECK ((anchor_type = 'bible' AND canon_from IS NOT NULL AND canon_to IS NOT NULL AND canon_to >= canon_from)
             OR (anchor_type = 'work' AND work_slug IS NOT NULL AND lang IS NOT NULL AND block_id IS NOT NULL
                 AND char_start IS NOT NULL AND char_end IS NOT NULL AND char_end > char_start)));
INSERT INTO collection_item VALUES(1,1,'bible','LUT1912',19023001,19023006,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'Psalm 23',0,1765000014000,'');
INSERT INTO collection_item VALUES(2,1,'bible','LUT1912',23041010,23041010,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'',1,1765000015000,'');
INSERT INTO collection_item VALUES(3,1,'work',NULL,NULL,NULL,NULL,NULL,'sozzini-de-jesu-christo-servatore','de',58,0,25,'Zum Vergleich',2,1766000001000,'Eigene Bemerkung');
CREATE TABLE bookmark (id INTEGER PRIMARY KEY, anchor_type TEXT NOT NULL CHECK (anchor_type IN ('bible', 'work')),
         version     TEXT,
         canon_from  INTEGER,
         canon_to    INTEGER,
         word_from   INTEGER,
         word_to     INTEGER,
         work_slug   TEXT,
         lang        TEXT,
         block_id    INTEGER,
         char_start  INTEGER,
         char_end    INTEGER, label TEXT NOT NULL DEFAULT '',
           created_at INTEGER NOT NULL, category_id INTEGER, position INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', CHECK ((anchor_type = 'bible' AND canon_from IS NOT NULL AND canon_to IS NOT NULL AND canon_to >= canon_from)
             OR (anchor_type = 'work' AND work_slug IS NOT NULL AND lang IS NOT NULL AND block_id IS NOT NULL
                 AND char_start IS NOT NULL AND char_end IS NOT NULL AND char_end > char_start)));
INSERT INTO bookmark VALUES(1,'bible','LUT1912',19023001,19023001,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'Der gute Hirte',1765000021000,1,0,'für Sonntag');
INSERT INTO bookmark VALUES(2,'work',NULL,NULL,NULL,NULL,NULL,'sozzini-de-jesu-christo-servatore','de',57,3,64,'Hier weiterlesen',1766000000000,NULL,1,'');
CREATE TABLE folder (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
       position   INTEGER NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO folder VALUES(1,'Predigten 2026',0,1765000000000,1765000000000);
CREATE TABLE plan_state (
       plan_id    TEXT PRIMARY KEY CHECK (length(plan_id) BETWEEN 1 AND 64),
       start_day  INTEGER NOT NULL,
       active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
       updated_at INTEGER NOT NULL);
INSERT INTO plan_state VALUES('nt-90',20420,1,1765000019000);
CREATE TABLE plan_day (
       plan_id      TEXT NOT NULL,
       day          INTEGER NOT NULL CHECK (day >= 1),
       completed_at INTEGER NOT NULL,
       PRIMARY KEY (plan_id, day));
CREATE TABLE item_uid (
       owner    TEXT NOT NULL CHECK (owner IN ('document', 'note', 'highlight', 'collection')),
       uid      TEXT NOT NULL CHECK (length(uid) BETWEEN 8 AND 64),
       owner_id INTEGER NOT NULL,
       PRIMARY KEY (owner, uid));
INSERT INTO item_uid VALUES('document','doc-0001-alte-notiz',1);
INSERT INTO item_uid VALUES('highlight','hl-0001-joh-3-16',1);
CREATE TABLE drill_card (
       card_id       TEXT PRIMARY KEY CHECK (length(card_id) BETWEEN 3 AND 80),
       ease          REAL NOT NULL CHECK (ease BETWEEN 1.3 AND 5.0),
       interval_days INTEGER NOT NULL CHECK (interval_days >= 0),
       reps          INTEGER NOT NULL CHECK (reps >= 0),
       lapses        INTEGER NOT NULL CHECK (lapses >= 0),
       due_day       INTEGER NOT NULL,
       last_day      INTEGER NOT NULL,
       last_grade    INTEGER NOT NULL CHECK (last_grade BETWEEN 0 AND 3),
       updated_at    INTEGER NOT NULL);
INSERT INTO drill_card VALUES('strong:G26',2.600000000000000088,6,3,0,20430,20424,3,1765000020000);
CREATE TABLE undo_action (
       id           INTEGER PRIMARY KEY,
       scope        TEXT NOT NULL,
       kind         TEXT NOT NULL CHECK (kind IN ('db', 'ui', 'custom', 'info')),
       label_key    TEXT NOT NULL CHECK (length(label_key) <= 80),
       label_args   TEXT NOT NULL DEFAULT '{}',
       coalesce_key TEXT,
       state        TEXT NOT NULL CHECK (state IN ('done', 'undone')),
       undone_seq   INTEGER,
       payload      TEXT,
       changes      INTEGER NOT NULL DEFAULT 0,
       bytes        INTEGER NOT NULL DEFAULT 0,
       created_at   INTEGER NOT NULL,
       updated_at   INTEGER NOT NULL);
CREATE TABLE undo_change (
       id        INTEGER PRIMARY KEY,
       action_id INTEGER NOT NULL,
       tbl       TEXT NOT NULL,
       rid       INTEGER NOT NULL,
       op        TEXT NOT NULL CHECK (op IN ('insert', 'update', 'delete')),
       old_row   TEXT,
       new_row   TEXT);
CREATE TABLE custom_plan (
       id         TEXT PRIMARY KEY CHECK (id LIKE 'u-%' AND length(id) <= 64),
       name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
       spec_json  TEXT NOT NULL CHECK (length(spec_json) <= 8192),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO custom_plan VALUES('u-roemer','Römer in 16 Tagen','{"kind":"books","books":[45],"days":16}',1765000027000,1765000027000);
CREATE TABLE prayer_list (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
       position   INTEGER NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO prayer_list VALUES(1,'Gemeinde',0,1765000024000,1765000024000);
CREATE TABLE prayer_item (
       id          INTEGER PRIMARY KEY,
       list_id     INTEGER NOT NULL,
       title       TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       body        TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 20000),
       status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'archived')),
       schedule    TEXT NOT NULL DEFAULT 'none' CHECK (length(schedule) <= 16),
       answered_at INTEGER,
       answer_note TEXT CHECK (answer_note IS NULL OR length(answer_note) <= 4000),
       position    INTEGER NOT NULL,
       created_at  INTEGER NOT NULL,
       updated_at  INTEGER NOT NULL);
INSERT INTO prayer_item VALUES(1,1,'Für die Kranken','Jak 5,14','open','daily',NULL,NULL,0,1765000025000,1765000025000);
CREATE TABLE prayer_ref (
       id          INTEGER PRIMARY KEY,
       item_id     INTEGER NOT NULL,
       anchor_type TEXT NOT NULL CHECK (anchor_type = 'bible'),
       version     TEXT,
       canon_from  INTEGER NOT NULL,
       canon_to    INTEGER NOT NULL,
       word_from   INTEGER,
       word_to     INTEGER,
       work_slug   TEXT,
       lang        TEXT,
       block_id    INTEGER,
       char_start  INTEGER,
       char_end    INTEGER,
       CHECK (canon_to >= canon_from));
INSERT INTO prayer_ref VALUES(1,1,'bible','LUT1912',59005014,59005015,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
CREATE TABLE prayer_log (
       item_id INTEGER NOT NULL,
       day     INTEGER NOT NULL CHECK (day BETWEEN 0 AND 200000),
       PRIMARY KEY (item_id, day));
CREATE TABLE memory_verse (id INTEGER PRIMARY KEY, anchor_type TEXT NOT NULL CHECK (anchor_type IN ('bible', 'work')),
         version     TEXT,
         canon_from  INTEGER,
         canon_to    INTEGER,
         word_from   INTEGER,
         word_to     INTEGER,
         work_slug   TEXT,
         lang        TEXT,
         block_id    INTEGER,
         char_start  INTEGER,
         char_end    INTEGER, deck          TEXT NOT NULL DEFAULT '' CHECK (length(deck) <= 80),
           ease          REAL NOT NULL DEFAULT 2.5 CHECK (ease BETWEEN 1.3 AND 5.0),
           interval_days INTEGER NOT NULL DEFAULT 0 CHECK (interval_days >= 0),
           reps          INTEGER NOT NULL DEFAULT 0 CHECK (reps >= 0),
           lapses        INTEGER NOT NULL DEFAULT 0 CHECK (lapses >= 0),
           due_day       INTEGER NOT NULL,
           last_day      INTEGER,
           last_grade    INTEGER CHECK (last_grade BETWEEN 0 AND 3),
           created_at    INTEGER NOT NULL,
           updated_at    INTEGER NOT NULL, CHECK ((anchor_type = 'bible' AND canon_from IS NOT NULL AND canon_to IS NOT NULL AND canon_to >= canon_from)
             OR (anchor_type = 'work' AND work_slug IS NOT NULL AND lang IS NOT NULL AND block_id IS NOT NULL
                 AND char_start IS NOT NULL AND char_end IS NOT NULL AND char_end > char_start)), CHECK (anchor_type = 'bible' AND version IS NOT NULL AND word_from IS NULL));
INSERT INTO memory_verse VALUES(1,'bible','LUT1912',43003016,43003016,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'Grundverse',2.5,0,0,0,20430,NULL,NULL,1765000026000,1765000026000);
CREATE TABLE IF NOT EXISTS "history" (id INTEGER PRIMARY KEY AUTOINCREMENT, anchor_type TEXT NOT NULL CHECK (anchor_type IN ('bible', 'work')),
         version     TEXT,
         canon_from  INTEGER,
         canon_to    INTEGER,
         word_from   INTEGER,
         word_to     INTEGER,
         work_slug   TEXT,
         lang        TEXT,
         block_id    INTEGER,
         char_start  INTEGER,
         char_end    INTEGER, visited_at INTEGER NOT NULL, CHECK ((anchor_type = 'bible' AND canon_from IS NOT NULL AND canon_to IS NOT NULL AND canon_to >= canon_from)
             OR (anchor_type = 'work' AND work_slug IS NOT NULL AND lang IS NOT NULL AND block_id IS NOT NULL
                 AND char_start IS NOT NULL AND char_end IS NOT NULL AND char_end > char_start)));
INSERT INTO history VALUES(1,'bible','LUT1912',43001001,43001001,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1765000016000);
INSERT INTO history VALUES(2,'bible','LUT1912',43003016,43003016,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1765000017000);
INSERT INTO history VALUES(3,'bible','KJV',1001001,1001001,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1765000018000);
CREATE TABLE bookmark_category (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
       color      TEXT NOT NULL CHECK (color IN ('yellow', 'green', 'teal', 'blue', 'violet')),
       position   INTEGER NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO bookmark_category VALUES(1,'Predigtstellen','teal',0,1765000021000,1765000021000);
CREATE TABLE highlight_label (
       color      TEXT PRIMARY KEY CHECK (color IN ('yellow', 'green', 'teal', 'blue', 'violet')),
       name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
       updated_at INTEGER NOT NULL);
INSERT INTO highlight_label VALUES('yellow','Verheißung',1765000022000);
INSERT INTO highlight_label VALUES('blue','Gebot',1765000022000);
CREATE TABLE saved_search (
       id           INTEGER PRIMARY KEY,
       name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
       kind         TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 16),
       query        TEXT NOT NULL CHECK (length(query) <= 2000),
       filters_json TEXT NOT NULL DEFAULT '{}' CHECK (length(filters_json) <= 4096),
       created_at   INTEGER NOT NULL,
       updated_at   INTEGER NOT NULL);
INSERT INTO saved_search VALUES(1,'Liebe','bible','Liebe','{"version":"LUT1912"}',1765000023000,1765000023000);
INSERT INTO saved_search VALUES(2,'Elohim','strong','H430','{"version":"LUT1912"}',1765000023000,1765000023000);
INSERT INTO saved_search VALUES(3,'Rechtfertigung','works','Rechtfertigung','{}',1765000023000,1765000023000);
CREATE TABLE book_project (
       id         INTEGER PRIMARY KEY,
       title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       subtitle   TEXT NOT NULL DEFAULT '' CHECK (length(subtitle) <= 300),
       author     TEXT NOT NULL DEFAULT '' CHECK (length(author) <= 200),
       lang       TEXT NOT NULL DEFAULT 'de' CHECK (lang IN ('de', 'en', 'pl')),
       page_size  TEXT NOT NULL DEFAULT 'a5' CHECK (page_size IN ('a4', 'a5', '6x9', '5x8')),
       font       TEXT NOT NULL DEFAULT 'atkinson' CHECK (font IN ('sans', 'atkinson', 'serif')),
       toc        INTEGER NOT NULL DEFAULT 1 CHECK (toc IN (0, 1)),
       cover      INTEGER NOT NULL DEFAULT 1 CHECK (cover IN (0, 1)),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO book_project VALUES(1,'Mein Buch über die Gnade','Studien','Ich','de','a5','atkinson',1,1,1765000028000,1765000028000);
CREATE TABLE book_block (
       id         INTEGER PRIMARY KEY,
       project_id INTEGER NOT NULL,
       position   INTEGER NOT NULL,
       kind       TEXT NOT NULL CHECK (kind IN ('heading', 'text', 'bible', 'quote', 'pageBreak')),
       data       TEXT NOT NULL CHECK (json_valid(data) AND length(data) <= 65536),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO book_block VALUES(1,1,0,'heading','{"text":"Einleitung","level":1}',1765000029000,1765000029000);
INSERT INTO book_block VALUES(2,1,1,'bible','{"from":43003016,"to":43003016,"version":"LUT1912"}',1765000029000,1765000029000);
CREATE TABLE doc_link_src (doc_id INTEGER PRIMARY KEY, sig TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE doc_link (
       doc_id     INTEGER NOT NULL,
       kind       TEXT NOT NULL CHECK (kind IN ('doc', 'title', 'book', 'bible')),
       key        TEXT NOT NULL,
       canon_from INTEGER NOT NULL,
       canon_to   INTEGER NOT NULL,
       context    TEXT NOT NULL DEFAULT '',
       PRIMARY KEY (doc_id, kind, key, canon_from, canon_to)) WITHOUT ROWID;
CREATE TABLE sync_record (entity TEXT NOT NULL, id TEXT NOT NULL, rec TEXT NOT NULL, PRIMARY KEY (entity, id));
CREATE TABLE sync_map (entity TEXT NOT NULL, lkey TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (entity, lkey));
CREATE TABLE sync_capture (seq INTEGER PRIMARY KEY, tbl TEXT NOT NULL, lkey TEXT NOT NULL, col TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE sync_dirty (entity TEXT NOT NULL, id TEXT NOT NULL, field TEXT NOT NULL, h TEXT NOT NULL, PRIMARY KEY (entity, id, field));
CREATE TABLE sync_snap (entity TEXT NOT NULL, id TEXT NOT NULL, row TEXT NOT NULL, PRIMARY KEY (entity, id));
CREATE TABLE sync_conflict (entity TEXT NOT NULL, lkey TEXT NOT NULL, ref TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (entity, lkey));
CREATE TABLE sync_local (entity TEXT NOT NULL, id TEXT NOT NULL, row TEXT NOT NULL, PRIMARY KEY (entity, id));
CREATE TABLE sync_ctx (enabled INTEGER NOT NULL, applying INTEGER NOT NULL);
INSERT INTO sync_ctx VALUES(0,0);
CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE search_range (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
       spec       TEXT NOT NULL CHECK (length(spec) BETWEEN 1 AND 1000),
       spans_json TEXT NOT NULL CHECK (length(spans_json) <= 12000),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO search_range VALUES(1,'Paulusbriefe','Röm-Phlm','[[45000000,57999999]]',1766000004000,1766000004000);
CREATE TABLE preaching_entry (
       id         INTEGER PRIMARY KEY,
       held_at    INTEGER NOT NULL,
       duration_s INTEGER NOT NULL DEFAULT 0 CHECK (duration_s BETWEEN 0 AND 172800),
       kind       TEXT NOT NULL CHECK (kind IN ('stream', 'presentation', 'manual')),
       title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       place      TEXT NOT NULL DEFAULT '' CHECK (length(place) <= 200),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO preaching_entry VALUES(1,1766000005000,1500,'manual','Der gute Hirte','Hauskreis',1766000005000,1766000005000);
CREATE TABLE preaching_passage (
       id         INTEGER PRIMARY KEY,
       entry_id   INTEGER NOT NULL,
       position   INTEGER NOT NULL,
       canon_from INTEGER NOT NULL,
       canon_to   INTEGER NOT NULL,
       CHECK (canon_to >= canon_from));
INSERT INTO preaching_passage VALUES(1,1,0,19023001,19023006);
CREATE TABLE preaching_mark (
       id         INTEGER PRIMARY KEY,
       entry_id   INTEGER NOT NULL,
       position   INTEGER NOT NULL,
       offset_s   INTEGER NOT NULL CHECK (offset_s BETWEEN 0 AND 172800),
       canon_from INTEGER,
       canon_to   INTEGER,
       label      TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 200),
       CHECK ((canon_from IS NULL) = (canon_to IS NULL)),
       CHECK (canon_from IS NOT NULL OR length(trim(label)) > 0));
INSERT INTO preaching_mark VALUES(1,1,0,60,19023001,19023001,'');
CREATE TABLE topic_path (
       id         INTEGER PRIMARY KEY,
       title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       intro      TEXT NOT NULL DEFAULT '' CHECK (length(intro) <= 4000),
       origin     TEXT NOT NULL DEFAULT '' CHECK (length(origin) <= 64),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO topic_path VALUES(1,'Gottes Liebe','Drei Stationen','',1766000006000,1766000006000);
CREATE TABLE topic_station (
       id         INTEGER PRIMARY KEY,
       path_id    INTEGER NOT NULL,
       position   INTEGER NOT NULL,
       kind       TEXT NOT NULL CHECK (kind IN ('bible', 'work', 'dossier', 'entity', 'note', 'list')),
       canon_from INTEGER,
       canon_to   INTEGER,
       work_slug  TEXT,
       lang       TEXT,
       block_id   INTEGER,
       target     TEXT NOT NULL DEFAULT '' CHECK (length(target) <= 160),
       title      TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 200),
       comment    TEXT NOT NULL DEFAULT '' CHECK (length(comment) <= 4000),
       question   TEXT NOT NULL DEFAULT '' CHECK (length(question) <= 1000),
       CHECK ((kind = 'bible') = (canon_from IS NOT NULL AND canon_to IS NOT NULL)),
       CHECK (canon_to IS NULL OR canon_to >= canon_from),
       CHECK ((kind = 'work') = (work_slug IS NOT NULL AND lang IS NOT NULL AND block_id IS NOT NULL)));
INSERT INTO topic_station VALUES(1,1,0,'bible',43003016,43003016,NULL,NULL,NULL,'','Johannes','','');
INSERT INTO topic_station VALUES(2,1,1,'work',NULL,NULL,'sozzini-de-jesu-christo-servatore','de',12,'','Sozzini','','');
CREATE TABLE illustration (
       id         INTEGER PRIMARY KEY,
       uid        TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
       kind       TEXT NOT NULL CHECK (kind IN ('illustration', 'story', 'quote')),
       title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       body       TEXT NOT NULL CHECK (length(body) <= 20000),
       source     TEXT NOT NULL DEFAULT '' CHECK (length(source) <= 300),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO illustration VALUES(1,'ill-0001-der-hirte','story','Der Hirte','Ein Hirte zählt abends seine Schafe.','Eigenes',1766000007000,1766000007000);
CREATE TABLE illustration_tag (
       id              INTEGER PRIMARY KEY,
       illustration_id INTEGER NOT NULL,
       position        INTEGER NOT NULL,
       tag             TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(tag)) BETWEEN 1 AND 40));
INSERT INTO illustration_tag VALUES(1,1,0,'Fürsorge');
CREATE TABLE illustration_passage (
       id              INTEGER PRIMARY KEY,
       illustration_id INTEGER NOT NULL,
       position        INTEGER NOT NULL,
       canon_from      INTEGER NOT NULL,
       canon_to        INTEGER NOT NULL,
       CHECK (canon_to >= canon_from));
INSERT INTO illustration_passage VALUES(1,1,0,43010011,43010011);
CREATE TABLE trainer_deck (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
       spec       TEXT NOT NULL CHECK (length(spec) BETWEEN 2 AND 16000),
       position   INTEGER NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
CREATE TABLE trainer_card (
       testament     TEXT NOT NULL CHECK (testament IN ('OT', 'NT')),
       strong        INTEGER NOT NULL CHECK (strong BETWEEN 1 AND 99999),
       ease          REAL NOT NULL CHECK (ease BETWEEN 1.3 AND 5.0),
       interval_days INTEGER NOT NULL CHECK (interval_days >= 0),
       reps          INTEGER NOT NULL CHECK (reps >= 0),
       lapses        INTEGER NOT NULL CHECK (lapses >= 0),
       due_day       INTEGER NOT NULL,
       last_day      INTEGER NOT NULL,
       last_grade    INTEGER NOT NULL CHECK (last_grade BETWEEN 0 AND 3),
       updated_at    INTEGER NOT NULL,
       PRIMARY KEY (testament, strong));
INSERT INTO trainer_card VALUES('NT',26,2.5,6,2,0,20440,20434,2,1766000008000);
CREATE TABLE trainer_day (
       day        INTEGER NOT NULL CHECK (day BETWEEN 0 AND 200000),
       kind       TEXT NOT NULL CHECK (kind IN ('vocab', 'parse')),
       reviews    INTEGER NOT NULL CHECK (reviews >= 0),
       correct    INTEGER NOT NULL CHECK (correct >= 0),
       updated_at INTEGER NOT NULL,
       PRIMARY KEY (day, kind));
INSERT INTO trainer_day VALUES(20434,'vocab',10,8,1766000008000);
CREATE TABLE trainer_parse_stat (
       testament  TEXT NOT NULL CHECK (testament IN ('OT', 'NT')),
       category   TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 20),
       attempts   INTEGER NOT NULL CHECK (attempts >= 0),
       correct    INTEGER NOT NULL CHECK (correct >= 0),
       updated_at INTEGER NOT NULL,
       PRIMARY KEY (testament, category));
CREATE TABLE trainer_lookup (
       testament TEXT NOT NULL CHECK (testament IN ('OT', 'NT')),
       strong    INTEGER NOT NULL CHECK (strong BETWEEN 1 AND 99999),
       looked_at INTEGER NOT NULL,
       PRIMARY KEY (testament, strong));
CREATE TABLE trainer_setting (
       key        TEXT PRIMARY KEY CHECK (key IN ('daily_goal')),
       value      INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO trainer_setting VALUES('daily_goal',20,1766000008000);
CREATE TABLE collection_heading (
       id            INTEGER PRIMARY KEY,
       collection_id INTEGER NOT NULL,
       title         TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       position      INTEGER NOT NULL,
       created_at    INTEGER NOT NULL);
INSERT INTO collection_heading VALUES(1,1,'Psalmen',0,1766000002000);
CREATE TABLE smart_list (
       id         INTEGER PRIMARY KEY,
       name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
       rule_json  TEXT NOT NULL CHECK (length(rule_json) <= 8192),
       position   INTEGER NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO smart_list VALUES(1,'Gnade','{"kind":"tag","tag":"Gnade"}',0,1766000003000,1766000003000);
CREATE TABLE quiz (
       id         INTEGER PRIMARY KEY,
       uid        TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
       title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       body       TEXT NOT NULL CHECK (length(body) <= 1000000),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO quiz VALUES(1,'quiz-0001-hirte','Psalmen','{"version":"","lang":"de","seconds":0,"teams":[],"questions":[{"id":"q1","kind":"trueFalse","prompt":"Psalm 23 handelt vom Hirten.","options":[],"answer":0,"range":[19023001,19023001],"verse":"","points":1,"note":""}]}',1766000009000,1766000009000);
CREATE TABLE cross_link (
       id             INTEGER PRIMARY KEY,
       from_canon     INTEGER NOT NULL,
       from_canon_end INTEGER NOT NULL,
       to_canon       INTEGER NOT NULL,
       to_canon_end   INTEGER NOT NULL,
       kind           TEXT NOT NULL DEFAULT '' CHECK (kind IN ('', 'parallel', 'contrast', 'fulfilment', 'quotation', 'theme')),
       label          TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 200),
       note           TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
       created_at     INTEGER NOT NULL,
       updated_at     INTEGER NOT NULL,
       CHECK (from_canon_end >= from_canon AND to_canon_end >= to_canon));
INSERT INTO cross_link VALUES(1,19023001,19023001,43010011,43010011,'theme','Hirte','',1766000011000,1766000011000);
CREATE TABLE chain (
       id         INTEGER PRIMARY KEY,
       title      TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
       intro      TEXT NOT NULL DEFAULT '' CHECK (length(intro) <= 4000),
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL);
INSERT INTO chain VALUES(1,'Hirte','',1766000010000,1766000010000);
CREATE TABLE chain_member (
       id         INTEGER PRIMARY KEY,
       chain_id   INTEGER NOT NULL,
       position   INTEGER NOT NULL,
       canon_from INTEGER NOT NULL,
       canon_to   INTEGER NOT NULL,
       note       TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
       CHECK (canon_to >= canon_from));
INSERT INTO chain_member VALUES(1,1,0,19023001,19023001,'');
INSERT INTO chain_member VALUES(2,1,1,43010011,43010011,'Erfüllung');
CREATE TABLE IF NOT EXISTS "reading_log" (
       id        INTEGER PRIMARY KEY AUTOINCREMENT,
       kind      TEXT NOT NULL CHECK (kind IN ('chapter', 'section')),
       book      INTEGER,
       chapter   INTEGER,
       work_slug TEXT,
       lang      TEXT,
       section   TEXT,
       version   TEXT CHECK (version IS NULL OR length(version) BETWEEN 2 AND 40),
       source    TEXT NOT NULL CHECK (source IN ('auto', 'manual', 'plan', 'mobile', 'sync')),
       ref       TEXT NOT NULL DEFAULT '' CHECK (length(ref) <= 80),
       read_at   INTEGER NOT NULL,
       CHECK ((kind = 'chapter' AND book BETWEEN 1 AND 66 AND chapter BETWEEN 1 AND 150
               AND work_slug IS NULL AND lang IS NULL AND section IS NULL)
           OR (kind = 'section' AND book IS NULL AND chapter IS NULL AND length(work_slug) BETWEEN 1 AND 100
               AND length(lang) BETWEEN 2 AND 3 AND length(section) BETWEEN 1 AND 120)));
INSERT INTO reading_log VALUES(1,'chapter',43,3,NULL,NULL,NULL,'LUT1912','auto','',1766000012000);
INSERT INTO reading_log VALUES(2,'section',NULL,NULL,'sozzini-de-jesu-christo-servatore','de','1',NULL,'manual','',1766000013000);
INSERT INTO sqlite_sequence VALUES('history',3);
INSERT INTO sqlite_sequence VALUES('reading_log',2);
CREATE TRIGGER tag_delete_links AFTER DELETE ON tag BEGIN DELETE FROM tag_link WHERE tag_id = OLD.id; END;
CREATE TRIGGER note_document_delete_links AFTER DELETE ON note_document
     BEGIN DELETE FROM tag_link WHERE owner = 'document' AND owner_id = OLD.id; END;
CREATE TRIGGER note_delete_links AFTER DELETE ON note
     BEGIN DELETE FROM tag_link WHERE owner = 'note' AND owner_id = OLD.id; END;
CREATE TRIGGER collection_delete_items AFTER DELETE ON collection
     BEGIN DELETE FROM collection_item WHERE collection_id = OLD.id; END;
CREATE TRIGGER folder_delete_documents AFTER DELETE ON folder
     BEGIN UPDATE note_document SET folder_id = NULL WHERE folder_id = OLD.id; END;
CREATE TRIGGER plan_state_delete_days AFTER DELETE ON plan_state
     BEGIN DELETE FROM plan_day WHERE plan_id = OLD.plan_id; END;
CREATE TRIGGER item_uid_document AFTER DELETE ON note_document
     BEGIN DELETE FROM item_uid WHERE owner = 'document' AND owner_id = OLD.id; END;
CREATE TRIGGER item_uid_note AFTER DELETE ON note
     BEGIN DELETE FROM item_uid WHERE owner = 'note' AND owner_id = OLD.id; END;
CREATE TRIGGER item_uid_highlight AFTER DELETE ON highlight
     BEGIN DELETE FROM item_uid WHERE owner = 'highlight' AND owner_id = OLD.id; END;
CREATE TRIGGER item_uid_collection AFTER DELETE ON collection
     BEGIN DELETE FROM item_uid WHERE owner = 'collection' AND owner_id = OLD.id; END;
CREATE TRIGGER undo_action_delete_changes AFTER DELETE ON undo_action
     BEGIN DELETE FROM undo_change WHERE action_id = OLD.id; END;
CREATE TRIGGER custom_plan_delete_progress AFTER DELETE ON custom_plan
     BEGIN DELETE FROM plan_state WHERE plan_id = OLD.id; END;
CREATE TRIGGER prayer_list_delete_items AFTER DELETE ON prayer_list
     BEGIN DELETE FROM prayer_item WHERE list_id = OLD.id; END;
CREATE TRIGGER prayer_item_delete_children AFTER DELETE ON prayer_item
     BEGIN DELETE FROM prayer_ref WHERE item_id = OLD.id; DELETE FROM prayer_log WHERE item_id = OLD.id; END;
CREATE TRIGGER bookmark_category_delete AFTER DELETE ON bookmark_category
     BEGIN UPDATE bookmark SET category_id = NULL WHERE category_id = OLD.id; END;
CREATE TRIGGER book_project_delete_blocks AFTER DELETE ON book_project
     BEGIN DELETE FROM book_block WHERE project_id = OLD.id; END;
CREATE TRIGGER preaching_entry_delete_children AFTER DELETE ON preaching_entry
     BEGIN DELETE FROM preaching_passage WHERE entry_id = OLD.id; DELETE FROM preaching_mark WHERE entry_id = OLD.id; END;
CREATE TRIGGER topic_path_delete_stations AFTER DELETE ON topic_path
     BEGIN DELETE FROM topic_station WHERE path_id = OLD.id; END;
CREATE TRIGGER illustration_delete_children AFTER DELETE ON illustration
     BEGIN DELETE FROM illustration_tag WHERE illustration_id = OLD.id; DELETE FROM illustration_passage WHERE illustration_id = OLD.id; END;
CREATE TRIGGER collection_delete_headings AFTER DELETE ON collection
     BEGIN DELETE FROM collection_heading WHERE collection_id = OLD.id; END;
CREATE TRIGGER chain_delete_members AFTER DELETE ON chain
     BEGIN DELETE FROM chain_member WHERE chain_id = OLD.id; END;
CREATE INDEX highlight_bible_idx ON highlight (anchor_type, canon_from, canon_to);
CREATE INDEX highlight_work_idx ON highlight (work_slug, lang, block_id);
CREATE INDEX note_bible_idx ON note (anchor_type, canon_from, canon_to);
CREATE INDEX note_work_idx ON note (work_slug, lang, block_id);
CREATE INDEX tag_link_owner_idx ON tag_link (owner, owner_id);
CREATE INDEX collection_item_idx ON collection_item (collection_id, position);
CREATE INDEX note_document_folder_idx ON note_document (folder_id);
CREATE INDEX item_uid_owner_idx ON item_uid (owner, owner_id);
CREATE INDEX undo_action_scope_idx ON undo_action (scope, state, id);
CREATE INDEX undo_change_action_idx ON undo_change (action_id, id);
CREATE INDEX prayer_item_list_idx ON prayer_item (list_id, position);
CREATE INDEX prayer_ref_item_idx ON prayer_ref (item_id);
CREATE UNIQUE INDEX memory_verse_passage_idx ON memory_verse (deck, version, canon_from, canon_to);
CREATE INDEX memory_verse_due_idx ON memory_verse (due_day);
CREATE INDEX history_visited_idx ON history (visited_at, id);
CREATE INDEX bookmark_category_idx ON bookmark (category_id);
CREATE INDEX book_block_project_idx ON book_block (project_id, position);
CREATE INDEX doc_link_target_idx ON doc_link (kind, key);
CREATE INDEX doc_link_bible_idx ON doc_link (kind, canon_from, canon_to);
CREATE UNIQUE INDEX sync_map_id_idx ON sync_map (entity, id);
CREATE INDEX preaching_entry_held_idx ON preaching_entry (held_at);
CREATE INDEX preaching_passage_entry_idx ON preaching_passage (entry_id, position);
CREATE INDEX preaching_passage_range_idx ON preaching_passage (canon_from, canon_to);
CREATE INDEX preaching_mark_entry_idx ON preaching_mark (entry_id, position);
CREATE INDEX topic_station_path_idx ON topic_station (path_id, position);
CREATE INDEX illustration_updated_idx ON illustration (updated_at);
CREATE INDEX illustration_tag_owner_idx ON illustration_tag (illustration_id, position);
CREATE INDEX illustration_tag_name_idx ON illustration_tag (tag);
CREATE INDEX illustration_passage_owner_idx ON illustration_passage (illustration_id, position);
CREATE INDEX illustration_passage_range_idx ON illustration_passage (canon_from, canon_to);
CREATE INDEX trainer_card_due_idx ON trainer_card (due_day);
CREATE INDEX collection_heading_idx ON collection_heading (collection_id, position);
CREATE INDEX quiz_updated_idx ON quiz (updated_at);
CREATE INDEX cross_link_from_idx ON cross_link (from_canon, from_canon_end);
CREATE INDEX cross_link_to_idx ON cross_link (to_canon, to_canon_end);
CREATE INDEX chain_member_chain_idx ON chain_member (chain_id, position);
CREATE INDEX chain_member_canon_idx ON chain_member (canon_from, canon_to);
CREATE INDEX reading_log_chapter_idx ON reading_log (book, chapter, read_at) WHERE kind = 'chapter';
CREATE INDEX reading_log_section_idx ON reading_log (work_slug, lang, section, read_at) WHERE kind = 'section';
CREATE INDEX reading_log_time_idx ON reading_log (read_at);
CREATE UNIQUE INDEX reading_log_once ON reading_log
       (kind, ifnull(book, 0), ifnull(chapter, 0), ifnull(work_slug, ''), ifnull(lang, ''), ifnull(section, ''), source, ref, read_at);
COMMIT;
