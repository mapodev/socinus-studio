//! From grouped files to the books of an import: recognising the catalogue's editions, the keys of
//! a book (the app's `fingerprint.ts`: `catalog:<edition>`, `catalog:<edition>@<s>`, `sha256:…`),
//! titles and authors (the app's `import/stage.ts`), and the plan against the library (the app's
//! `planLibraryAction`: duplicate, replace or add).
//!
//! Studio keys a book canonically: every delivery of a catalogue edition (complete M4B, part M4Bs,
//! an MP3 set, another cut) is one book `catalog:<edition>`; the key of the delivery actually held
//! (the app's key of exactly these files) is kept beside it as `delivery_key` and is what the sync
//! (AB4) and the app compare. Positions move between deliveries through the canonical timeline
//! (`canon`). Books outside the catalogue keep the app's `sha256:` key.
//!
//! Recognition order: the tags (`album` + `album_artist`/`artist`, as the app), then the
//! fingerprint of a shipped delivery, then (files without matching tags) the chapter durations of
//! the edition's complete M4B, matched conservatively.

use std::path::PathBuf;

use serde::Serialize;
use sha2::{Digest, Sha256};

use super::canon;
use super::catalog::{Catalog, Edition, EditionRef};
use super::group::{same_total, BookGroup, DeliveryKind, Problem, Variant};
use super::probe::Probed;
use super::{base_name, clean_text, limits, normalize_tag, tag_match_key, ChapterSource, Codec, Container};

// ------------------------------------------------------------------------------------------- keys

/// `Math.round(ms / 1000)` for non-negative milliseconds.
pub fn total_seconds(total_ms: u64) -> u64 {
    (total_ms + 500) / 1000
}

/// Whether a delivery is the catalogue's cut: within ±2 s plus the rounding of the catalogue
/// duration (the app's `matchesCatalogDuration`).
pub fn matches_catalog_duration(edition: &Edition, total_ms: u64) -> bool {
    total_ms.abs_diff(edition.duration_sec * 1000) <= 2_000 + edition.duration_source.rounding_ms()
}

/// The app's `bookKey` of a delivery of a catalogue edition.
pub fn catalog_delivery_key(edition_id: &str, edition: &Edition, total_ms: u64) -> String {
    if matches_catalog_duration(edition, total_ms) {
        format!("catalog:{edition_id}")
    } else {
        format!("catalog:{edition_id}@{}", total_seconds(total_ms))
    }
}

/// The app's `sha256:` key of a book outside the catalogue: `album` (else `title`), the album artist
/// (else the artist) and the whole seconds.
pub fn own_book_key(album: Option<&str>, title: Option<&str>, artist: Option<&str>, total_ms: u64) -> String {
    let album_or_title = match album {
        Some(a) if !a.trim().is_empty() => a,
        _ => title.unwrap_or(""),
    };
    let text = format!("{}|{}|{}", normalize_tag(album_or_title), normalize_tag(artist.unwrap_or("")), total_seconds(total_ms));
    format!("sha256:{}", hex::encode(Sha256::digest(text.as_bytes())))
}

// ------------------------------------------------------------------------------------ recognition

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RecognizedBy {
    Tags,
    Fingerprint,
    Chapters,
}

/// Chapter durations of a delivery on its own timeline.
pub fn chapter_durations(files: &[Probed], indices: &[usize]) -> Vec<u64> {
    indices.iter().flat_map(|&i| files[i].chapters.iter().map(|c| c.end_ms.saturating_sub(c.start_ms))).collect()
}

/// Whether a delivery's chapters are the edition's catalogue cut: the totals agree within
/// max(5 s, 0.5 %) and at least 90 % of the edition's chapters (at least three) find a partner.
fn chapters_match(edition: &Edition, durations: &[u64], total_ms: u64) -> bool {
    let reference = &edition.chapter_ms;
    if reference.len() < 3 || durations.len() < 3 {
        return false;
    }
    let reference_total: u64 = reference.iter().sum();
    if total_ms.abs_diff(reference_total) > 5_000u64.max(reference_total / 200) {
        return false;
    }
    let aligned = canon::align(durations, reference);
    aligned.pairs.len() * 10 >= reference.len() * 9
}

/// The edition a group belongs to, and how it was recognised.
pub fn recognize<'c>(catalog: &'c Catalog, files: &[Probed], group: &BookGroup) -> Option<(EditionRef<'c>, RecognizedBy)> {
    let variants = || std::iter::once(&group.primary).chain(group.interchangeable.iter());
    let first = &files[group.primary.files[0]];
    if let Some(e) = catalog.match_tags(&first.tags) {
        return Some((e, RecognizedBy::Tags));
    }
    for v in variants() {
        if let Some(e) = v.files.iter().find_map(|&i| catalog.match_fingerprint(&files[i].fingerprint)) {
            return Some((e, RecognizedBy::Fingerprint));
        }
    }
    for v in variants() {
        let durations = chapter_durations(files, &v.files);
        if let Some(e) = catalog.editions().find(|e| chapters_match(e.edition, &durations, v.total_ms)) {
            return Some((e, RecognizedBy::Chapters));
        }
    }
    None
}

// ------------------------------------------------------------------------------------ staged books

/// Where a file came from, for titles of untagged books (never shown as a path).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Origin {
    /// The folder (or archive) name the file lies in, for display.
    pub folder: Option<String>,
    /// Unpacked from an archive into the staging folder (cannot be kept in place).
    pub from_archive: bool,
}

/// One way to import a staged book.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedDelivery {
    pub kind: DeliveryKind,
    #[serde(skip)]
    pub files: Vec<usize>,
    /// File names for display, in playback order.
    pub names: Vec<String>,
    pub total_ms: u64,
    pub size_bytes: u64,
    pub chapters: usize,
    pub chapter_source: ChapterSource,
    pub containers: Vec<Container>,
    pub codecs: Vec<Codec>,
    /// The app's key of exactly these files.
    pub delivery_key: String,
    /// Within the catalogue duration of the edition (the shop's cut).
    pub matches_catalog: bool,
}

/// What the import does with a book unless the user decides otherwise.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Plan {
    Add,
    /// The library has the book (same key, or same tags and total): its files are replaced, the
    /// position and the bookmarks move to the new files.
    Replace { id: String, title: String },
    /// The library has exactly these files.
    Duplicate { id: String, title: String },
}

/// Where the cover of a staged book comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CoverSource {
    /// The bundled catalogue cover (`public/audiobooks/covers/<file>`).
    Catalog(String),
    /// Embedded in this file.
    File(usize),
    /// An image next to the files (`cover.jpg`, `folder.jpg`, `front.png`, …).
    Image(PathBuf),
}

/// A book of an import, as the preview shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedBook {
    pub index: usize,
    pub title: String,
    pub author: Option<String>,
    pub lang: Option<String>,
    /// Catalogue edition `<work>:<lang>`.
    pub catalog_id: Option<String>,
    pub work_slug: Option<String>,
    pub recognized_by: Option<RecognizedBy>,
    pub book_key: String,
    #[serde(skip)]
    pub match_key: Option<String>,
    /// The deliveries found; the first is preferred.
    pub deliveries: Vec<StagedDelivery>,
    pub problems: Vec<Problem>,
    pub plan: Plan,
    /// `"catalog"`, `"file"` or none.
    pub cover: Option<&'static str>,
    /// File name of the bundled cover (catalogue books).
    pub catalog_cover: Option<String>,
    #[serde(skip)]
    pub cover_source: Option<CoverSource>,
    /// HE-AAC is played without its high band (AB0): the preview says so.
    pub he_aac: bool,
    /// The files may stay where they are (not from an archive, not in the App Sandbox).
    pub can_keep_in_place: bool,
}

/// A book of the library as the plan compares it (`user::audiobooks::library_index`).
pub use crate::user::audiobooks::LibraryBook;

fn delivery(files: &[Probed], v: &Variant, edition: Option<(&str, &Edition)>, tags_key: &dyn Fn(u64) -> String) -> StagedDelivery {
    let mut containers = Vec::new();
    let mut codecs = Vec::new();
    let mut source = ChapterSource::None;
    for &i in &v.files {
        let f = &files[i];
        if !containers.contains(&f.container) {
            containers.push(f.container);
        }
        if !codecs.contains(&f.codec) {
            codecs.push(f.codec);
        }
        if source == ChapterSource::None {
            source = f.chapter_source;
        }
    }
    let (delivery_key, matches_catalog) = match edition {
        Some((id, e)) => (catalog_delivery_key(id, e, v.total_ms), matches_catalog_duration(e, v.total_ms)),
        None => (tags_key(v.total_ms), false),
    };
    StagedDelivery {
        kind: v.kind,
        files: v.files.clone(),
        names: v.files.iter().map(|&i| files[i].name.clone()).collect(),
        total_ms: v.total_ms,
        size_bytes: v.files.iter().map(|&i| files[i].size).sum(),
        chapters: v.files.iter().map(|&i| files[i].chapters.len()).sum(),
        chapter_source: source,
        containers,
        codecs,
        delivery_key,
        matches_catalog,
    }
}

/// Order of preference among the deliveries of one book: the catalogue's cut, MP4, fewer files,
/// chapter marks.
fn preference(d: &StagedDelivery) -> (bool, bool, usize, bool) {
    (!d.matches_catalog, !d.containers.iter().all(|c| *c == Container::Mp4), d.files.len(), d.chapter_source == ChapterSource::None)
}

/// A folder image next to the first file: `cover`, `folder` or `front` (`.jpg`, `.jpeg`, `.png`).
fn folder_image(first: &Probed) -> Option<PathBuf> {
    let dir = first.path.parent()?;
    let entries = std::fs::read_dir(dir).ok()?;
    let mut found: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .take(limits::FILES)
        .map(|e| e.path())
        .filter(|p| {
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_ascii_lowercase();
            let (stem, ext) = name.rsplit_once('.').unwrap_or((&name, ""));
            ["cover", "folder", "front"].contains(&stem) && ["jpg", "jpeg", "png"].contains(&ext)
        })
        .filter(|p| std::fs::symlink_metadata(p).is_ok_and(|m| m.is_file() && m.len() > 0 && m.len() <= limits::COVER_BYTES))
        .collect();
    found.sort();
    found.into_iter().next()
}

struct Draft {
    edition: Option<String>,
    by: Option<RecognizedBy>,
    groups: Vec<BookGroup>,
    key: String,
}

/// Builds the books of an import from its groups, merged per catalogue edition (and per key), each
/// with its plan against `library`.
pub fn stage_books(catalog: &Catalog, files: &[Probed], origins: &[Origin], groups: Vec<BookGroup>, library: &[LibraryBook], sandboxed: bool) -> Vec<StagedBook> {
    // 1. Recognise and key every group; merge the groups of one edition (or one key).
    let mut drafts: Vec<Draft> = Vec::new();
    for group in groups {
        let recognized = recognize(catalog, files, &group).map(|(e, by)| (e.id(), by));
        let key = match &recognized {
            Some((id, _)) => format!("catalog:{id}"),
            None => {
                let first = &files[group.primary.files[0]];
                let title = title_without_album(files, origins, &group);
                own_book_key(group.album.as_deref(), Some(&title), first.tags.artist_for_key(), group.primary.total_ms)
            }
        };
        match drafts.iter_mut().find(|d| d.key == key) {
            Some(d) => d.groups.push(group),
            None => drafts.push(Draft { edition: recognized.as_ref().map(|(id, _)| id.clone()), by: recognized.map(|(_, by)| by), groups: vec![group], key }),
        }
    }

    // 2. One staged book per draft.
    let mut books = Vec::new();
    for (index, draft) in drafts.into_iter().enumerate() {
        let edition = draft.edition.as_deref().and_then(|id| catalog.edition(id));
        let lead = &draft.groups[0];
        let first = &files[lead.primary.files[0]];
        let artist = first.tags.artist_for_key().map(str::to_string);
        let album = lead.album.clone();
        let fallback = title_without_album(files, origins, lead);
        let own_key = |total: u64| own_book_key(album.as_deref(), Some(&fallback), artist.as_deref(), total);
        let mut deliveries: Vec<StagedDelivery> = draft
            .groups
            .iter()
            .flat_map(|g| std::iter::once(&g.primary).chain(g.interchangeable.iter()))
            .map(|v| delivery(files, v, edition.map(|e| (draft.edition.as_deref().unwrap_or(""), e.edition)), &own_key))
            .collect();
        deliveries.sort_by_key(preference);
        deliveries.dedup_by(|a, b| a.files == b.files);
        let problems: Vec<Problem> = draft
            .groups
            .iter()
            .flat_map(|g| g.problems.iter().cloned())
            // Two cuts of a catalogue edition are deliveries of one book here, not a mismatch.
            .filter(|p| edition.is_none() || !matches!(p, Problem::VersionMismatch { .. }))
            .collect();

        let (title, author, lang, work_slug, catalog_id, catalog_cover) = match edition {
            Some(e) => (e.edition.title.clone(), Some(e.author().to_string()), Some(e.edition.lang.clone()), e.work.work_slug.clone(), Some(e.id()), Some(e.edition.cover.clone())),
            None => {
                let title = album.clone().unwrap_or_else(|| fallback.clone());
                (clean_text(&title, limits::TITLE_CHARS), artist.clone().map(|a| clean_text(&a, limits::METADATA_CHARS)), None, None, None, None)
            }
        };
        let title = if title.is_empty() { base_name(&first.name).to_string() } else { title };
        let book_key = match &catalog_id {
            Some(id) => format!("catalog:{id}"),
            None => deliveries[0].delivery_key.clone(),
        };
        let match_key = album.as_deref().filter(|a| !a.trim().is_empty()).map(|a| tag_match_key(a, artist.as_deref().unwrap_or("")));

        let preferred = &deliveries[0];
        let cover_source = match &catalog_cover {
            Some(file) => Some(CoverSource::Catalog(file.clone())),
            None => preferred.files.iter().copied().find(|&i| files[i].cover.is_some()).map(CoverSource::File).or_else(|| folder_image(&files[preferred.files[0]]).map(CoverSource::Image)),
        };
        let cover = cover_source.as_ref().map(|c| if matches!(c, CoverSource::Catalog(_)) { "catalog" } else { "file" });
        let plan = plan(library, &book_key, match_key.as_deref(), preferred, files);
        books.push(StagedBook {
            index,
            title,
            author,
            lang,
            catalog_id,
            work_slug,
            recognized_by: draft.by,
            book_key,
            match_key,
            he_aac: deliveries.iter().any(|d| d.codecs.contains(&Codec::HeAac)),
            can_keep_in_place: !sandboxed && preferred.files.iter().all(|&i| !origins.get(i).is_some_and(|o| o.from_archive)),
            deliveries,
            problems,
            plan,
            cover,
            catalog_cover,
            cover_source,
        });
    }
    books
}

/// The title a book without `album` is shown and keyed by: the folder (or archive) of an untagged
/// part set, else the first file's title, else its name without extension. (The app keys a file
/// without `album` and title with an empty title; Studio uses the name, so two untagged books of the
/// same length do not get one key.)
fn title_without_album(files: &[Probed], origins: &[Origin], group: &BookGroup) -> String {
    let first = group.primary.files[0];
    if group.key.is_none() && group.primary.files.len() >= 2 {
        let folder = origins.get(first).and_then(|o| o.folder.clone()).or_else(|| files[first].path.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned()));
        if let Some(folder) = folder.filter(|f| !f.trim().is_empty()) {
            return folder;
        }
    }
    files[first].tags.title.clone().unwrap_or_else(|| base_name(&files[first].name).to_string())
}

/// The app's `planLibraryAction`, with Studio's canonical key: the same files → duplicate; the same
/// book key, or the same tags and total (±2 s) → replace; else add.
pub fn plan(library: &[LibraryBook], book_key: &str, match_key: Option<&str>, preferred: &StagedDelivery, files: &[Probed]) -> Plan {
    let fingerprints: Vec<&str> = preferred.files.iter().map(|&i| files[i].fingerprint.as_str()).collect();
    if let Some(b) = library.iter().find(|b| b.fingerprints.iter().map(String::as_str).eq(fingerprints.iter().copied())) {
        return Plan::Duplicate { id: b.id.clone(), title: b.title.clone() };
    }
    if let Some(b) = library.iter().find(|b| b.book_key == book_key) {
        return Plan::Replace { id: b.id.clone(), title: b.title.clone() };
    }
    if let Some(key) = match_key {
        if let Some(b) = library.iter().find(|b| b.match_key.as_deref() == Some(key) && same_total(b.total_ms, preferred.total_ms)) {
            return Plan::Replace { id: b.id.clone(), title: b.title.clone() };
        }
    }
    Plan::Add
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audiobooks::catalog::DurationSource;
    use crate::audiobooks::group::{group_files, tests::file};
    use crate::audiobooks::{Chapter, Tags};

    fn edition(id_sec: u64, source: DurationSource) -> Edition {
        Edition {
            lang: "de".into(),
            payhip_id: "b/abcde".into(),
            title: "W".into(),
            duration_sec: id_sec,
            duration_source: source,
            album: "W".into(),
            album_artist: "A".into(),
            cover: "w-de.jpg".into(),
            chapter_ms: Vec::new(),
            fingerprints: Vec::new(),
        }
    }

    /// The app's vectors (`__tests__/fingerprint.test.ts`, `catalog.test.ts`).
    #[test]
    fn keys_follow_the_app_vectors() {
        let probe = edition(1000, DurationSource::Ffprobe);
        assert_eq!(catalog_delivery_key("w:de", &probe, 1_002_500), "catalog:w:de");
        assert_eq!(catalog_delivery_key("w:de", &probe, 997_500), "catalog:w:de");
        assert_eq!(catalog_delivery_key("w:de", &probe, 1_002_501), "catalog:w:de@1003");
        let page = edition(1000, DurationSource::ProductPage);
        assert_eq!(catalog_delivery_key("w:en", &page, 1_032_000), "catalog:w:en");
        assert_eq!(catalog_delivery_key("w:en", &page, 967_999), "catalog:w:en@968");
        assert_eq!(catalog_delivery_key("w:en", &page, 1_015_000), "catalog:w:en");
        assert_eq!(format!("catalog:w:en@{}", total_seconds(1_015_000)), "catalog:w:en@1015");
        let expected = format!("sha256:{}", hex::encode(Sha256::digest(b"das reich gottes ist in euch|lew tolstoi|49385")));
        assert_eq!(own_book_key(Some("Das Reich Gottes ist in euch"), None, Some("Lew Tolstoi"), 49_385_400), expected);
        // Without album the title stands in; blank album counts as missing.
        assert_eq!(own_book_key(Some("  "), Some("Das Reich Gottes ist in euch"), Some("LEW  TOLSTOI"), 49_385_400), expected);
        // The real Ethik deliveries: complete = catalogue cut, parts = another cut.
        let c = Catalog::get();
        let ethik = c.edition("crell-ethica-christiana:de").unwrap();
        assert_eq!(catalog_delivery_key(&ethik.id(), ethik.edition, 127_343_491), "catalog:crell-ethica-christiana:de");
        assert_eq!(catalog_delivery_key(&ethik.id(), ethik.edition, 127_267_843), "catalog:crell-ethica-christiana:de@127268");
    }

    fn probed(name: &str, album: Option<&str>, artist: Option<&str>, track: Option<(u32, u32)>, ms: u64, container: Container) -> Probed {
        file(name, container, album, None, artist, None, track.map(|(n, o)| (n, Some(o))), ms)
    }

    #[test]
    fn deliveries_of_one_edition_are_one_book_with_the_catalogue_cut_first() {
        let c = Catalog::get();
        // "Über die Kirche": an MP3 set (1.5 s longer) and the complete M4B of the same edition.
        let total = c.edition("ueber-die-kirche:de").unwrap().edition.duration_sec * 1000;
        let mut files = Vec::new();
        for n in 1..=3u32 {
            files.push(probed(&format!("{n:03}.mp3"), Some("Über die Kirche"), Some("Fausto Sozzini"), Some((n, 3)), total / 3 + 500, Container::Mp3));
        }
        files.push(probed("Kirche.m4b", Some("Über die Kirche"), Some("Fausto Sozzini"), None, total, Container::Mp4));
        let books = stage_books(c, &files, &vec![Origin::default(); files.len()], group_files(&files), &[], false);
        assert_eq!(books.len(), 1);
        let b = &books[0];
        assert_eq!(b.book_key, "catalog:ueber-die-kirche:de");
        assert_eq!(b.recognized_by, Some(RecognizedBy::Tags));
        assert_eq!(b.deliveries.len(), 2);
        assert_eq!((b.deliveries[0].kind, b.deliveries[0].files.clone()), (DeliveryKind::Complete, vec![3]), "the M4B first");
        assert_eq!(b.deliveries[0].delivery_key, "catalog:ueber-die-kirche:de");
        assert_eq!(b.deliveries[1].delivery_key, "catalog:ueber-die-kirche:de", "within the catalogue tolerance");
        assert_eq!((b.title.as_str(), b.author.as_deref(), b.lang.as_deref()), ("Über die Kirche", Some("Fausto Sozzini"), Some("de")));
        assert_eq!((b.cover, b.catalog_cover.as_deref()), (Some("catalog"), Some("ueber-die-kirche-de.jpg")));
        assert_eq!(b.plan, Plan::Add);
        assert!(b.problems.is_empty());
    }

    #[test]
    fn two_cuts_of_an_edition_merge_and_the_catalogue_cut_wins() {
        let c = Catalog::get();
        let files: Vec<Probed> = crate::audiobooks::group::tests::ETHIK
            .iter()
            .enumerate()
            .map(|(i, &(title, album, aa, artist, track, ms))| file(&format!("e{i}.m4b"), Container::Mp4, Some(album), aa, Some(artist), Some(title), track, ms))
            .rev()
            .collect();
        assert_eq!(group_files(&files).len(), 2, "two versions when grouped");
        let books = stage_books(c, &files, &vec![Origin::default(); files.len()], group_files(&files), &[], false);
        assert_eq!(books.len(), 1, "one book per edition");
        let keys: Vec<&str> = books[0].deliveries.iter().map(|d| d.delivery_key.as_str()).collect();
        assert_eq!(keys, vec!["catalog:crell-ethica-christiana:de", "catalog:crell-ethica-christiana:de@127268"]);
        assert_eq!(books[0].deliveries[1].files.len(), 5);
        assert!(books[0].problems.is_empty(), "no version mismatch inside one edition");
    }

    #[test]
    fn foreign_books_keep_the_app_key_and_untagged_sets_take_their_folder() {
        let c = Catalog::get();
        let mut files = Vec::new();
        for n in 1..=3 {
            let mut f = probed(&format!("{n:02} Brief.mp3"), None, None, None, 60_000, Container::Mp3);
            f.fingerprint = format!("v1:{n}:brief");
            f.path = PathBuf::from(format!("/x/Diogenes Briefe/{n:02} Brief.mp3"));
            files.push(f);
        }
        let origins = vec![Origin { folder: Some("Diogenes Briefe".into()), from_archive: true }; 3];
        let books = stage_books(c, &files, &origins, group_files(&files), &[], false);
        assert_eq!(books.len(), 1);
        let b = &books[0];
        assert_eq!(b.title, "Diogenes Briefe");
        assert_eq!(b.book_key, own_book_key(None, Some("Diogenes Briefe"), None, 180_000));
        assert!(b.catalog_id.is_none() && b.recognized_by.is_none());
        assert!(!b.can_keep_in_place, "unpacked from an archive");
        assert_eq!(b.cover, None);
    }

    #[test]
    fn fingerprints_and_chapter_durations_recognise_untagged_files() {
        let c = Catalog::get();
        let kirche = c.edition("ueber-die-kirche:de").unwrap();
        // A delivery whose fingerprint the catalogue knows, without tags.
        let mut f = probed("x.m4b", None, None, None, kirche.edition.duration_sec * 1000, Container::Mp4);
        f.fingerprint = kirche.edition.fingerprints[0].clone();
        let books = stage_books(c, std::slice::from_ref(&f), &[Origin::default()], group_files(std::slice::from_ref(&f)), &[], false);
        assert_eq!((books[0].catalog_id.as_deref(), books[0].recognized_by), (Some("ueber-die-kirche:de"), Some(RecognizedBy::Fingerprint)));
        // An untagged re-encode with the edition's chapter cut (each chapter 40 ms longer).
        let mut g = probed("y.mp3", None, None, None, 0, Container::Mp3);
        let mut at = 0;
        g.chapters = kirche
            .edition
            .chapter_ms
            .iter()
            .map(|d| {
                let ch = Chapter { start_ms: at, end_ms: at + d + 40, title: String::new() };
                at += d + 40;
                ch
            })
            .collect();
        g.duration_ms = at;
        g.chapter_source = ChapterSource::Id3;
        let books = stage_books(c, std::slice::from_ref(&g), &[Origin::default()], group_files(std::slice::from_ref(&g)), &[], false);
        assert_eq!((books[0].catalog_id.as_deref(), books[0].recognized_by), (Some("ueber-die-kirche:de"), Some(RecognizedBy::Chapters)));
        // Shifted durations (another book of similar length) are not recognised.
        g.chapters.iter_mut().enumerate().for_each(|(i, ch)| ch.end_ms = ch.start_ms + 30_000 + (i as u64 % 7) * 9_000);
        let books = stage_books(c, std::slice::from_ref(&g), &[Origin::default()], group_files(std::slice::from_ref(&g)), &[], false);
        assert!(books[0].catalog_id.is_none());
    }

    #[test]
    fn plan_against_the_library() {
        let c = Catalog::get();
        let files = vec![probed("a.m4b", Some("Eigenes Buch"), Some("Autor"), None, 100_000, Container::Mp4)];
        let staged = |library: &[LibraryBook]| stage_books(c, &files, &[Origin::default()], group_files(&files), library, false).remove(0);
        let first = staged(&[]);
        assert_eq!(first.plan, Plan::Add);
        let lib = |key: &str, match_key: Option<&str>, total: u64, fps: Vec<String>| LibraryBook { id: "1".repeat(32), title: "Alt".into(), book_key: key.into(), match_key: match_key.map(Into::into), total_ms: total, fingerprints: fps };
        // The same files: duplicate.
        assert!(matches!(staged(&[lib("x", None, 1, vec![files[0].fingerprint.clone()])]).plan, Plan::Duplicate { .. }));
        // The same key: replace.
        assert!(matches!(staged(&[lib(&first.book_key, None, 1, vec![])]).plan, Plan::Replace { .. }));
        // The same tags and total within 2 s: replace; 3 s off: add.
        let mk = tag_match_key("Eigenes Buch", "Autor");
        assert!(matches!(staged(&[lib("y", Some(&mk), 101_900, vec![])]).plan, Plan::Replace { .. }));
        assert_eq!(staged(&[lib("y", Some(&mk), 103_000, vec![])]).plan, Plan::Add);
        // In the App Sandbox the files are always copied.
        assert!(!stage_books(c, &files, &[Origin::default()], group_files(&files), &[], true)[0].can_keep_in_place);
    }

    #[test]
    fn tags_struct_is_used_for_keys() {
        let t = Tags { album: Some("A".into()), artist: Some("B".into()), ..Default::default() };
        assert_eq!(t.artist_for_key(), Some("B"));
    }
}
