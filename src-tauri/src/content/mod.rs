//! Verschlüsselte Inhaltspakete (`*.szdb`, SQLCipher 4, Rohschlüssel je Datei).
//!
//! Die Oberfläche bekommt nie SQL und nie einen Schlüssel: Sie ruft benannte Befehle auf
//! (`crate::commands`), die hier über einen kleinen Verbindungsvorrat lesen.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

use crate::keys;

pub mod editions;
pub mod open;
pub mod open_study;
#[cfg(test)]
mod open_tests;

/// Die Dateien eines Inhaltspakets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Db {
    Bible,
    Library,
    LxxGrc,
    LxxEn,
    Semantic,
    Studio,
    /// An imported user module (`crate::modules`), by its index id.
    Module(u32),
    /// Further public-domain editions (optional, `editions::EDITIONS`).
    Bibles,
    /// Full texts of the dispute dossiers (optional, `commands::dossier`, ADR 0002).
    Dossiers,
}

impl Db {
    pub const ALL: [Db; 8] = [Db::Bible, Db::Library, Db::LxxGrc, Db::LxxEn, Db::Semantic, Db::Studio, Db::Bibles, Db::Dossiers];

    pub fn file_name(self) -> &'static str {
        match self {
            Db::Bible => "bible.szdb",
            Db::Library => "library.szdb",
            Db::LxxGrc => "lxx_grc.szdb",
            Db::LxxEn => "lxx_en.szdb",
            Db::Semantic => "semantic.szdb",
            Db::Studio => "studio.szdb",
            Db::Module(_) => "module",
            Db::Bibles => "bibles.szdb",
            Db::Dossiers => "dossiers.szdb",
        }
    }

    /// Pflichtdateien: ohne sie startet das Programm nicht in den Lesemodus.
    pub fn required(self) -> bool {
        matches!(self, Db::Bible | Db::Library | Db::Studio)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ContentError {
    #[error("Programm ohne Schlüsselmaterial gebaut (zuerst `npm run pack`)")]
    NoMaterial,
    #[error("Inhaltsdatei fehlt: {0}")]
    Missing(String),
    #[error("Inhaltsdatei {0} passt nicht zu diesem Programm (falscher Schlüssel oder beschädigt)")]
    WrongKey(String),
    #[error("Inhaltsdatei {file} gehört zu Paket {found}, erwartet {expected}")]
    WrongBuild { file: String, found: String, expected: String },
    #[error("Inhaltsdatei {0} nicht geladen")]
    NotLoaded(&'static str),
    #[error("Datenbankfehler: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("{0}")]
    Other(String),
}

impl Serialize for ContentError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, ContentError>;

/// Kleiner Vorrat lesender Verbindungen einer Datei.
pub struct Pool {
    conns: Vec<Mutex<Connection>>,
}

impl Pool {
    pub fn new(conns: Vec<Connection>) -> Pool {
        assert!(!conns.is_empty(), "pool without connections");
        Pool { conns: conns.into_iter().map(Mutex::new).collect() }
    }

    /// Führt `f` mit einer freien Verbindung aus; sind alle belegt, wartet es auf die erste.
    pub fn with<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        for c in &self.conns {
            if let Some(guard) = c.try_lock() {
                return f(&guard);
            }
        }
        let guard = self.conns[0].lock();
        f(&guard)
    }
}

pub struct ContentStore {
    pub dir: PathBuf,
    pools: HashMap<Db, Pool>,
    /// Distinct for every opened store (caches of derived data key on it).
    pub generation: u64,
    /// The open data package (`open.sqlite`, ADR 0006) is attached to the Bible pool.
    pub open_data: bool,
}

static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

const POOL_SIZE: usize = 3;

/// Öffnet eine verschlüsselte Datei lesend mit ihrem abgeleiteten Schlüssel und prüft die build_id.
pub fn open_encrypted(path: &Path, key: &[u8; 32], expected_build: &str, readonly: bool) -> Result<Connection> {
    let file = path.file_name().and_then(|n| n.to_str()).unwrap_or("?").to_string();
    let flags = if readonly {
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NO_MUTEX
    };
    let conn = Connection::open_with_flags(path, flags)?;
    conn.execute_batch(&format!("PRAGMA key = \"{}\";", keys::sqlcipher_key_literal(key)))?;
    let found: String = conn
        .query_row("SELECT value FROM meta WHERE key = 'studio_build_id'", [], |r| r.get(0))
        .map_err(|_| ContentError::WrongKey(file.clone()))?;
    if found != expected_build {
        return Err(ContentError::WrongBuild { file, found, expected: expected_build.to_string() });
    }
    if readonly {
        conn.execute_batch("PRAGMA query_only = 1; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -32000;")?;
    }
    Ok(conn)
}

impl ContentStore {
    pub fn open(dir: &Path) -> Result<ContentStore> {
        let material = keys::material().ok_or(ContentError::NoMaterial)?;
        let mut pools = HashMap::new();
        let mut open_data = false;
        for db in Db::ALL {
            let path = dir.join(db.file_name());
            if !path.exists() {
                if db.required() {
                    return Err(ContentError::Missing(db.file_name().into()));
                }
                continue;
            }
            let key = keys::derive_file_key(&material, db.file_name()).map_err(|e| ContentError::Other(e.to_string()))?;
            let mut conns = Vec::with_capacity(POOL_SIZE);
            for _ in 0..POOL_SIZE {
                conns.push(open_encrypted(&path, &key, &material.build_id, true)?);
            }
            if db == Db::Bible {
                open_data = attach_open_data(&conns, dir, &material.build_id)?;
            }
            pools.insert(db, Pool::new(conns));
        }
        let generation = GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Ok(ContentStore { dir: dir.to_path_buf(), pools, generation, open_data })
    }

    /// A store over ready connections (tests with fixture databases).
    #[cfg(test)]
    pub fn from_connections(dir: &Path, dbs: Vec<(Db, Vec<Connection>)>, open_data: bool) -> ContentStore {
        let pools = dbs.into_iter().map(|(db, conns)| (db, Pool::new(conns))).collect();
        ContentStore { dir: dir.to_path_buf(), pools, generation: GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed), open_data }
    }

    pub fn has(&self, db: Db) -> bool {
        match db {
            Db::Module(id) => crate::modules::module_exists(id),
            _ => self.pools.contains_key(&db),
        }
    }

    pub fn with<T>(&self, db: Db, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        if let Db::Module(id) = db {
            return crate::modules::with_module(id, f);
        }
        self.pools.get(&db).ok_or(ContentError::NotLoaded(db.file_name()))?.with(f)
    }

    pub fn loaded(&self) -> Vec<Db> {
        Db::ALL.into_iter().filter(|d| self.pools.contains_key(d)).collect()
    }
}

/// Attaches the open data package (`open::FILE`) to every Bible connection. Required once the Bible
/// package no longer holds the source words (packages built since 0.4.0); older packages work
/// without it.
///
/// The plain file is checked first (SHA-256 sealed in `bible.szdb`, schema allow-list, build id);
/// a package that fails counts as missing: an error for such a Bible package, ignored for an old one.
fn attach_open_data(conns: &[Connection], dir: &Path, build_id: &str) -> Result<bool> {
    let path = dir.join(open::FILE);
    let needed = conns.first().map(open::needs_package).transpose()?.unwrap_or(false);
    if !path.exists() {
        return if needed { Err(ContentError::Missing(open::FILE.into())) } else { Ok(false) };
    }
    let checked = conns
        .first()
        .map_or(Ok(()), |c| open::verify_hash(c, &path, open_hash_cache().as_deref()))
        .and_then(|()| conns.iter().try_for_each(|c| open::attach(c, &path, build_id)));
    match checked {
        Ok(()) => Ok(true),
        Err(e) => {
            conns.iter().for_each(open::detach);
            if needed {
                Err(e)
            } else {
                log::warn!("{} ignored: {e}", open::FILE);
                Ok(false)
            }
        }
    }
}

/// Where the verified hash of the open data package is remembered (`SOZZINI_CACHE_DIR`, else the
/// user cache folder; unit tests never write there).
fn open_hash_cache() -> Option<PathBuf> {
    let dir = match std::env::var("SOZZINI_CACHE_DIR") {
        Ok(d) => PathBuf::from(d),
        Err(_) if cfg!(test) => return None,
        Err(_) => dirs::cache_dir()?.join("de.mapodev.socinusstudio"),
    };
    Some(dir.join("open-sha256.json"))
}

/// Sucht das Inhaltsverzeichnis: Umgebungsvariable, Ressourcen des Pakets, Entwicklungsordner.
pub fn locate_content_dir(resource_dir: Option<PathBuf>) -> Option<PathBuf> {
    if let Ok(p) = std::env::var("SOZZINI_CONTENT_DIR") {
        let p = PathBuf::from(p);
        if p.join("bible.szdb").exists() {
            return Some(p);
        }
    }
    if let Some(r) = resource_dir {
        let p = r.join("content");
        if p.join("bible.szdb").exists() {
            return Some(p);
        }
    }
    // Fallback: the bundle's resource folder computed from the canonical executable path.
    if let Some(r) = crate::mcp::installed_resource_dir() {
        let p = r.join("content");
        if p.join("bible.szdb").exists() {
            return Some(p);
        }
    }
    #[cfg(debug_assertions)]
    {
        let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        if p.join("bible.szdb").exists() {
            return Some(p);
        }
    }
    None
}

#[cfg(all(test, has_material))]
mod tests {
    use super::*;

    #[test]
    fn opens_real_package_and_reads_john_3_16() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        if !dir.join("bible.szdb").exists() {
            eprintln!("kein Inhaltspaket, übersprungen");
            return;
        }
        let store = ContentStore::open(&dir).expect("Paket öffnen");
        let text: String = store
            .with(Db::Bible, |c| {
                Ok(c.query_row(
                    "SELECT v.text FROM verse v JOIN version x ON x.id = v.version_id
                      WHERE x.code = 'LUT1912' AND v.local_book = 43 AND v.local_chapter = 3 AND v.local_verse = 16",
                    [],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert!(text.starts_with("Also hat Gott die Welt geliebt"));
        let works: i64 = store.with(Db::Library, |c| Ok(c.query_row("SELECT count(*) FROM work", [], |r| r.get(0))?)).unwrap();
        assert!(works > 200);
        let hits: i64 = store
            .with(Db::Studio, |c| Ok(c.query_row("SELECT count(*) FROM work_fts WHERE work_fts MATCH 'Rechtfertigung'", [], |r| r.get(0))?))
            .unwrap();
        assert!(hits > 10);
    }

    #[test]
    fn wrong_key_is_rejected() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        if !dir.join("bible.szdb").exists() {
            return;
        }
        let err = open_encrypted(&dir.join("bible.szdb"), &[7u8; 32], "x", true).err().expect("muss scheitern");
        assert!(matches!(err, ContentError::WrongKey(_)));
    }
}

#[cfg(all(test, has_material))]
mod command_tests {
    use super::*;

    /// Gleiche Abfrage wie `commands::bible::list_books`, gegen alle Ausgaben des echten Pakets.
    #[test]
    fn books_query_runs_for_every_version() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../content");
        if !dir.join("bible.szdb").exists() {
            return;
        }
        let store = ContentStore::open(&dir).unwrap();
        for code in ["LUT1912", "KJV", "BSB", "ELB1905", "PLBG"] {
            let n: i64 = store
                .with(Db::Bible, |c| {
                    let vid = crate::commands::bible::version_id(c, code)?;
                    Ok(c.query_row(
                        "SELECT count(*) FROM book b WHERE EXISTS (SELECT 1 FROM verse v WHERE v.version_id = ?1 AND v.local_book = b.id)
                           AND (SELECT n.name FROM book_name n WHERE n.book_id = b.id AND n.lang = (SELECT lang FROM version WHERE id = ?1)) IS NOT NULL OR ?1 <> 6",
                        [vid],
                        |r| r.get(0),
                    )?)
                })
                .unwrap();
            assert!(n >= 27, "{code}: {n}");
        }
    }
}
