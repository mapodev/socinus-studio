//! Release tests (docs/RELEASE.md, "Release tests"): shared helpers and the check that the content
//! package the release ships is complete. Tests of the release suite are named `release_…` and live
//! next to the code they exercise (`modules/tests_release.rs`, `user/tests_release_upgrade.rs`,
//! `commands/tests_release_study.rs`); `node scripts/release-tests.mjs source` runs them with
//! `SOZZINI_RELEASE_REQUIRE_CONTENT=1`, which turns every "no content package, skipped" of these
//! tests into a failure: a release is never tested without the content it ships.

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use crate::content::{locate_content_dir, ContentStore, Db};

/// Set by the release runner: content-dependent release tests fail instead of skipping.
pub fn content_required() -> bool {
    std::env::var("SOZZINI_RELEASE_REQUIRE_CONTENT").is_ok_and(|v| v == "1")
}

/// The content package (`SOZZINI_CONTENT_DIR`, else `content/` of the checkout), opened once per
/// test process. `None` (test skipped) only outside the release runner.
pub fn content() -> Option<Arc<ContentStore>> {
    static STORE: OnceLock<Option<Arc<ContentStore>>> = OnceLock::new();
    let store = STORE.get_or_init(|| {
        let dir: PathBuf = locate_content_dir(None)?;
        Some(Arc::new(ContentStore::open(&dir).unwrap_or_else(|e| panic!("content package in {} does not open: {e}", dir.display()))))
    });
    if store.is_none() {
        assert!(!content_required(), "SOZZINI_RELEASE_REQUIRE_CONTENT=1 but no content package (set SOZZINI_CONTENT_DIR)");
        eprintln!("no content package, skipped");
    }
    store.clone()
}

/// The reference editions the import links with (LUT1912, ELB1905, PLBG), or none without content.
pub fn ref_editions() -> Vec<crate::modules::canon::RefEdition> {
    content().map(|s| crate::modules::canon::load_ref_editions(&s)).unwrap_or_default()
}

/// The shipped package: every database the README promises, the open data sealed and attached,
/// the reference editions of the import present, and the build id of this binary's key material.
#[test]
fn release_content_package_is_complete_and_matches_the_key_material() {
    let Some(s) = content() else { return };
    for db in [Db::Bible, Db::Library, Db::LxxGrc, Db::LxxEn, Db::Semantic, Db::Studio, Db::Bibles, Db::Dossiers] {
        assert!(s.has(db), "{} missing from the content package", db.file_name());
    }
    assert!(s.open_data(), "open.sqlite not attached: {:?}", s.open_data_error());
    let codes: Vec<String> = ref_editions().into_iter().map(|r| r.code).collect();
    assert_eq!(codes, ["LUT1912", "ELB1905", "PLBG"], "reference editions of the import");
    let editions: Vec<String> = s
        .with(Db::Bible, |c| Ok(c.prepare("SELECT code FROM version")?.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?))
        .unwrap();
    for code in ["LUT1912", "KJV", "BSB", "ELB1905", "PLBG"] {
        assert!(editions.iter().any(|e| e == code), "edition {code} missing: {editions:?}");
    }
    // The Racovian NT (free since 2026-12-14) still lives in the encrypted library (commands::bible::locate_version).
    let rnt: i64 = s.with(Db::Library, |c| Ok(c.query_row("SELECT count(*) FROM verse v JOIN version e ON e.id = v.version_id WHERE e.code = 'RNT1630'", [], |r| r.get(0))?)).unwrap();
    assert!(rnt > 7000, "RNT1630 has {rnt} verses");
    let works: i64 = s.with(Db::Library, |c| Ok(c.query_row("SELECT count(*) FROM work", [], |r| r.get(0))?)).unwrap();
    assert!(works >= 100, "library has {works} works");
    let manifest: serde_json::Value = serde_json::from_slice(&std::fs::read(locate_content_dir(None).unwrap().join("manifest.json")).expect("manifest.json next to the packages")).unwrap();
    assert_eq!(manifest["buildId"].as_str(), Some(crate::keys::material().expect("key material").build_id.as_str()), "manifest.json and the key material of this build differ");
}
