//! The format matrix of the import (plan 1.0.0 AB1) over the synthetic fixtures of
//! `src-tauri/tests/fixtures/audio/` (`make.sh` generates them: tones with chapter marks, tags and
//! covers): every supported format probes with its duration, chapters, tags and cover; every refusal
//! has its reason; the import stages, commits, plans duplicates and replacements, keeps files in place
//! and deletes through a real user store. `real_files_matrix` (ignored) runs the same over a folder
//! of real audiobooks named by `SOZZINI_AUDIOBOOK_MATRIX`.

use std::fs;
use std::path::{Path, PathBuf};

use super::catalog::Catalog;
use super::group::DeliveryKind;
use super::import::{self, Action, Choice, Progress, StageResult};
use super::probe::{probe_path, CoverRef};
use super::recognize::Plan;
use super::{ChapterSource, Codec, Container, Reject};
use crate::user::audiobooks as db;
use crate::user::{open_memory, UserStore};

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/audio").join(name)
}

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sz-ab-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

struct Case {
    file: &'static str,
    container: Container,
    codec: Codec,
    /// Duration in ms and the tolerance (encoder priming and padding).
    ms: (u64, u64),
    chapters: &'static [(u64, &'static str)],
    source: ChapterSource,
    album: Option<&'static str>,
    cover: Option<bool>,
}

const THREE: &[(u64, &str)] = &[(0, "Ansage"), (3_000, "Kapitel 1: Über die Kirche"), (7_000, "Kapitel 2 – Schluss")];
const VORBIS: &[(u64, &str)] = &[(0, "Anfang"), (2_500, "Mitte"), (5_000, "Ende")];
const ONE: &[(u64, &str)] = &[(0, "")];

#[test]
fn every_format_probes_with_duration_chapters_tags_and_cover() {
    let cases = [
        Case { file: "chapters.m4b", container: Container::Mp4, codec: Codec::Aac, ms: (10_000, 80), chapters: THREE, source: ChapterSource::Track, album: Some("Testbuch Kapitelspur"), cover: Some(false) },
        Case { file: "chpl-only.m4b", container: Container::Mp4, codec: Codec::Aac, ms: (10_000, 80), chapters: THREE, source: ChapterSource::Chpl, album: Some("Testbuch Kapitelspur"), cover: Some(false) },
        Case { file: "teil-2.m4a", container: Container::Mp4, codec: Codec::Aac, ms: (4_000, 80), chapters: ONE, source: ChapterSource::None, album: Some("Testbuch Teile"), cover: None },
        Case { file: "plain.m4a", container: Container::Mp4, codec: Codec::Aac, ms: (5_000, 80), chapters: ONE, source: ChapterSource::None, album: None, cover: None },
        Case { file: "alac.m4a", container: Container::Mp4, codec: Codec::Alac, ms: (3_000, 20), chapters: ONE, source: ChapterSource::None, album: None, cover: None },
        Case { file: "he-aac.m4a", container: Container::Mp4, codec: Codec::HeAac, ms: (5_000, 150), chapters: ONE, source: ChapterSource::None, album: None, cover: None },
        Case { file: "chapters.mp3", container: Container::Mp3, codec: Codec::Mp3, ms: (10_000, 80), chapters: THREE, source: ChapterSource::Id3, album: Some("Testbuch Kapitelspur"), cover: Some(false) },
        Case { file: "vbr.mp3", container: Container::Mp3, codec: Codec::Mp3, ms: (8_000, 80), chapters: ONE, source: ChapterSource::None, album: Some("Testbuch VBR"), cover: None },
        Case { file: "no-xing.mp3", container: Container::Mp3, codec: Codec::Mp3, ms: (12_000, 120), chapters: ONE, source: ChapterSource::None, album: Some("Testbuch ohne Xing"), cover: None },
        Case { file: "chapters.ogg", container: Container::Ogg, codec: Codec::Vorbis, ms: (7_000, 80), chapters: VORBIS, source: ChapterSource::Vorbis, album: Some("Testbuch Vorbis"), cover: None },
        Case { file: "chapters.opus", container: Container::Ogg, codec: Codec::Opus, ms: (7_000, 80), chapters: VORBIS, source: ChapterSource::Vorbis, album: Some("Testbuch Opus"), cover: None },
        Case { file: "chapters.flac", container: Container::Flac, codec: Codec::Flac, ms: (7_000, 20), chapters: VORBIS, source: ChapterSource::Vorbis, album: Some("Testbuch FLAC"), cover: Some(false) },
        Case { file: "pcm.wav", container: Container::Wav, codec: Codec::Pcm, ms: (2_000, 5), chapters: ONE, source: ChapterSource::None, album: None, cover: None },
        Case { file: "opus.webm", container: Container::Matroska, codec: Codec::Opus, ms: (3_000, 80), chapters: ONE, source: ChapterSource::None, album: None, cover: None },
    ];
    let mut failures = Vec::new();
    for c in &cases {
        let p = match probe_path(&fixture(c.file)) {
            Ok(p) => p,
            Err(e) => {
                failures.push(format!("{}: refused as {e:?}", c.file));
                continue;
            }
        };
        let mut wrong = Vec::new();
        if (p.container, p.codec) != (c.container, c.codec) {
            wrong.push(format!("format {:?}/{:?}", p.container, p.codec));
        }
        if p.duration_ms.abs_diff(c.ms.0) > c.ms.1 {
            wrong.push(format!("duration {} ms", p.duration_ms));
        }
        let chapters: Vec<(u64, &str)> = p.chapters.iter().map(|ch| (ch.start_ms, ch.title.as_str())).collect();
        if chapters.len() != c.chapters.len() || chapters.iter().zip(c.chapters).any(|(a, b)| a.0.abs_diff(b.0) > 30 || a.1 != b.1) {
            wrong.push(format!("chapters {chapters:?}"));
        }
        if p.chapters.last().is_some_and(|ch| ch.end_ms != p.duration_ms) {
            wrong.push("last chapter does not end with the file".into());
        }
        if p.chapter_source != c.source {
            wrong.push(format!("chapter source {:?}", p.chapter_source));
        }
        if p.tags.album.as_deref() != c.album {
            wrong.push(format!("album {:?}", p.tags.album));
        }
        let cover = p.cover.map(|r| match r {
            CoverRef::Range { png, .. } => png,
            CoverRef::Visual => false,
        });
        if cover != c.cover {
            wrong.push(format!("cover {:?}", p.cover));
        }
        if c.cover.is_some() && super::probe::read_cover(&p).is_none_or(|b| !b.starts_with(&[0xff, 0xd8, 0xff])) {
            wrong.push("cover unreadable".into());
        }
        if p.fingerprint.split(':').nth(1) != Some(&p.size.to_string()) {
            wrong.push("fingerprint".into());
        }
        if !wrong.is_empty() {
            failures.push(format!("{}: {}", c.file, wrong.join("; ")));
        }
    }
    let tagged = probe_path(&fixture("teil-2.m4a")).unwrap();
    assert_eq!(tagged.tags.track.map(|t| (t.number, t.of)), Some((2, Some(3))));
    assert_eq!(probe_path(&fixture("chapters.mp3")).unwrap().tags.artist.as_deref(), Some("Testautor"));
    assert!(failures.is_empty(), "{failures:#?}");
}

#[test]
fn refusals_have_their_reasons() {
    for (file, reason) in [
        ("drm-drms.m4b", Reject::Drm),
        ("aax-brand.m4b", Reject::Drm),
        ("audible.aa", Reject::Drm),
        ("truncated.m4b", Reject::Truncated),
        ("fake.mp3", Reject::NotAudio),
    ] {
        assert_eq!(probe_path(&fixture(file)).err(), Some(reason), "{file}");
    }
}

/// Matroska with chapters: symphonia refuses chapters without an `EditionUID` (ffmpeg writes none,
/// AB0); the file is refused as unreadable (ADR 0011 point 2) rather than imported without them.
#[test]
fn matroska_with_chapters_is_refused_as_unreadable() {
    assert_eq!(probe_path(&fixture("chapters.mka")).err(), Some(Reject::Damaged));
}

// ------------------------------------------------------------------------------- import pipeline

struct Env {
    root: PathBuf,
    store: UserStore,
}

impl Env {
    fn new(name: &str) -> Env {
        Env { root: temp(name), store: UserStore::from_connection(open_memory().unwrap()) }
    }

    fn stage(&self, paths: &[PathBuf]) -> StageResult {
        let library = self.store.with(|c| db::library_index(c)).unwrap();
        import::stage(&self.root, paths, &library, false, &|_: Progress| {}).unwrap()
    }

    fn commit(&self, staged: &StageResult, choices: &[Choice]) -> import::CommitResult {
        import::commit(&self.root, &self.store, &staged.token, choices, &|_: Progress| {}).unwrap()
    }

    fn book(&self, title: &str) -> db::BookRow {
        self.store.with(|c| db::list(c)).unwrap().into_iter().find(|b| b.title == title).unwrap_or_else(|| panic!("{title} not in the library"))
    }

    fn files_of(&self, id: &str) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(self.root.join(id)).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
        names.sort();
        names
    }
}

impl Drop for Env {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn add_all(staged: &StageResult) -> Vec<Choice> {
    staged.books.iter().map(|b| Choice { index: b.index, action: Action::Add, delivery: 0, keep_in_place: false }).collect()
}

fn titles(staged: &StageResult) -> Vec<&str> {
    staged.books.iter().map(|b| b.title.as_str()).collect()
}

#[test]
fn files_become_books_copied_into_the_store() {
    let env = Env::new("copy");
    let paths: Vec<PathBuf> = ["chapters.m4b", "teil-1.m4a", "teil-2.m4a", "teil-3.m4a", "teile-komplett.m4b", "satz-3.mp3", "satz-1.mp3", "satz-2.mp3"].iter().map(|f| fixture(f)).collect();
    let staged = env.stage(&paths);
    assert!(staged.rejected.is_empty(), "{:?}", staged.rejected);
    assert_eq!(titles(&staged), vec!["Testbuch Kapitelspur", "Testbuch Teile", "Testbuch MP3-Satz"]);
    let teile = &staged.books[1];
    let kinds: Vec<(DeliveryKind, usize)> = teile.deliveries.iter().map(|d| (d.kind, d.names.len())).collect();
    assert_eq!(kinds, vec![(DeliveryKind::Complete, 1), (DeliveryKind::Parts, 3)], "complete file preferred, the parts interchangeable");
    assert_eq!(staged.books[2].deliveries[0].names, vec!["satz-1.mp3", "satz-2.mp3", "satz-3.mp3"], "track order");
    assert!(staged.books.iter().all(|b| b.plan == Plan::Add && b.catalog_id.is_none() && b.book_key.starts_with("sha256:")));
    assert_eq!(staged.books[0].cover, Some("file"));
    assert!(import::staged_cover(&staged.token, 0).is_some_and(|j| j.starts_with(&[0xff, 0xd8, 0xff])));

    let done = env.commit(&staged, &add_all(&staged));
    assert_eq!((done.added.len(), done.failed.len()), (3, 0), "{:?}", done.failed);
    let kapitel = env.book("Testbuch Kapitelspur");
    assert_eq!((kapitel.parts, kapitel.chapters, kapitel.cover.as_deref(), kapitel.delivery.as_str()), (1, 3, Some("file"), "complete"));
    let files = env.files_of(&kapitel.id);
    assert_eq!(files.len(), 2, "{files:?}");
    assert!(files.contains(&"cover.jpg".to_string()) && files.iter().any(|f| f.ends_with("-001.m4b")));
    let satz = env.book("Testbuch MP3-Satz");
    let chapters = env.store.with(|c| db::chapters_of(c, &satz.id)).unwrap();
    assert_eq!(chapters.iter().map(|c| c.title.as_str()).collect::<Vec<_>>(), vec!["Teil 1", "Teil 2", "Teil 3"], "one chapter per file, named by its title");
    assert!(chapters.windows(2).all(|w| w[1].global_start_ms > w[0].global_start_ms));

    // The same files again: duplicates.
    let again = env.stage(&paths);
    assert!(again.books.iter().all(|b| matches!(b.plan, Plan::Duplicate { .. })), "{:?}", again.books.iter().map(|b| &b.plan).collect::<Vec<_>>());
    import::discard(&env.root, &again.token);
    assert!(import::commit(&env.root, &env.store, &again.token, &[], &|_: Progress| {}).is_err(), "discarded");

    // Only the parts of "Testbuch Teile": they replace the complete file; the position stays.
    let teile_row = env.book("Testbuch Teile");
    env.store.with(|c| Ok(c.execute("UPDATE audiobook_state SET position_ms = 6500 WHERE audiobook_id = ?1", [&teile_row.id])?)).unwrap();
    let old_files = env.files_of(&teile_row.id);
    let parts = env.stage(&[fixture("teil-1.m4a"), fixture("teil-2.m4a"), fixture("teil-3.m4a")]);
    assert!(matches!(&parts.books[0].plan, Plan::Replace { id, .. } if *id == teile_row.id), "{:?}", parts.books[0].plan);
    let done = env.commit(&parts, &[Choice { index: 0, action: Action::Replace, delivery: 0, keep_in_place: false }]);
    assert_eq!(done.replaced, vec![teile_row.id.clone()]);
    let after = env.book("Testbuch Teile");
    assert_eq!((after.parts, after.delivery.as_str(), after.position_ms), (3, "parts", 6500));
    let new_files = env.files_of(&teile_row.id);
    assert_eq!(new_files.len(), 3);
    assert!(old_files.iter().all(|f| !new_files.contains(f)), "the replaced file is gone");

    // Delete: entry and stored files go.
    env.store.with(|c| {
        let tx = c.transaction()?;
        db::delete_book(&tx, &kapitel.id)?;
        tx.commit()?;
        Ok(())
    })
    .unwrap();
    import::delete_files(&env.root, &kapitel.id);
    assert!(!env.root.join(&kapitel.id).exists());
}

#[test]
fn archives_are_unpacked_bounded_and_refusals_are_reported() {
    let env = Env::new("zip");
    let paths: Vec<PathBuf> = ["book.zip", "nested.zip", "bomb.zip", "encrypted.zip", "fake.mp3", "drm-drms.m4b", "truncated.m4b", "audible.aa", "aax-brand.m4b"].iter().map(|f| fixture(f)).collect();
    let staged = env.stage(&paths);
    assert_eq!(titles(&staged), vec!["Testbuch MP3-Satz"]);
    assert!(!staged.books[0].can_keep_in_place, "unpacked files cannot stay in place");
    let mut rejected: Vec<(String, Reject)> = staged.rejected.iter().map(|r| (r.name.clone(), r.reason)).collect();
    rejected.sort();
    assert_eq!(
        rejected,
        vec![
            ("aax-brand.m4b".into(), Reject::Drm),
            ("audible.aa".into(), Reject::Drm),
            ("bomb.zip".into(), Reject::UnsafeArchive),
            ("book.zip".into(), Reject::NestedArchive),
            ("drm-drms.m4b".into(), Reject::Drm),
            ("encrypted.zip".into(), Reject::Encrypted),
            ("fake.mp3".into(), Reject::NotAudio),
            ("truncated.m4b".into(), Reject::Truncated),
        ]
    );
    assert_eq!(staged.ignored, 1, "the text file next to the MP3s");
    // Keeping unpacked files in place is refused; copying works and empties the staging folder.
    assert!(import::commit(&env.root, &env.store, &staged.token, &[Choice { index: 0, action: Action::Add, delivery: 0, keep_in_place: true }], &|_: Progress| {}).is_err());
    let done = env.commit(&staged, &add_all(&staged));
    assert_eq!(done.added.len(), 1);
    assert_eq!(env.files_of(&done.added[0]).len(), 3);
    assert!(fs::read_dir(env.root.join(".staging")).map(|mut d| d.next().is_none()).unwrap_or(true), "staging cleaned");
}

#[test]
fn untagged_folders_keep_their_name_and_files_can_stay_in_place() {
    let env = Env::new("folder");
    let src = temp("folder-src").join("Über Ränder – Żółć");
    fs::create_dir_all(src.join("Bonus")).unwrap();
    fs::copy(fixture("ohne-tags-1.mp3"), src.join("01 Brief an Hipparchia.mp3")).unwrap();
    fs::copy(fixture("ohne-tags-2.mp3"), src.join("02 Brief an Krates.mp3")).unwrap();
    let mut png = Vec::new();
    image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(40, 40, image::Rgb([200, 30, 30]))).write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
    fs::write(src.join("Cover.PNG"), &png).unwrap();
    fs::write(src.join("Bonus").join("liesmich.pdf"), b"%PDF-1.4").unwrap();
    let staged = env.stage(std::slice::from_ref(&src));
    assert_eq!(titles(&staged), vec!["Über Ränder – Żółć"]);
    let book = &staged.books[0];
    assert_eq!((book.cover, book.deliveries[0].kind, book.deliveries[0].names.len()), (Some("file"), DeliveryKind::Parts, 2));
    assert_eq!(staged.ignored, 2, "the cover picture and the PDF");
    let done = env.commit(&staged, &[Choice { index: 0, action: Action::Add, delivery: 0, keep_in_place: true }]);
    let id = &done.added[0];
    let parts = env.store.with(|c| db::parts_of(c, id)).unwrap();
    assert!(parts.iter().all(|p| !p.stored && Path::new(&p.location).starts_with(&src)), "kept in place");
    let chapters = env.store.with(|c| db::chapters_of(c, id)).unwrap();
    assert_eq!(chapters.iter().map(|c| c.title.as_str()).collect::<Vec<_>>(), vec!["01 Brief an Hipparchia", "02 Brief an Krates"]);
    assert_eq!(env.files_of(id), vec!["cover.jpg"]);
    // Deleting the book never touches files kept in place.
    import::delete_files(&env.root, id);
    assert!(src.join("01 Brief an Hipparchia.mp3").is_file());
    let _ = fs::remove_dir_all(src.parent().unwrap());
}

#[test]
fn a_file_changed_after_staging_is_not_imported() {
    let env = Env::new("changed");
    let src = temp("changed-src");
    let copy = src.join("vbr.mp3");
    fs::copy(fixture("vbr.mp3"), &copy).unwrap();
    let staged = env.stage(std::slice::from_ref(&copy));
    let mut bytes = fs::read(&copy).unwrap();
    let last = bytes.len() - 1;
    bytes[last] ^= 0xff;
    fs::write(&copy, &bytes).unwrap();
    let done = env.commit(&staged, &add_all(&staged));
    assert_eq!((done.added.len(), done.failed.len()), (0, 1));
    assert!(done.failed[0].error.starts_with("[audiobook:changed]"), "{}", done.failed[0].error);
    assert!(env.store.with(|c| db::list(c)).unwrap().is_empty());
    assert!(fs::read_dir(&env.root).unwrap().flatten().all(|e| e.file_name() == ".staging"), "nothing left behind");
    let _ = fs::remove_dir_all(&src);
}

#[test]
fn the_cover_of_a_part_from_an_archive_is_kept() {
    let env = Env::new("zip-cover");
    let src = temp("zip-cover-src");
    let zip_path = src.join("Kapitel.zip");
    let mut z = zip::ZipWriter::new(fs::File::create(&zip_path).unwrap());
    z.start_file("chapters.mp3", zip::write::SimpleFileOptions::default()).unwrap();
    std::io::Write::write_all(&mut z, &fs::read(fixture("chapters.mp3")).unwrap()).unwrap();
    z.finish().unwrap();
    let staged = env.stage(std::slice::from_ref(&zip_path));
    assert_eq!((titles(&staged), staged.books[0].cover), (vec!["Testbuch Kapitelspur"], Some("file")));
    // The part moves out of the staging folder; its cover is read before.
    let done = env.commit(&staged, &add_all(&staged));
    assert_eq!(env.book("Testbuch Kapitelspur").cover.as_deref(), Some("file"));
    assert!(env.files_of(&done.added[0]).contains(&"cover.jpg".to_string()));
    let _ = fs::remove_dir_all(&src);
}

#[test]
fn a_running_commit_keeps_its_unpacked_files() {
    let env = Env::new("zip-busy");
    let staged = env.stage(&[fixture("book.zip")]);
    let token = staged.token.clone();
    // The import dialog closing (discard) and another drop (a stage cleans the staging folder)
    // while the parts move.
    let emit = |p: Progress| {
        if p.phase == "copy" {
            import::discard(&env.root, &token);
            import::clean_staging(&env.root);
        }
    };
    let done = import::commit(&env.root, &env.store, &staged.token, &add_all(&staged), &emit).unwrap();
    assert_eq!((done.added.len(), done.failed.len()), (1, 0), "{:?}", done.failed);
    assert_eq!(env.files_of(&done.added[0]).len(), 3);
    assert!(fs::read_dir(env.root.join(".staging")).map(|mut d| d.next().is_none()).unwrap_or(true), "staging cleaned");
}

#[test]
fn a_failed_replace_keeps_the_cover_in_use() {
    let env = Env::new("cover-replace");
    let added = env.stage(&[fixture("teile-komplett.m4b")]);
    let id = env.commit(&added, &add_all(&added)).added[0].clone();
    let cover = env.root.join(&id).join("cover.jpg");
    fs::write(&cover, b"cover in use").unwrap();
    let before = env.files_of(&id);
    let src = temp("cover-replace-src");
    for n in 1..=3 {
        fs::copy(fixture(&format!("teil-{n}.m4a")), src.join(format!("teil-{n}.m4a"))).unwrap();
    }
    let mut png = Vec::new();
    image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(40, 40, image::Rgb([30, 30, 200]))).write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
    fs::write(src.join("Cover.PNG"), &png).unwrap();
    let parts: Vec<PathBuf> = (1..=3).map(|n| src.join(format!("teil-{n}.m4a"))).collect();
    let replace = [Choice { index: 0, action: Action::Replace, delivery: 0, keep_in_place: false }];

    env.store.with(|c| Ok(c.execute_batch("CREATE TRIGGER sz_fail BEFORE UPDATE ON audiobook BEGIN SELECT RAISE(ABORT, 'test'); END;")?)).unwrap();
    let staged = env.stage(&parts);
    assert!(matches!(&staged.books[0].plan, Plan::Replace { id: r, .. } if *r == id), "{:?}", staged.books[0].plan);
    let done = env.commit(&staged, &replace);
    assert_eq!(done.failed.len(), 1);
    assert_eq!(fs::read(&cover).unwrap(), b"cover in use");
    assert_eq!(env.files_of(&id), before, "nothing new left behind");

    env.store.with(|c| Ok(c.execute_batch("DROP TRIGGER sz_fail;")?)).unwrap();
    let staged = env.stage(&parts);
    assert_eq!(env.commit(&staged, &replace).replaced, vec![id.clone()]);
    assert_ne!(fs::read(&cover).unwrap(), b"cover in use");
    let files = env.files_of(&id);
    assert_eq!((files.len(), files.iter().filter(|f| f.ends_with("cover.jpg")).count()), (4, 1), "{files:?}");
    let _ = fs::remove_dir_all(&src);
}

#[test]
fn a_file_found_twice_is_staged_once() {
    let env = Env::new("twice");
    let src = temp("twice-src").join("Briefe");
    fs::create_dir_all(&src).unwrap();
    fs::copy(fixture("ohne-tags-1.mp3"), src.join("01.mp3")).unwrap();
    fs::copy(fixture("ohne-tags-2.mp3"), src.join("02.mp3")).unwrap();
    // The folder and a file in it (twice).
    let staged = env.stage(&[src.clone(), src.join("01.mp3"), src.join("01.mp3")]);
    import::discard(&env.root, &staged.token);
    assert_eq!(titles(&staged), vec!["Briefe"]);
    assert_eq!((staged.books[0].deliveries[0].names.clone(), staged.ignored), (vec!["01.mp3".to_string(), "02.mp3".to_string()], 2));
    // One archive twice.
    let zips = env.stage(&[fixture("book.zip"), fixture("book.zip")]);
    import::discard(&env.root, &zips.token);
    assert_eq!(titles(&zips), vec!["Testbuch MP3-Satz"]);
    assert_eq!((zips.books[0].deliveries.len(), zips.books[0].deliveries[0].names.len()), (1, 3));
    assert!(zips.books[0].problems.is_empty(), "{:?}", zips.books[0].problems);
    let _ = fs::remove_dir_all(src.parent().unwrap());
}

#[test]
fn a_commit_that_cannot_create_the_store_stays_staged() {
    let env = Env::new("no-root");
    let staged = env.stage(&[fixture("plain.m4a")]);
    let blocker = env.root.join("a-file");
    fs::write(&blocker, b"x").unwrap();
    let e = import::commit(&blocker.join("audiobooks"), &env.store, &staged.token, &add_all(&staged), &|_: Progress| {}).unwrap_err();
    assert!(e.to_string().contains("[audiobook:io]"), "{e}");
    assert_eq!(env.commit(&staged, &add_all(&staged)).added.len(), 1, "still staged");
}

#[test]
fn a_file_inside_the_store_is_copied_even_when_kept_in_place() {
    let env = Env::new("inside");
    let other = "f".repeat(32);
    fs::create_dir_all(env.root.join(&other)).unwrap();
    fs::copy(fixture("plain.m4a"), env.root.join(&other).join("a-001.m4a")).unwrap();
    let staged = env.stage(&[env.root.join(&other).join("a-001.m4a")]);
    assert!(staged.books[0].can_keep_in_place);
    let done = env.commit(&staged, &[Choice { index: 0, action: Action::Add, delivery: 0, keep_in_place: true }]);
    let id = &done.added[0];
    assert!(env.store.with(|c| db::parts_of(c, id)).unwrap().iter().all(|p| p.stored), "copied into the book's own folder");
    // Another book's folder going (a replace or delete) does not take this book's file with it.
    import::delete_files(&env.root, &other);
    assert!(env.files_of(id).iter().any(|f| f.contains("-001.")), "{:?}", env.files_of(id));
}

// ---------------------------------------------------------------------------------- real files

/// The matrix over real audiobooks (the owner's deliveries): `SOZZINI_AUDIOBOOK_MATRIX=<folder>`
/// with one subfolder per edition (`<edition>/hoerbuch-paket/…`). Files stay in place (nothing is
/// copied); prints one line per staged book. Run with `--ignored --nocapture`.
#[test]
#[ignore]
fn real_files_matrix() {
    let Some(root) = std::env::var_os("SOZZINI_AUDIOBOOK_MATRIX").map(PathBuf::from) else {
        eprintln!("SOZZINI_AUDIOBOOK_MATRIX not set");
        return;
    };
    let env = Env::new("real");
    let catalog = Catalog::get();
    let show = |label: &str, staged: &StageResult, ms: u128| {
        eprintln!("== {label} ({ms} ms)");
        for b in &staged.books {
            let d = &b.deliveries[0];
            eprintln!(
                "   {} | {} | {:?} | {} deliveries: {} | chapters {} ({:?}) | cover {:?} | plan {:?}",
                b.title,
                b.book_key,
                b.recognized_by,
                b.deliveries.len(),
                b.deliveries.iter().map(|d| format!("{:?}×{} {}s {}", d.kind, d.names.len(), d.total_ms / 1000, d.delivery_key)).collect::<Vec<_>>().join(", "),
                d.chapters,
                d.chapter_source,
                b.cover,
                b.plan
            );
        }
        for r in &staged.rejected {
            eprintln!("   refused {}: {:?}", r.name, r.reason);
        }
    };
    let stage = |paths: &[PathBuf]| {
        let t = std::time::Instant::now();
        let library = env.store.with(|c| db::library_index(c)).unwrap();
        let staged = import::stage(&env.root, paths, &library, false, &|_: Progress| {}).unwrap();
        (staged, t.elapsed().as_millis())
    };
    let paket = |edition: &str| root.join(edition).join("hoerbuch-paket");
    let complete = |edition: &str| fs::read_dir(paket(edition)).unwrap().flatten().map(|e| e.path()).find(|p| p.extension().is_some_and(|x| x == "m4b")).unwrap();

    // Über die Kirche: the complete M4B, then the folder of 62 MP3s replaces it with the position.
    let kirche = paket("Sozzini-Ueber-die-Kirche");
    if kirche.is_dir() {
        let (staged, ms) = stage(&[complete("Sozzini-Ueber-die-Kirche")]);
        show("Kirche M4B", &staged, ms);
        let b = &staged.books[0];
        assert_eq!(b.book_key, "catalog:ueber-die-kirche:de");
        assert_eq!(b.deliveries[0].chapters, catalog.edition("ueber-die-kirche:de").unwrap().edition.chapter_ms.len());
        let done = env.commit(&staged, &[Choice { index: 0, action: Action::Add, delivery: 0, keep_in_place: true }]);
        let id = done.added[0].clone();
        let chapters = env.store.with(|c| db::chapters_of(c, &id)).unwrap();
        let tenth = chapters[10].global_start_ms + 60_000;
        env.store.with(|c| Ok(c.execute("UPDATE audiobook_state SET position_ms = ?2 WHERE audiobook_id = ?1", rusqlite::params![id, tenth as i64])?)).unwrap();
        let (mp3, ms) = stage(&[kirche.join("audio")]);
        show("Kirche MP3 folder", &mp3, ms);
        assert_eq!(mp3.books.len(), 1);
        assert_eq!(mp3.books[0].book_key, "catalog:ueber-die-kirche:de");
        assert!(matches!(mp3.books[0].plan, Plan::Replace { .. }));
        env.commit(&mp3, &[Choice { index: 0, action: Action::Replace, delivery: 0, keep_in_place: true }]);
        let after = env.store.with(|c| Ok((db::get(c, &id)?, db::chapters_of(c, &id)?))).unwrap();
        let (row, new_chapters) = after;
        eprintln!("   position {} ms in chapter 11 of the M4B → {} ms; chapter 11 of the MP3 set starts at {} ms", tenth, row.position_ms, new_chapters[10].global_start_ms);
        assert_eq!(row.position_ms, new_chapters[10].global_start_ms + 60_000, "same chapter, same offset");
    }
    for edition in ["Schlichting-Ueber-die-heilige-Dreieinigkeit", "Crell-Christliche-Ethik", "Socinus-On-Jesus-Christ-the-Saviour", "Socyn-O-Kosciele"] {
        let dir = paket(edition);
        if !dir.is_dir() {
            continue;
        }
        let (staged, ms) = stage(&[complete(edition), dir.join("m4b")]);
        show(edition, &staged, ms);
        assert_eq!(staged.books.len(), 1, "{edition}: one book per edition");
        assert!(staged.books[0].catalog_id.is_some(), "{edition}: recognised");
    }
    let diogenes = paket("Diogenes-von-Sinope-Leben-und-Briefe").join("zip");
    if diogenes.is_dir() {
        let zips: Vec<PathBuf> = fs::read_dir(&diogenes).unwrap().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "zip")).collect();
        let (staged, ms) = stage(&zips);
        show("Diogenes ZIP", &staged, ms);
        assert!(staged.books.iter().all(|b| b.catalog_id.is_none()), "not in the catalogue: a foreign book");
        import::discard(&env.root, &staged.token);
    }
}
