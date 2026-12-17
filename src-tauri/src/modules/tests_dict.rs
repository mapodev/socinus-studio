//! Dictionary imports as real modules ship them (#14). Fixtures are generated here and modelled
//! on the schemas of public modules (mybible.zone, mysword-bible.info, Zefania on SourceForge);
//! no third-party file or text is part of the repository.

use std::io::Write;

use super::*;

/// MyBible dictionary like `pl-ru.dictionary.SQLite3`: `info` + `dictionary(topic, definition)`.
fn mybible_plain_dictionary(path: &Path) {
    let c = sqlite(path, "CREATE TABLE info (name TEXT, value TEXT); CREATE TABLE IF NOT EXISTS \"dictionary\" (\"topic\" TEXT, \"definition\" TEXT); CREATE UNIQUE INDEX dictionary_topic ON dictionary(topic ASC);");
    // `language` as one published file has it: the code twice, on two lines.
    for (k, v) in [("description", "Słownik testowy"), ("language", "pl\npl"), ("is_strong", "false"), ("type", "translator"), ("standard_form_matching_type", "normalized form 2")] {
        c.execute("INSERT INTO info VALUES (?1, ?2)", params![k, v]).unwrap();
    }
    for (t, d) in [("życie", "ŻYCIE 'life'<p/>ŻYCIE 'existence'"), ("łaska", "ŁASKA 'grace'"), ("bóg", "BÓG 'god'"), ("źródło", "ŹRÓDŁO 'source'")] {
        c.execute("INSERT INTO dictionary VALUES (?1, ?2)", params![t, d]).unwrap();
    }
}

/// MyBible word-forms dictionary like `pl.dictionary.SQLite3` (`info.is_word_forms`): only
/// `words(standard_form, variation)`, the forms joined with `|` in one row per word.
fn mybible_word_forms(path: &Path) {
    let c = sqlite(path, "CREATE TABLE info (name TEXT, value TEXT); CREATE TABLE words(standard_form TEXT NOT NULL, variation TEXT NOT NULL);");
    for (k, v) in [("description", "Słownik form testowy"), ("language", "pl"), ("is_strong", "false"), ("standard_form_matching_type", "normalized form 2"), ("is_word_forms", "true")] {
        c.execute("INSERT INTO info VALUES (?1, ?2)", params![k, v]).unwrap();
    }
    for (s, v) in [("bóg", "boga|bogach|bogami|bogiem|bogom|bogowi|bogu|bogów|bóg"), ("chrystus", "chrystusa|chrystusem|chrystusie|chrystusowi"), ("łaska", "łasce|łaski|łaską|łaskę")] {
        c.execute("INSERT INTO words VALUES (?1, ?2)", params![s, v]).unwrap();
    }
    // The spec form: one row per variation.
    for v in ["żywot", "żywota", "żywotem"] {
        c.execute("INSERT INTO words VALUES ('żywot', ?1)", [v]).unwrap();
    }
}

/// A zip as mybible.zone serves it: the only member is named by its extension (`.SQLite3`).
fn mybible_zone_zip(zip: &Path, db: &Path) {
    zip_of(zip, &[(".SQLite3", &std::fs::read(db).unwrap())]);
}

/// `env` under another name, for tests that shadow `env` with a first environment.
fn env_named(name: &str) -> Env {
    env(name)
}

fn hit_topics(env: &Env, q: &str) -> Vec<String> {
    query::dict_search(&env.store, q, None, 10).into_iter().map(|h| h.topic).collect()
}

#[test]
fn mybible_dictionary_zip_with_a_nameless_member_imports() {
    let env = env("dict-zip");
    let db = env.dir.join("plain.db");
    mybible_plain_dictionary(&db);
    let zip = env.dir.join("pl-ru.dictionary.zip");
    mybible_zone_zip(&zip, &db);
    let r = env.stage(&zip).expect("a mybible.zone zip is a module");
    assert_eq!(r.items.len(), 1);
    let it = &r.items[0];
    assert_eq!((it.kind, it.error.as_deref()), (ModuleKind::Dictionary, None));
    assert_eq!(it.title, "Słownik testowy");
    // The archive names the module, not the bare member name.
    assert_eq!(it.short, "pl-ru");
    assert_eq!(it.stats.entries, 4);
    let m = import::commit(&env.store, &env.pending, &r.token, 0, None, None).unwrap();
    assert_eq!((m.lang.as_str(), m.short.as_str()), ("pl", "pl-ru"));
    // Polish headwords: with and without diacritics, prefix and full text.
    assert_eq!(hit_topics(&env, "życie"), vec!["życie"]);
    assert_eq!(hit_topics(&env, "zycie"), vec!["życie"]);
    assert_eq!(hit_topics(&env, "ŁASKA"), vec!["łaska"]);
    assert_eq!(hit_topics(&env, "zrod"), vec!["źródło"]);
    assert_eq!(hit_topics(&env, "existence"), vec!["życie"]);
    let e = query::dict_lookup(&env.store, "Życie");
    assert!(e[0].body.contains("existence"), "{}", e[0].body);
}

#[test]
fn the_same_dictionary_as_file_and_zip_installs_once() {
    let env = env("dict-dup");
    let db = env.dir.join("pl-ru.dictionary.SQLite3");
    mybible_plain_dictionary(&db);
    let zip = env.dir.join("pl-ru.dictionary.zip");
    mybible_zone_zip(&zip, &db);
    env.one(&db);
    let r = env.stage(&zip).unwrap();
    assert!(r.items[0].duplicate_of.is_some(), "{:?}", r.items[0].error);
}

#[test]
fn mybible_word_forms_dictionary_imports_as_file_and_zip() {
    let env = env("dict-forms");
    let db = env.dir.join("pl.dictionary.SQLite3");
    mybible_word_forms(&db);
    let m = env.one(&db);
    assert_eq!(m.kind, ModuleKind::Dictionary);
    assert_eq!(m.title, "Słownik form testowy");
    assert_eq!(m.short, "pl");
    assert_eq!(m.stats.entries, 4);
    assert!(!m.stats.strong_keyed);
    // Any form finds its base word; the base word lists its forms.
    assert_eq!(hit_topics(&env, "bogu"), vec!["bóg"]);
    assert_eq!(hit_topics(&env, "łaską"), vec!["łaska"]);
    assert_eq!(hit_topics(&env, "zywotem"), vec!["żywot"]);
    let e = query::dict_lookup(&env.store, "chrystus");
    assert!(e[0].body.contains("chrystusowi"), "{}", e[0].body);

    let zipped = env_named("dict-forms-zip");
    let db = zipped.dir.join("words.db");
    mybible_word_forms(&db);
    let zip = zipped.dir.join("pl.dictionary.zip");
    mybible_zone_zip(&zip, &db);
    let m = zipped.one(&zip);
    assert_eq!((m.kind, m.short.as_str(), m.stats.entries), (ModuleKind::Dictionary, "pl", 4));
}

#[test]
fn mybible_strong_lexicon_with_real_world_columns() {
    let env = env("dict-strong");
    let d = env.dir.join("Strong-pl.dictionary.SQLite3");
    // As in a Polish Strong lexicon: no `transliteration`, but `transliterationPL`; extra tables.
    let c = sqlite(
        &d,
        "CREATE TABLE IF NOT EXISTS \"info\" (\"name\" TEXT, \"value\" TEXT);
         CREATE TABLE morphology_topics (indication TEXT NOT NULL, topic TEXT NOT NULL, PRIMARY KEY (indication));
         CREATE TABLE morphology_indications (indication TEXT NOT NULL, applicable_to TEXT, meaning TEXT NOT NULL, PRIMARY KEY (indication, applicable_to));
         CREATE TABLE IF NOT EXISTS \"dictionary\" (\"topic\" TEXT, \"lexeme\" TEXT, \"transliterationPL\" TEXT, \"pronunciationPL\" TEXT, \"short_definition\" TEXT, \"definition\" TEXT);
         CREATE UNIQUE INDEX dictionary_topic ON dictionary(topic ASC);",
    );
    for (k, v) in [("description", "Konkordancja testowa"), ("language", "pl"), ("is_strong", "true"), ("type", "strong lexicon")] {
        c.execute("INSERT INTO info VALUES (?1, ?2)", params![k, v]).unwrap();
    }
    c.execute(
        "INSERT INTO dictionary VALUES ('G25', 'ἀγαπάω', 'AGAPÁO', 'AGAPÁO', 'kochać', ?1)",
        ["Origin: <b><el>ΑΓΑΠΑΩ</el></b><br /> <p class='def'><b>Definicja</b>:</p>kochać, zob. <a href='S:G26'>G26</a> i <a href='B:500 3:16'>J 3:16</a>"],
    )
    .unwrap();
    c.execute("INSERT INTO dictionary VALUES ('G26', 'ἀγάπη', 'AGÁPE', 'AGÁPE', 'miłość', 'miłość')", []).unwrap();
    c.execute("INSERT INTO dictionary VALUES ('H430', 'אֱלֹהִים', 'ELOIM', 'ELOIM', 'Boże', '<he>אלהים</he> Boże')", []).unwrap();
    drop(c);
    let m = env.one(&d);
    assert!(m.stats.strong_keyed);
    let e = query::dict_by_strong(&env.store, "NT", 25);
    assert_eq!(e.len(), 1);
    assert_eq!(e[0].lemma.as_deref(), Some("ἀγαπάω"));
    assert_eq!(e[0].translit.as_deref(), Some("AGAPÁO"));
    assert!(e[0].body.contains("\"g\":\"G26\""), "{}", e[0].body);
    assert!(e[0].body.contains("\"r\":[43003016,43003016]"), "{}", e[0].body);
    assert_eq!(query::dict_by_strong(&env.store, "OT", 430).len(), 1);
    assert_eq!(hit_topics(&env, "miłość"), vec!["G26"]);
}

#[test]
fn mybible_dictionary_with_numeric_column_affinity_keeps_numbers() {
    let env = env("dict-numeric");
    let d = env.dir.join("Strong.dictionary.SQLite3");
    // Declared NUMERIC (as in an English Strong lexicon): digit-only values come back as integers.
    let c = sqlite(&d, "CREATE TABLE info (name TEXT, value TEXT); CREATE TABLE IF NOT EXISTS \"dictionary\" (\"topic\" NUMERIC, \"definition\" NUMERIC, \"lexeme\" NUMERIC, \"transliteration\" NUMERIC, \"pronunciation\" NUMERIC, \"short_definition\" NUMERIC);");
    c.execute("INSERT INTO info VALUES ('is_strong', 'true')", []).unwrap();
    c.execute("INSERT INTO dictionary VALUES ('H1', 'father', 'אָב', 'ʼâb', 'awb', 'father')", []).unwrap();
    c.execute("INSERT INTO dictionary VALUES ('G5516', '666', 'χξϛ', 'chi xi stigma', '', '666')", []).unwrap();
    drop(c);
    env.one(&d);
    let e = query::dict_by_strong(&env.store, "NT", 5516);
    assert_eq!(e.len(), 1, "an entry whose text is a number is not dropped");
    assert!(e[0].body.contains("666"));
}

/// MySword dictionary (`*.dct.mybible`): `details` + `dictionary(word, data)` with HTML.
fn mysword_dictionary(path: &Path) {
    let c = sqlite(
        path,
        "CREATE TABLE dictionary(relativeorder INTEGER, word TEXT primary key collate nocase, data TEXT);
         CREATE TABLE details(title TEXT, abbreviation TEXT, description TEXT, comments TEXT, author TEXT, strong INTEGER, version TEXT, versiondate DATETIME, publishdate TEXT, language NVARCHAR(3));",
    );
    c.execute("INSERT INTO details VALUES ('Bible Names Test', 'BNT', 'Names of the Bible', '<p>Public domain</p>', 'R. H.', 0, '1', NULL, '1869', 'eng')", []).unwrap();
    c.execute("INSERT INTO dictionary VALUES (1, 'Aaron', ' a teacher; lofty; see <a href=''#b2.4.14''>Ex 4:14</a> and <a href=''#sH175''>H175</a>')", []).unwrap();
    c.execute("INSERT INTO dictionary VALUES (2, 'Abaddon', ' the destroyer')", []).unwrap();
}

#[test]
fn mysword_dictionary_plain_and_gzipped() {
    let env = env("dict-mysword");
    let d = env.dir.join("names.dct.mybible");
    mysword_dictionary(&d);
    let m = env.one(&d);
    assert_eq!((m.kind, m.format.as_str(), m.title.as_str(), m.short.as_str(), m.lang.as_str()), (ModuleKind::Dictionary, "esword", "Bible Names Test", "BNT", "en"));
    assert_eq!(m.stats.entries, 2);
    let e = query::dict_lookup(&env.store, "aaron");
    assert!(e[0].body.contains("\"r\":[2004014,2004014]"), "{}", e[0].body);
    assert!(e[0].body.contains("\"g\":\"H175\""), "{}", e[0].body);

    // mysword-bible.info ships most dictionaries as single-file gzip.
    let env = env_named("dict-mysword-gz");
    let gz = env.dir.join("names.dct.mybible.gz");
    let raw = env.dir.join("raw.db");
    mysword_dictionary(&raw);
    let mut enc = flate2::write::GzEncoder::new(std::fs::File::create(&gz).unwrap(), flate2::Compression::default());
    enc.write_all(&std::fs::read(&raw).unwrap()).unwrap();
    enc.finish().unwrap();
    let m = env.one(&gz);
    assert_eq!((m.kind, m.short.as_str(), m.stats.entries), (ModuleKind::Dictionary, "BNT", 2));
    assert_eq!(hit_topics(&env, "destroyer"), vec!["Abaddon"]);
}

#[test]
fn gzip_bomb_is_rejected() {
    let env = env("dict-gz-bomb");
    let gz = env.dir.join("bomb.dct.mybible.gz");
    let mut enc = flate2::write::GzEncoder::new(std::fs::File::create(&gz).unwrap(), flate2::Compression::best());
    enc.write_all(&vec![0u8; 8 * 1024 * 1024]).unwrap();
    enc.finish().unwrap();
    let e = env.stage(&gz).unwrap_err();
    assert_eq!(e.code(), "unsafe-archive", "{e}");
}

#[test]
fn theword_dictionary_with_compressed_rtf() {
    let env = env("dict-theword");
    let d = env.dir.join("test.dct.twm");
    let c = sqlite(
        &d,
        "CREATE TABLE config (name TEXT, value TEXT);
         CREATE TABLE topics (id INTEGER PRIMARY KEY, pid INTEGER DEFAULT 0, subject TEXT, rel_order INTEGER, content_type TEXT);
         CREATE TABLE content (topic_id INTEGER PRIMARY KEY, data TEXT, data2 BLOB);",
    );
    for (k, v) in [("title", "theWord Lexikon"), ("abbrev", "TWL"), ("lang", "de"), ("type", "1")] {
        c.execute("INSERT INTO config VALUES (?1, ?2)", params![k, v]).unwrap();
    }
    c.execute("INSERT INTO topics VALUES (1, 0, 'Gnade', 1, 'rtf')", []).unwrap();
    c.execute("INSERT INTO topics VALUES (2, 0, 'Glaube', 2, 'rtf')", []).unwrap();
    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    z.write_all(br"{\rtf1 Unverdiente \b Gunst\b0  Gottes\par Zweiter Absatz}").unwrap();
    c.execute("INSERT INTO content VALUES (1, NULL, ?1)", [z.finish().unwrap()]).unwrap();
    c.execute(r"INSERT INTO content VALUES (2, '{\rtf1 Vertrauen}', NULL)", []).unwrap();
    drop(c);
    let m = env.one(&d);
    assert_eq!((m.kind, m.format.as_str(), m.title.as_str()), (ModuleKind::Dictionary, "theword", "theWord Lexikon"));
    assert_eq!(m.stats.entries, 2);
    let e = query::dict_lookup(&env.store, "gnade");
    assert!(e[0].body.contains("Gunst"), "{}", e[0].body);
    assert_eq!(hit_topics(&env, "Vertrauen"), vec!["Glaube"]);
}

#[test]
fn zefania_dictionary_like_published_files() {
    let env = env("dict-zefania");
    // As in the Zefania dictionaries on SourceForge: empty child elements, several descriptions,
    // `reflink` with a placeholder target around the reference, `see` cross references.
    let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<!--Visit the online documentation for Zefania XML Markup-->
<dictionary type="x-dictionary" refbible="any" revision="0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <INFORMATION><subject>Test Dictionary</subject><title>Test Dictionary</title><identifier>TESTDIC</identifier><language>ENG</language></INFORMATION>
  <item id="Aaron">
    <strong_id />
    <title />
    <transliteration />
    <pronunciation><em /></pronunciation>
    <description>the eldest son of Amram (<reflink target="XXX">Ex. 6:20</reflink>).</description>
    <description>He died on mount Hor.</description>
  </item>
  <item id="Abijam"><description><see target="x-self">See ABIJAH, 5.</see></description></item>
</dictionary>"#;
    let m = env.one(&env.file("SF_TEST.xml", xml.as_bytes()));
    assert_eq!((m.kind, m.title.as_str(), m.short.as_str(), m.lang.as_str()), (ModuleKind::Dictionary, "Test Dictionary", "TESTDIC", "en"));
    let e = query::dict_lookup(&env.store, "aaron");
    assert_eq!(e[0].topic, "Aaron");
    assert!(e[0].body.contains("Ex. 6:20") && e[0].body.contains("mount Hor"), "{}", e[0].body);
    assert_eq!(hit_topics(&env, "abijah"), vec!["Abijam"]);
}

#[test]
fn a_large_dictionary_does_not_hide_the_headwords_of_others() {
    let env = env("dict-fair");
    // Installed first: word forms with more "życie …" headwords than one result page holds.
    let forms = env.dir.join("forms.dictionary.SQLite3");
    let c = sqlite(&forms, "CREATE TABLE info (name TEXT, value TEXT); CREATE TABLE words(standard_form TEXT NOT NULL, variation TEXT NOT NULL);");
    for i in 0..30 {
        c.execute("INSERT INTO words VALUES (?1, 'życia')", [format!("życie {i:02}")]).unwrap();
    }
    drop(c);
    env.one(&forms);
    let plain = env.dir.join("pl-ru.dictionary.SQLite3");
    mybible_plain_dictionary(&plain);
    let pl_ru = env.one(&plain);
    let hits = query::dict_search(&env.store, "życie", None, 10);
    assert_eq!(hits.len(), 10);
    assert!(hits.iter().any(|h| h.module.id == pl_ru.id && h.topic == "życie"), "{:?}", hits.iter().map(|h| &h.topic).collect::<Vec<_>>());
}

/// Headword search ranges over the `dict_topic` index (LIKE could not use the BINARY index and
/// scanned the whole table), ranks shortest first, and finds the same words with and without
/// capitals or diacritics.
#[test]
fn headword_search_uses_the_topic_index_and_ranks_shortest_first() {
    let env = env("dict-range");
    let db = env.dir.join("plain.db");
    mybible_plain_dictionary(&db);
    let c = Connection::open(&db).unwrap();
    for t in ["łaskawość", "łaskawy", "łask"] {
        c.execute("INSERT INTO dictionary VALUES (?1, 'x')", [t]).unwrap();
    }
    drop(c);
    let m = env.one(&db);
    assert_eq!(hit_topics(&env, "łask")[..4], ["łask", "łaska", "łaskawy", "łaskawość"]);
    assert_eq!(hit_topics(&env, "ŁASK")[..4], hit_topics(&env, "lask")[..4]);
    assert!(hit_topics(&env, "x%_").iter().all(|t| !t.is_empty()));
    let plan: Vec<String> = env
        .store
        .with(m.id, |c| {
            let mut s = c.prepare(
                "EXPLAIN QUERY PLAN SELECT id FROM dict_entry WHERE topic_fold >= ?1 AND topic_fold < ?1 || char(1114111) ORDER BY length(topic_fold), topic_fold, id LIMIT ?2",
            )?;
            let rows = s.query_map(params!["lask", 10], |r| r.get::<_, String>(3))?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        })
        .unwrap();
    assert!(plan.iter().any(|p| p.contains("dict_topic")), "{plan:?}");
    assert!(!plan.iter().any(|p| p.starts_with("SCAN dict_entry")), "{plan:?}");
    let ids = env.store.with(m.id, |c| Ok(query::headword_ids(c, "lask", 2)?)).unwrap();
    assert_eq!(ids.len(), 2, "at most the limit");
}
