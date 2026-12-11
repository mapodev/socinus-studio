//! Catalogue tests: no real network. A mock [`Fetch`] serves bodies and redirects per URL and
//! records every request, so allow-list, redirects, size caps, archive safety and the import of a
//! download are checked offline. The one real download is `real_download_one_small_module`
//! (`#[ignore]`, run by hand).

use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;

use parking_lot::Mutex;
use reqwest::Url;

use super::net::{self, Fetch, Hop, ProgressFn};
use super::sources::{self, free_license, norm_lang, plain_key};
use super::*;
use crate::modules::import::{self, Pending};
use crate::modules::tests::{sword_nt, zip_of};
use crate::modules::{ModuleKind, ModuleStore, Result};

enum Reply {
    Body(Vec<u8>),
    Redirect(&'static str),
    Status(u16),
}

#[derive(Default)]
struct Mock {
    replies: HashMap<String, Reply>,
    seen: Mutex<Vec<String>>,
}

impl Mock {
    fn with(mut self, url: &str, r: Reply) -> Mock {
        self.replies.insert(url.to_string(), r);
        self
    }
    fn seen(&self) -> Vec<String> {
        self.seen.lock().clone()
    }
}

impl Fetch for Mock {
    fn get(&self, url: &Url, limit: u64, out: &mut dyn Write, progress: ProgressFn<'_>) -> Result<Hop> {
        self.seen.lock().push(url.to_string());
        match self.replies.get(url.as_str()) {
            Some(Reply::Body(b)) => {
                let mut written = 0;
                for chunk in b.chunks(4096) {
                    net::write_capped(out, &mut written, chunk, limit)?;
                    progress(written, Some(b.len() as u64));
                }
                Ok(Hop::Done(written))
            }
            Some(Reply::Redirect(to)) => Ok(Hop::Redirect(to.to_string())),
            Some(Reply::Status(code)) => Err(ModuleError::new("network", format!("server answered {code}"))),
            None => Err(ModuleError::new("not-found", "server answered 404")),
        }
    }
}

fn tmp(name: &str) -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let d = std::env::temp_dir().join(format!("sozzini-cat-{}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst), name));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn fetch_vec(m: &Mock, url: &str, limit: u64) -> Result<Vec<u8>> {
    let mut v = Vec::new();
    net::fetch(m, url, limit, &mut v, &mut |_, _| {})?;
    Ok(v)
}

fn code(r: Result<impl std::fmt::Debug>) -> &'static str {
    r.expect_err("must fail").code()
}

// ---------------------------------------------------------------------------------------------
// Network rules

#[test]
fn only_https_to_the_exact_allowed_hosts() {
    assert!(net::allowed("https://www.crosswire.org/ftpmirror/pub/sword/raw/mods.d.tar.gz").is_ok());
    assert!(net::allowed("https://ebible.org/Scriptures/translations.csv").is_ok());
    assert!(net::allowed("https://EBIBLE.org/x").is_ok(), "host names are case-insensitive");
    for bad in [
        "http://ebible.org/Scriptures/translations.csv",
        "https://ebible.org.evil.example/x",
        "https://evil.ebible.org/x",
        "https://crosswire.org/x",
        "https://ebible.org:8443/x",
        "https://user:pw@ebible.org/x",
        "https://93.184.216.34/x",
        "file:///etc/passwd",
        "ftp://ebible.org/x",
        "not a url",
    ] {
        assert_eq!(code(net::allowed(bad)), "blocked", "{bad}");
    }
}

#[test]
fn redirects_are_followed_only_within_the_allow_list() {
    let m = Mock::default()
        .with("https://ebible.org/a", Reply::Redirect("/b"))
        .with("https://ebible.org/b", Reply::Redirect("https://www.crosswire.org/c"))
        .with("https://www.crosswire.org/c", Reply::Body(b"ok".to_vec()));
    assert_eq!(fetch_vec(&m, "https://ebible.org/a", 100).unwrap(), b"ok");
    assert_eq!(m.seen().len(), 3);

    let m = Mock::default().with("https://ebible.org/a", Reply::Redirect("https://cdn.example.com/a"));
    assert_eq!(code(fetch_vec(&m, "https://ebible.org/a", 100)), "blocked");
    assert_eq!(m.seen(), ["https://ebible.org/a"], "the foreign host is never contacted");

    let m = Mock::default().with("https://ebible.org/a", Reply::Redirect("http://ebible.org/a"));
    assert_eq!(code(fetch_vec(&m, "https://ebible.org/a", 100)), "blocked", "no downgrade to http");

    let m = Mock::default().with("https://ebible.org/a", Reply::Redirect("/a"));
    assert_eq!(code(fetch_vec(&m, "https://ebible.org/a", 100)), "network", "redirect loop ends");
    assert_eq!(m.seen().len(), net::MAX_REDIRECTS + 1);
}

#[test]
fn downloads_stop_at_the_size_cap() {
    let m = Mock::default().with("https://ebible.org/big", Reply::Body(vec![7u8; 10_000]));
    assert_eq!(code(fetch_vec(&m, "https://ebible.org/big", 9_999)), "too-large");
    assert_eq!(fetch_vec(&m, "https://ebible.org/big", 10_000).unwrap().len(), 10_000);
    let mut sink = Vec::new();
    let mut written = 0;
    assert!(net::write_capped(&mut sink, &mut written, &[0; 10], 5).is_err());
    assert!(sink.is_empty(), "nothing beyond the cap is written");
}

#[test]
fn user_agent_names_only_the_product() {
    assert!(net::USER_AGENT.starts_with("SocinusStudio/"));
    assert!(!net::USER_AGENT.contains(' '));
}

// ---------------------------------------------------------------------------------------------
// Licences and index parsing

#[test]
fn only_free_licences_are_offered() {
    for (text, want) in [
        ("Public Domain", "Public Domain"),
        ("Public Domain ", "Public Domain"),
        ("public domain.", "Public Domain"),
        ("PUBLIC DOMAIN;", "Public Domain"),
        ("GPL", "GPL"),
        ("GFDL", "GFDL"),
        ("Creative Commons: BY-SA 4.0", "CC BY-SA 4.0"),
        ("Creative Commons: by-sa", "CC BY-SA"),
        ("Creative Commons: BY 4.0", "CC BY 4.0"),
        ("Creative Commons: CC0", "CC0"),
        ("CC BY-SA 4.0", "CC BY-SA 4.0"),
        ("CC0", "CC0"),
    ] {
        assert_eq!(free_license(text).as_deref(), Some(want), "{text}");
    }
    for text in [
        "Copyrighted; Permission to distribute granted to CrossWire",
        "Copyrighted; Free non-commercial distribution",
        "Copyrighted; Freely distributable",
        "Creative Commons: BY-NC-ND 4.0",
        "Creative Commons: BY-NC-SA 4.0",
        "Creative Commons: by-nd 3.0",
        "Creative Commons: BY-SA 4.0 with exceptions",
        "CC BY-NC 4.0",
        "See README file",
        "Public Domain in the USA only",
        "public domain; text from a copyrighted edition",
        "Public Domain (except the notes)",
        "Copyrighted",
        "",
    ] {
        assert_eq!(free_license(text), None, "{text}");
    }
}

#[test]
fn keys_and_languages_are_normalised() {
    assert!(plain_key("KJV") && plain_key("eng-kjv2006") && plain_key("deu_1912"));
    for bad in ["", "../x", "a/b", "a.b", "a b", "ä", &"x".repeat(65)] {
        assert!(!plain_key(bad), "{bad}");
    }
    assert_eq!(norm_lang("deu"), "de");
    assert_eq!(norm_lang("POL"), "pl");
    assert_eq!(norm_lang("en"), "en");
    assert_eq!(norm_lang("grc"), "grc");
    assert_eq!(norm_lang("en<script>"), "en");
}

fn conf(name: &str, extra: &str) -> String {
    format!("[{name}]\nDataPath=./modules/texts/ztext/{0}/\nModDrv=zText\nCompressType=ZIP\nLang=en\nDescription={name} Bible\nInstallSize=1234\n{extra}\n", name.to_ascii_lowercase())
}

fn tar_gz(files: &[(&str, String)]) -> Vec<u8> {
    let mut b = tar::Builder::new(Vec::new());
    for (name, text) in files {
        let mut h = tar::Header::new_gnu();
        h.set_size(text.len() as u64);
        h.set_mode(0o644);
        h.set_cksum();
        b.append_data(&mut h, name, text.as_bytes()).unwrap();
    }
    let raw = b.into_inner().unwrap();
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    gz.write_all(&raw).unwrap();
    gz.finish().unwrap()
}

fn crosswire_index() -> Vec<u8> {
    tar_gz(&[
        ("mods.d/kjv.conf", conf("KJV", "DistributionLicense=GPL\nCopyright=Crown\nAbout=Line one\\par Line two")),
        ("mods.d/free.conf", conf("FreeCom", "DistributionLicense=Public Domain").replace("zText", "zCom")),
        ("mods.d/nc.conf", conf("NonCommercial", "DistributionLicense=Creative Commons: BY-NC-SA 4.0")),
        ("mods.d/perm.conf", conf("Permission", "DistributionLicense=Copyrighted; Permission to distribute granted to CrossWire")),
        ("mods.d/locked.conf", conf("Locked", "DistributionLicense=Public Domain\nCipherKey=")),
        ("mods.d/v11n.conf", conf("Nrsv", "DistributionLicense=Public Domain\nVersification=NRSV")),
        ("mods.d/lzss.conf", conf("Lzss", "DistributionLicense=Public Domain").replace("CompressType=ZIP", "CompressType=LZSS")),
        ("mods.d/lex.conf", conf("Lexicon", "DistributionLicense=Public Domain").replace("zText", "zLD")),
        ("mods.d/evil.conf", conf("../../evil", "DistributionLicense=Public Domain")),
        ("mods.d/twolic.conf", conf("TwoLic", "DistributionLicense=Public Domain\nDistributionLicense=Copyrighted")),
        ("README", "not a conf".into()),
    ])
}

#[test]
fn crosswire_index_offers_free_importable_modules_only() {
    let entries = sources::crosswire(&crosswire_index()).unwrap();
    let ids: Vec<&str> = entries.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(ids, ["crosswire:FreeCom", "crosswire:KJV"]);
    let kjv = &entries[1];
    assert_eq!(kjv.kind, ModuleKind::Bible);
    assert_eq!(kjv.license, "GPL");
    assert_eq!(kjv.copyright, "Crown");
    assert_eq!(kjv.description, "Line one Line two");
    assert_eq!(kjv.size, 1234);
    assert_eq!(kjv.title, "KJV Bible");
    assert_eq!(entries[0].kind, ModuleKind::Commentary);
}

#[test]
fn crosswire_index_bomb_and_garbage_are_refused() {
    assert!(sources::crosswire(b"not gzip at all").is_err());
    // 64 MiB of zeros compress to ~64 KB: reading stops at the cap and fails cleanly.
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
    let zeros = vec![0u8; 1 << 20];
    for _ in 0..64 {
        gz.write_all(&zeros).unwrap();
    }
    let bomb = gz.finish().unwrap();
    assert!(bomb.len() < 200_000);
    let r = sources::crosswire(&bomb);
    assert!(r.map(|e| e.is_empty()).unwrap_or(true), "no entries from a bomb");
}

const EBIBLE_CSV: &str = "\u{FEFF}\"languageCode\",\"translationId\",\"languageNameInEnglish\",\"title\",\"description\",\"Redistributable\",\"Copyright\",\"UpdateDate\",\"downloadable\",\"shortTitle\"\n\
\"deu\",\"deu1912\",\"German, Standard\",\"Lutherbibel 1912\",\"The Holy Bible in German, \"\"Luther\"\" 1912\",\"True\",\"public domain\",\"2025-12-29\",\"True\",\"Luther 1912\"\n\
\"eng\",\"engwebp\",\"English\",\"World English Bible\",\"multi\nline\",\"True\",\"Public Domain\",\"2026-12-07\",\"True\",\"WEB\"\n\
\"aai\",\"aai\",\"Miniafia\",\"NT\",\"x\",\"True\",\"Copyright © 2009 Wycliffe\",\"2026-03-09\",\"True\",\"\"\n\
\"xyz\",\"locked\",\"X\",\"T\",\"x\",\"False\",\"public domain\",\"2026-03-09\",\"True\",\"\"\n\
\"xyz\",\"nodl\",\"X\",\"T\",\"x\",\"True\",\"public domain\",\"2026-03-09\",\"False\",\"\"\n\
\"xyz\",\"pdusa\",\"X\",\"T\",\"x\",\"True\",\"public domain in the USA\",\"2026-03-09\",\"True\",\"\"\n\
\"xyz\",\"../bad\",\"X\",\"T\",\"x\",\"True\",\"public domain\",\"2026-03-09\",\"True\",\"\"\n";

#[test]
fn ebible_index_offers_public_domain_downloads_only() {
    let entries = sources::ebible(EBIBLE_CSV.as_bytes()).unwrap();
    let ids: Vec<&str> = entries.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(ids, ["ebible:deu1912", "ebible:engwebp"]);
    let luther = &entries[0];
    assert_eq!(luther.lang, "de");
    assert_eq!(luther.lang_name, "German, Standard");
    assert_eq!(luther.license, "Public Domain");
    assert_eq!(luther.description, "Luther 1912 — The Holy Bible in German, \"Luther\" 1912");
    assert_eq!(entries[1].description, "WEB — multi\nline");
    assert!(sources::ebible(b"a,b\n1,2\n").is_err(), "unknown columns");
}

// ---------------------------------------------------------------------------------------------
// Snapshot, cache, refresh

#[test]
fn bundled_snapshot_is_sane_and_matches_the_pins() {
    let raw: Catalog = serde_json::from_str(SNAPSHOT).unwrap();
    let snap = snapshot();
    assert_eq!(raw.entries.len(), snap.entries.len(), "every bundled entry passes the checks");
    assert!(snap.entries.len() >= 100, "{} entries", snap.entries.len());
    for s in SourceId::ALL {
        assert!(snap.entries.iter().any(|e| e.source == s), "{s:?} has entries");
    }
    let pins: serde_json::Value = serde_json::from_str(include_str!("../../../../scripts/catalog/pins.json")).unwrap();
    for s in &snap.sources {
        assert_eq!(pins["sources"][s.id.as_str()]["sha256"], s.sha256.as_str(), "{:?}", s.id);
        assert_eq!(pins["sources"][s.id.as_str()]["url"], s.id.index_url());
        assert_eq!(pins["fetched"], s.fetched);
        assert_eq!(s.count, snap.entries.iter().filter(|e| e.source == s.id).count());
    }
    assert_eq!(snap.sources.len(), 2);
    assert!(SNAPSHOT.len() < 600_000, "small: {} bytes", SNAPSHOT.len());
}

fn mock_sources() -> Mock {
    Mock::default()
        .with(SourceId::CrossWire.index_url(), Reply::Body(crosswire_index()))
        .with(SourceId::EBible.index_url(), Reply::Body(EBIBLE_CSV.as_bytes().to_vec()))
}

#[test]
fn listing_never_touches_the_network_and_refresh_replaces_the_snapshot() {
    let dir = tmp("refresh");
    let v = view(&dir);
    assert!(!v.refreshed, "first the bundled snapshot");
    assert_eq!(v.entries.len(), snapshot().entries.len());

    let m = mock_sources();
    let v = refresh(&dir, &m, 42).unwrap();
    assert!(v.refreshed && v.errors.is_empty());
    assert_eq!(m.seen(), [SourceId::CrossWire.index_url(), SourceId::EBible.index_url()]);
    assert_eq!(v.entries.len(), 4);
    assert!(v.sources.iter().all(|s| s.fetched == 42));
    let again = view(&dir);
    assert!(again.refreshed);
    assert_eq!(again.entries, v.entries, "cached");
}

#[test]
fn a_failing_source_keeps_its_previous_entries() {
    let dir = tmp("partial");
    refresh(&dir, &mock_sources(), 1).unwrap();
    let m = Mock::default().with(SourceId::CrossWire.index_url(), Reply::Status(503));
    let v = refresh(&dir, &m, 2).unwrap();
    assert_eq!(v.errors.len(), 2, "eBible 404, CrossWire 503");
    assert_eq!(v.entries.len(), 4, "old entries stay");
    let m = Mock::default().with(SourceId::EBible.index_url(), Reply::Body(EBIBLE_CSV.as_bytes().to_vec()));
    let v = refresh(&dir, &m, 3).unwrap();
    assert_eq!(v.errors.len(), 1);
    assert_eq!(v.sources.iter().find(|s| s.id == SourceId::EBible).unwrap().fetched, 3);
    assert_eq!(v.sources.iter().find(|s| s.id == SourceId::CrossWire).unwrap().fetched, 1);
}

#[test]
fn a_tampered_cache_cannot_offer_other_addresses_or_licences() {
    let dir = tmp("tamper");
    refresh(&dir, &mock_sources(), 1).unwrap();
    let path = dir.join(CACHE_FILE);
    let text = std::fs::read_to_string(&path).unwrap();
    let text = text.replacen("\"key\":\"KJV\"", "\"key\":\"../../x\"", 1).replacen("\"license\":\"Public Domain\"", "\"license\":\"Copyrighted\"", 1);
    std::fs::write(&path, text).unwrap();
    let v = view(&dir);
    assert_eq!(v.entries.len(), 2, "both tampered entries are dropped");
    std::fs::write(&path, "garbage").unwrap();
    assert!(!view(&dir).refreshed, "unreadable cache → snapshot");
}

#[test]
fn oversized_fields_in_the_cache_are_dropped() {
    let dir = tmp("fields");
    refresh(&dir, &mock_sources(), 1).unwrap();
    let path = dir.join(CACHE_FILE);
    let mut c: Catalog = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let long = "x".repeat(100);
    c.entries[0].lang = long.clone();
    c.entries[1].short = long.clone();
    c.entries[2].version = long.clone();
    c.entries[3].lang_name = long.repeat(2);
    std::fs::write(&path, serde_json::to_vec(&c).unwrap()).unwrap();
    assert!(view(&dir).entries.is_empty(), "every entry with an oversized field is dropped");
}

// ---------------------------------------------------------------------------------------------
// Downloads

struct Env {
    store: ModuleStore,
    pending: Pending,
    dir: PathBuf,
}

fn env(name: &str) -> Env {
    let dir = tmp(name);
    let store = ModuleStore::open(&dir.join("modules")).unwrap();
    refresh(&store.dir, &mock_sources(), 1).unwrap();
    Env { store, pending: Pending::default(), dir }
}

impl Env {
    fn download(&self, m: &Mock, id: &str) -> Result<import::StageResult> {
        download(&self.store, &self.pending, m, id, &[], &mut |_, _| {}, Arc::new(|_| {}))
    }

    fn zip(&self, name: &str, files: &[(&str, &[u8])]) -> Vec<u8> {
        let p = self.dir.join(name);
        zip_of(&p, files);
        std::fs::read(p).unwrap()
    }

    /// Nothing left in the module folder but the index and the catalogue cache.
    fn clean(&self) {
        let mut left: Vec<String> = std::fs::read_dir(&self.store.dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        left.retain(|n| !n.starts_with("index.db") && n != CACHE_FILE && !n.ends_with(".db"));
        assert!(left.is_empty(), "leftovers: {left:?}");
    }
}

const USFM_JHN: &[u8] = b"\\id JHN\n\\h John\n\\c 3\n\\p\n\\v 16 For God so loved the world.\n";

#[test]
fn ebible_download_is_imported_with_source_and_licence() {
    let env = env("dl-ebible");
    let body = env.zip("u.zip", &[("44-JHNdeu1912.usfm", USFM_JHN), ("copr.htm", b"<html><body><p>Public Domain</p></body></html>"), ("keys.asc", b"-----BEGIN PGP-----")]);
    let m = Mock::default().with("https://ebible.org/Scriptures/deu1912_usfm.zip", Reply::Body(body));
    let r = env.download(&m, "ebible:deu1912").unwrap();
    assert_eq!(m.seen(), ["https://ebible.org/Scriptures/deu1912_usfm.zip"]);
    assert_eq!(r.items.len(), 1, "copyright page and keys are not installed");
    let it = &r.items[0];
    assert!(it.error.is_none(), "{:?}", it.error);
    assert_eq!((it.format.as_str(), it.kind), ("usfm", ModuleKind::Bible));
    assert_eq!(it.source_name, "ebible.org · deu1912");
    assert_eq!(it.title, "Lutherbibel 1912");
    assert!(it.license.starts_with("Public Domain · eBible.org: deu1912\npublic domain"), "{}", it.license);
    let info = import::commit(&env.store, &env.pending, &r.token, it.index, None, None).unwrap();
    assert_eq!(info.source_name, "ebible.org · deu1912");
    assert!(info.license.starts_with("Public Domain"));
    assert_eq!(info.stats.verses, 1);
    env.clean();
    // The same module again: reported as installed.
    let r = env.download(&m, "ebible:deu1912").unwrap();
    assert_eq!(r.items[0].duplicate_of, Some(info.id));
    import::discard(&env.pending, &r.token);
}

#[test]
fn crosswire_download_is_a_sword_module() {
    let env = env("dl-sword");
    let conf = conf("KJV", "DistributionLicense=GPL").replace("Lang=en", "Lang=en\nSourceType=OSIS\nEncoding=UTF-8");
    let mut files: Vec<(String, Vec<u8>)> = vec![("mods.d/kjv.conf".into(), conf.into_bytes())];
    for (n, d) in sword_nt(true) {
        files.push((format!("modules/texts/ztext/kjv/{n}"), d));
    }
    let refs: Vec<(&str, &[u8])> = files.iter().map(|(n, d)| (n.as_str(), d.as_slice())).collect();
    let body = env.zip("kjv.zip", &refs);
    let m = Mock::default().with("https://www.crosswire.org/ftpmirror/pub/sword/packages/rawzip/KJV.zip", Reply::Body(body));
    let r = env.download(&m, "crosswire:KJV").unwrap();
    let it = &r.items[0];
    assert!(it.error.is_none(), "{:?}", it.error);
    assert_eq!(it.format, "sword");
    assert_eq!(it.source_name, "crosswire.org · KJV");
    assert!(it.license.starts_with("GPL · CrossWire Bible Society: KJV\nCrown"), "{}", it.license);
    assert_eq!(it.stats.verses, 2);
    import::discard(&env.pending, &r.token);
    env.clean();
}

#[test]
fn unknown_ids_never_reach_the_network() {
    let env = env("dl-unknown");
    let m = Mock::default();
    for id in ["ebible:nothere", "crosswire:../../x", "https://evil.example/x.zip", "crosswire:NonCommercial", "crosswire:Locked"] {
        assert_eq!(code(env.download(&m, id)), "not-found", "{id}");
    }
    assert!(m.seen().is_empty());
}

#[test]
fn hostile_downloads_are_refused_and_leave_nothing_behind() {
    let env = env("dl-hostile");
    let url = "https://ebible.org/Scriptures/deu1912_usfm.zip";
    // Not a ZIP.
    let m = Mock::default().with(url, Reply::Body(b"<html>error page</html>".to_vec()));
    assert_eq!(code(env.download(&m, "ebible:deu1912")), "unexpected");
    env.clean();
    // Zip slip.
    let body = env.zip("slip.zip", &[("../../evil.usfm", USFM_JHN)]);
    let m = Mock::default().with(url, Reply::Body(body));
    assert_eq!(code(env.download(&m, "ebible:deu1912")), "unsafe-archive");
    assert!(!env.store.dir.parent().unwrap().join("evil.usfm").exists());
    env.clean();
    // Zip bomb: 20 MB of zeros in one member.
    let zeros = vec![0u8; 20 * 1024 * 1024];
    let body = env.zip("bomb.zip", &[("44JHN.usfm", &zeros)]);
    assert!(body.len() < 100_000);
    let m = Mock::default().with(url, Reply::Body(body));
    assert_eq!(code(env.download(&m, "ebible:deu1912")), "unsafe-archive");
    env.clean();
    // A ZIP without the expected module (only a text file).
    let body = env.zip("other.zip", &[("book.md", b"# A book\n\nText.")]);
    let m = Mock::default().with(url, Reply::Body(body));
    assert_eq!(code(env.download(&m, "ebible:deu1912")), "unexpected");
    env.clean();
    // Larger than the cap.
    let m = Mock::default().with(url, Reply::Body(vec![b'P'; 64]));
    let tmp_dir = env.store.dir.join("x");
    std::fs::create_dir_all(&tmp_dir).unwrap();
    let mut sink = std::fs::File::create(tmp_dir.join("f")).unwrap();
    assert_eq!(code(net::fetch(&m, url, 10, &mut sink, &mut |_, _| {})), "too-large");
    std::fs::remove_dir_all(tmp_dir).unwrap();
    // Redirected off the allow-list.
    let m = Mock::default().with(url, Reply::Redirect("https://mirror.example.org/deu1912_usfm.zip"));
    assert_eq!(code(env.download(&m, "ebible:deu1912")), "blocked");
    env.clean();
}

#[test]
fn a_download_may_unpack_to_sixteen_times_its_size_at_most() {
    assert_eq!(unpack_limit(1_000), 64 * 1024 * 1024, "floor for small modules");
    assert_eq!(unpack_limit(10 * 1024 * 1024), 160 * 1024 * 1024);
    assert_eq!(unpack_limit(200 * 1024 * 1024), 1024 * 1024 * 1024, "never above 1 GiB");
    let env = env("dl-limit");
    // 80 members of 1 MB zeros: each below the per-member ratio check (the general import would
    // unpack them), together above the 64 MiB a ~100 KB download may unpack to.
    let zeros = vec![0u8; 1024 * 1024];
    let names: Vec<String> = (0..80).map(|i| format!("{i:02}-JHN.usfm")).collect();
    let files: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), zeros.as_slice())).collect();
    let body = env.zip("wide.zip", &files);
    assert!(unpack_limit(body.len() as u64) < 80 * 1024 * 1024);
    let m = Mock::default().with("https://ebible.org/Scriptures/deu1912_usfm.zip", Reply::Body(body));
    assert_eq!(code(env.download(&m, "ebible:deu1912")), "too-large");
    env.clean();
}

/// The one real download: fetches the CrossWire index and one small public-domain module from the
/// real source and stages it. Not part of the normal run (network); run by hand:
/// `cargo test --lib modules::catalog::tests::real_download_one_small_module -- --ignored --nocapture`.
#[test]
#[ignore = "real network: run once by hand"]
fn real_download_one_small_module() {
    let dir = tmp("real");
    let store = ModuleStore::open(&dir.join("modules")).unwrap();
    let http = net::Http::new().unwrap();
    let v = refresh(&store.dir, &http, crate::modules::now_ms()).unwrap();
    println!("refresh: {} entries, errors {:?}", v.entries.len(), v.errors);
    let id = std::env::var("CATALOG_ID").unwrap_or_else(|_| "ebible:deu1912".into());
    let pending = Pending::default();
    let mut last = 0;
    let r = download(&store, &pending, &http, &id, &[], &mut |n, _| last = n, Arc::new(|_| {})).unwrap();
    println!("downloaded {last} bytes");
    for it in &r.items {
        println!("{} | {} | {} | {:?} verses {} | {:?}", it.title, it.format, it.source_name, it.kind, it.stats.verses, it.error);
        println!("licence: {}", it.license.lines().next().unwrap_or_default());
    }
    let info = import::commit(&store, &pending, &r.token, r.items[0].index, None, None).unwrap();
    println!("installed {} ({}), {} verses, {} books", info.title, info.code, info.stats.verses, info.stats.books);
    assert!(info.stats.verses > 1000);
    let _ = std::fs::remove_dir_all(dir);
}
