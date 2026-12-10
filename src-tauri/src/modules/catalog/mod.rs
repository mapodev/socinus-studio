//! Module catalogue (V040 F6, ADR 0007): free Bibles and commentaries from CrossWire's SWORD
//! repository and eBible.org, listed with language, size and licence, downloaded and imported with
//! one click.
//!
//! - **Offline first.** The list comes from a snapshot bundled with the app
//!   ([`SNAPSHOT`], built by `scripts/catalog/snapshot.mjs` from upstream indexes with pinned
//!   SHA-256) or from the user's last refresh (`modules/catalog.json`). Nothing here runs on start
//!   or in the background: [`refresh`] and [`download`] run only when the user clicks.
//! - **The network** is reached only through [`net`]: HTTPS, an exact host allow-list, redirects
//!   checked hop by hop, byte caps, timeouts. Download URLs are built here from fixed templates and
//!   a checked module name; the UI names only a catalogue id.
//! - **Only free modules**: public domain, CC0, CC BY, CC BY-SA, GPL, GFDL
//!   ([`sources::free_license`]); enciphered SWORD modules and modules the importer cannot read
//!   are left out.
//! - **Downloads** land in `modules/download-<token>.part/` (removed afterwards, and on the next
//!   start if the app quit midway), must be a ZIP, and go through the normal import
//!   ([`import::stage_limited`]: archive limits with a total of 16 × the download, zip-slip and
//!   zip-bomb checks, conversion, indexing). The staged modules carry the catalogue source and licence ([`import::relabel`]).

pub mod net;
pub mod sources;

#[cfg(test)]
mod tests;

use std::io::{BufWriter, Read, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::canon::RefEdition;
use super::import::{self, Pending, StageResult};
use super::{clean_label_multiline, ModuleError, ModuleKind, ModuleStore, Result};
use net::{Fetch, ProgressFn};

/// Version of the catalogue file format (snapshot and cache).
pub const FORMAT: u32 = 1;
/// Most entries per source.
pub const MAX_ENTRIES: usize = 5_000;
/// Largest index download (CrossWire ~0.2 MB, eBible ~0.8 MB today).
pub const MAX_INDEX: u64 = 8 * 1024 * 1024;
/// Largest module download.
pub const MAX_DOWNLOAD: u64 = 256 * 1024 * 1024;
/// Largest cache file read back.
const MAX_CACHE: u64 = 32 * 1024 * 1024;
/// Cache of the last refresh, in the module folder.
pub const CACHE_FILE: &str = "catalog.json";

/// The bundled snapshot (see `scripts/catalog/snapshot.mjs`).
pub const SNAPSHOT: &str = include_str!("snapshot.json");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceId {
    CrossWire,
    EBible,
}

impl SourceId {
    pub const ALL: [SourceId; 2] = [SourceId::CrossWire, SourceId::EBible];

    pub fn as_str(self) -> &'static str {
        match self {
            SourceId::CrossWire => "crosswire",
            SourceId::EBible => "ebible",
        }
    }

    /// Short origin label stored with installed modules (`<label> · <key>`).
    pub fn label(self) -> &'static str {
        match self {
            SourceId::CrossWire => "crosswire.org",
            SourceId::EBible => "ebible.org",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            SourceId::CrossWire => "CrossWire Bible Society",
            SourceId::EBible => "eBible.org",
        }
    }

    pub fn index_url(self) -> &'static str {
        match self {
            SourceId::CrossWire => "https://www.crosswire.org/ftpmirror/pub/sword/raw/mods.d.tar.gz",
            SourceId::EBible => "https://ebible.org/Scriptures/translations.csv",
        }
    }

    /// Download address of a module; `key` must be [`sources::plain_key`].
    pub fn download_url(self, key: &str) -> String {
        match self {
            SourceId::CrossWire => format!("https://www.crosswire.org/ftpmirror/pub/sword/packages/rawzip/{key}.zip"),
            SourceId::EBible => format!("https://ebible.org/Scriptures/{key}_usfm.zip"),
        }
    }

    /// Import format the download must contain.
    pub fn format(self) -> &'static str {
        match self {
            SourceId::CrossWire => "sword",
            SourceId::EBible => "usfm",
        }
    }

    fn parse_index(self, bytes: &[u8]) -> Result<Vec<Entry>> {
        match self {
            SourceId::CrossWire => sources::crosswire(bytes),
            SourceId::EBible => sources::ebible(bytes),
        }
    }
}

/// One downloadable module.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// `<source>:<key>`, the only thing the UI sends back.
    pub id: String,
    pub source: SourceId,
    /// Module or translation name (part of the download URL).
    pub key: String,
    pub kind: ModuleKind,
    pub title: String,
    pub short: String,
    /// Language code (two letters where one exists).
    pub lang: String,
    /// English language name from the source, if it gives one.
    #[serde(default)]
    pub lang_name: String,
    /// Normalised licence name (`Public Domain`, `CC BY-SA 4.0`, `GPL` …).
    pub license: String,
    /// Copyright and distribution notes of the source.
    pub copyright: String,
    pub description: String,
    /// Installed size in bytes as the source states it; 0 = unknown.
    pub size: i64,
    pub version: String,
}

/// State of one source in a catalogue.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceState {
    pub id: SourceId,
    /// When its index was fetched (ms since 1970).
    pub fetched: i64,
    /// SHA-256 of the index file it was built from.
    pub sha256: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub format: u32,
    pub sources: Vec<SourceState>,
    pub entries: Vec<Entry>,
}

/// A refresh failure of one source.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceError {
    pub id: SourceId,
    /// `[module:<code>] detail`.
    pub error: String,
}

/// What the UI shows.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogView {
    /// `false` = the bundled snapshot, `true` = the user's last refresh.
    pub refreshed: bool,
    pub sources: Vec<SourceState>,
    pub entries: Vec<Entry>,
    pub errors: Vec<SourceError>,
}

/// The entry, if it may be offered: known source, plain key, free licence, bounded texts.
fn sane(e: &Entry) -> bool {
    e.id == format!("{}:{}", e.source.as_str(), e.key)
        && sources::plain_key(&e.key)
        && sources::free_license(&e.license).is_some_and(|l| l == e.license)
        && matches!(e.kind, ModuleKind::Bible | ModuleKind::Commentary)
        && e.title.chars().count() <= 200
        && e.short.chars().count() <= 16
        && e.lang.chars().count() <= 16
        && e.lang_name.chars().count() <= 80
        && e.version.chars().count() <= 32
        && e.copyright.chars().count() <= 2_000
        && e.description.chars().count() <= 2_000
}

fn parse(text: &str) -> Option<Catalog> {
    let mut c: Catalog = serde_json::from_str(text).ok()?;
    if c.format != FORMAT {
        return None;
    }
    c.entries.retain(sane);
    c.entries.truncate(MAX_ENTRIES * SourceId::ALL.len());
    Some(c)
}

/// The bundled snapshot.
pub fn snapshot() -> Catalog {
    parse(SNAPSHOT).unwrap_or(Catalog { format: FORMAT, sources: vec![], entries: vec![] })
}

/// The current catalogue: the last refresh if there is one, else the snapshot. Never touches the
/// network.
pub fn load(dir: &Path) -> (Catalog, bool) {
    let path = dir.join(CACHE_FILE);
    let cached = std::fs::File::open(&path).ok().and_then(|f| {
        let mut s = String::new();
        f.take(MAX_CACHE).read_to_string(&mut s).ok()?;
        parse(&s)
    });
    match cached {
        Some(c) => (c, true),
        None => (snapshot(), false),
    }
}

pub fn view(dir: &Path) -> CatalogView {
    let (c, refreshed) = load(dir);
    CatalogView { refreshed, sources: c.sources, entries: c.entries, errors: vec![] }
}

/// Builds the catalogue of one source from its index file (also used by the snapshot script).
pub fn from_index(source: SourceId, bytes: &[u8], fetched: i64) -> Result<(SourceState, Vec<Entry>)> {
    let entries = source.parse_index(bytes)?;
    let state = SourceState { id: source, fetched, sha256: hex::encode(Sha256::digest(bytes)), count: entries.len() };
    Ok((state, entries))
}

/// Replaces the entries of `source` in `c`.
pub fn merge(c: &mut Catalog, state: SourceState, entries: Vec<Entry>) {
    c.entries.retain(|e| e.source != state.id);
    c.entries.extend(entries);
    c.entries.sort_by(|a, b| a.id.cmp(&b.id));
    c.sources.retain(|s| s.id != state.id);
    c.sources.push(state);
    c.sources.sort_by_key(|s| s.id.as_str());
}

/// Fetches every source's index (the user clicked "Refresh"). A source that fails keeps its
/// previous entries; its error is reported. Writes the cache when at least one source succeeded.
pub fn refresh(dir: &Path, fetcher: &dyn Fetch, now: i64) -> Result<CatalogView> {
    let (mut c, mut refreshed) = load(dir);
    let mut errors = Vec::new();
    for source in SourceId::ALL {
        let mut bytes = Vec::new();
        let got = net::fetch(fetcher, source.index_url(), MAX_INDEX, &mut bytes, &mut |_, _| {}).and_then(|_| from_index(source, &bytes, now));
        match got {
            Ok((state, entries)) => {
                merge(&mut c, state, entries);
                refreshed = true;
            }
            Err(e) => errors.push(SourceError { id: source, error: e.to_string() }),
        }
    }
    if errors.len() < SourceId::ALL.len() {
        std::fs::create_dir_all(dir)?;
        let tmp = dir.join(format!("{CACHE_FILE}.part"));
        std::fs::write(&tmp, serde_json::to_vec(&c).map_err(|e| ModuleError::new("io", e.to_string()))?)?;
        std::fs::rename(&tmp, dir.join(CACHE_FILE))?;
    }
    Ok(CatalogView { refreshed, sources: c.sources, entries: c.entries, errors })
}

/// Most a catalogue download may unpack to: 16 × its size, but at least 64 MiB and at most 1 GiB
/// (the general import allows 4 GiB). Real Bibles unpack to about 1–5 × their ZIP; the floor is for
/// small New Testaments, whose SWORD verse indexes are sparse and pack very tightly.
pub fn unpack_limit(download: u64) -> u64 {
    download.saturating_mul(16).clamp(64 * 1024 * 1024, 1024 * 1024 * 1024)
}

fn is_zip(path: &Path) -> Result<bool> {
    let mut magic = [0u8; 4];
    let n = std::fs::File::open(path)?.read(&mut magic)?;
    Ok(n == 4 && magic == *b"PK\x03\x04")
}

/// Licence text stored with an installed catalogue module: the catalogue's licence and source
/// first, then the source's copyright notes and the module's own licence text.
pub fn license_text(e: &Entry, own: &str) -> String {
    let mut parts = vec![format!("{} · {}: {}", e.license, e.source.name(), e.key)];
    if !e.copyright.is_empty() {
        parts.push(e.copyright.clone());
    }
    let own = own.trim();
    if !own.is_empty() && !e.copyright.contains(own) {
        parts.push(own.to_string());
    }
    clean_label_multiline(&parts.join("\n"), 4_000)
}

/// Downloads the module `id` of the current catalogue (the user clicked "Download") and stages it
/// through the normal import. Returns the preview; the UI installs it with `modules_commit`.
pub fn download(
    store: &ModuleStore,
    pending: &Pending,
    fetcher: &dyn Fetch,
    id: &str,
    refs: &[RefEdition],
    progress: ProgressFn<'_>,
    stage_progress: import::ProgressFn,
) -> Result<StageResult> {
    let (c, _) = load(&store.dir);
    let entry = c.entries.into_iter().find(|e| e.id == id).ok_or_else(|| ModuleError::new("not-found", "not in the catalogue"))?;
    let url = entry.source.download_url(&entry.key);
    let tmp = store.dir.join(format!("download-{}.part", import::new_token()));
    std::fs::create_dir_all(&tmp)?;
    let result = (|| -> Result<StageResult> {
        let file = tmp.join(format!("{}.zip", entry.key));
        let mut w = BufWriter::new(std::fs::File::create(&file)?);
        let size = net::fetch(fetcher, &url, MAX_DOWNLOAD, &mut w, progress)?;
        w.flush()?;
        drop(w);
        if !is_zip(&file)? {
            return Err(ModuleError::new("unexpected", "the download is not a ZIP archive"));
        }
        let staged = import::stage_limited(store, pending, &file, refs, stage_progress, unpack_limit(size))?;
        let origin = format!("{} · {}", entry.source.label(), entry.key);
        let format = entry.source.format();
        // Only the module itself: eBible archives also carry a copyright page, keys and styles.
        let kept = import::relabel(pending, &staged.token, |s| {
            if s.format != format {
                return false;
            }
            s.source_name = origin.clone();
            s.title = entry.title.clone();
            if s.short.trim().is_empty() {
                s.short = entry.short.clone();
            }
            if s.lang.trim().is_empty() {
                s.lang = entry.lang.clone();
            }
            s.license = license_text(&entry, &s.license);
            true
        });
        if kept.items.is_empty() {
            return Err(ModuleError::new("unexpected", format!("the download holds no {format} module")));
        }
        Ok(kept)
    })();
    let _ = std::fs::remove_dir_all(&tmp);
    result
}
