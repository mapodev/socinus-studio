-- user.db of the PUBLISHED Socinus Studio 0.2.0 (schema 5), for the upgrade tests (user/tests_release_upgrade.rs).
-- Schema: created by the released macOS build itself on its first start (scripts/release/capture-user-data.sh),
-- then test data inserted with SQL in that version's schema, dumped with `sqlite3 user.db .dump`. Do not edit the
-- schema part by hand: it is what installed copies of 0.2.0 have on disk.
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE schema_version (version INTEGER NOT NULL);
INSERT INTO schema_version VALUES(5);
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
           added_at INTEGER NOT NULL, CHECK ((anchor_type = 'bible' AND canon_from IS NOT NULL AND canon_to IS NOT NULL AND canon_to >= canon_from)
             OR (anchor_type = 'work' AND work_slug IS NOT NULL AND lang IS NOT NULL AND block_id IS NOT NULL
                 AND char_start IS NOT NULL AND char_end IS NOT NULL AND char_end > char_start)));
INSERT INTO collection_item VALUES(1,1,'bible','LUT1912',19023001,19023006,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'Psalm 23',0,1765000014000);
INSERT INTO collection_item VALUES(2,1,'bible','LUT1912',23041010,23041010,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'',1,1765000015000);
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
           created_at INTEGER NOT NULL, CHECK ((anchor_type = 'bible' AND canon_from IS NOT NULL AND canon_to IS NOT NULL AND canon_to >= canon_from)
             OR (anchor_type = 'work' AND work_slug IS NOT NULL AND lang IS NOT NULL AND block_id IS NOT NULL
                 AND char_start IS NOT NULL AND char_end IS NOT NULL AND char_end > char_start)));
INSERT INTO bookmark VALUES(1,'bible','LUT1912',19023001,19023001,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'Der gute Hirte',1765000021000);
CREATE TABLE history (id INTEGER PRIMARY KEY, anchor_type TEXT NOT NULL CHECK (anchor_type IN ('bible', 'work')),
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
CREATE INDEX highlight_bible_idx ON highlight (anchor_type, canon_from, canon_to);
CREATE INDEX highlight_work_idx ON highlight (work_slug, lang, block_id);
CREATE INDEX note_bible_idx ON note (anchor_type, canon_from, canon_to);
CREATE INDEX note_work_idx ON note (work_slug, lang, block_id);
CREATE INDEX tag_link_owner_idx ON tag_link (owner, owner_id);
CREATE INDEX collection_item_idx ON collection_item (collection_id, position);
CREATE INDEX history_visited_idx ON history (visited_at);
CREATE INDEX note_document_folder_idx ON note_document (folder_id);
CREATE INDEX item_uid_owner_idx ON item_uid (owner, owner_id);
COMMIT;
