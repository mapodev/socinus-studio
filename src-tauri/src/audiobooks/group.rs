//! Grouping the files of one import into books: the app's `grouping.ts` (ADR 0049 no. 9) for MP4
//! files, with Studio's rules for the formats the app does not import.
//!
//! - Files belong to one book when `album` and artist agree (comparison form; artist =
//!   `album_artist`, else `artist`). File names never decide; files without `album` are grouped
//!   by their folder (a folder of untagged MP3s is one book), a single such file is a book.
//! - MP4 files, tagged or not: a file without `trkn` or with `trkn` 1/1 is a complete file; the
//!   others form a part set (split by their declared total, so two part sets of different cuts do
//!   not mix).
//! - Other formats (MP3, FLAC, Ogg, WAV, Matroska): one file alone is a complete book; several files
//!   of one container in one group are a part set, numbered or not (an MP3 set has one chapter per
//!   file).
//! - Part order: disc → track → natural order of the title → natural order of the file name
//!   (ADR 0011 point 3; a CD rip numbers its tracks per disc). Missing numbers (gaps up to the
//!   declared or highest number, per disc when the track numbers repeat across discs) and
//!   duplicates are reported; a duplicate is left out.
//! - A complete file and a part set whose totals lie within ±2 s are interchangeable (one book,
//!   the complete file preferred); otherwise they are two versions and two books.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use serde::Serialize;

use super::probe::Probed;
use super::{natural_compare, tag_match_key, Container, Numbering};

/// Largest difference of two totals that still counts as the same version.
pub const INTERCHANGEABLE_TOLERANCE_MS: u64 = 2_000;

/// Whether two totals are the same version (±2 s).
pub fn same_total(a: u64, b: u64) -> bool {
    a.abs_diff(b) <= INTERCHANGEABLE_TOLERANCE_MS
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DeliveryKind {
    /// One file.
    Complete,
    /// Several files played in order.
    Parts,
}

/// A playable form of a book: indices into the probed files, in playback order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Variant {
    pub kind: DeliveryKind,
    pub files: Vec<usize>,
    pub total_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Problem {
    /// Part numbers missing up to the declared or highest number; `disc` is set when the set
    /// numbers its tracks per disc.
    Gap {
        missing: Vec<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        disc: Option<u32>,
    },
    /// Several files with the same number; only the first is used.
    Duplicate { track: u32, disc: Option<u32>, names: Vec<String> },
    /// A complete file whose total differs from the part set's: a book of its own.
    #[serde(rename_all = "camelCase")]
    VersionMismatch { complete_ms: u64, parts_ms: u64 },
}

/// The files of one book as grouped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BookGroup {
    /// Comparison key of album and artist; `None` for untagged files.
    pub key: Option<String>,
    pub album: Option<String>,
    pub artist: Option<String>,
    /// The form to import.
    pub primary: Variant,
    /// Interchangeable forms from the same import (same total ±2 s); not imported in addition.
    pub interchangeable: Vec<Variant>,
    pub problems: Vec<Problem>,
}

const UNNUMBERED: u32 = u32::MAX;

/// Disc of a file for ordering; a file without a disc number counts as disc 0.
fn disc_of(file: &Probed) -> u32 {
    file.tags.disc.map_or(0, |d| d.number)
}

/// Playback order: disc → track → natural order of the title → of the file name → input order.
pub fn compare_part_order(files: &[Probed], a: usize, b: usize) -> Ordering {
    let (fa, fb) = (&files[a], &files[b]);
    let track = |n: Option<Numbering>| n.map_or(UNNUMBERED, |n| n.number);
    disc_of(fa)
        .cmp(&disc_of(fb))
        .then_with(|| track(fa.tags.track).cmp(&track(fb.tags.track)))
        .then_with(|| natural_compare(fa.tags.title.as_deref().unwrap_or(""), fb.tags.title.as_deref().unwrap_or("")))
        .then_with(|| natural_compare(&fa.name, &fb.name))
        .then(a.cmp(&b))
}

fn is_complete_mp4(file: &Probed) -> bool {
    file.tags.track.is_none_or(|t| t.number == 1 && t.of == Some(1))
}

fn total(files: &[Probed], indices: &[usize]) -> u64 {
    indices.iter().map(|&i| files[i].duration_ms).sum()
}

/// Orders a part set and reports gaps and duplicates; duplicates (same number and disc) drop out.
pub fn order_parts(files: &[Probed], set: &[usize]) -> (Vec<usize>, Vec<Problem>) {
    let mut sorted = set.to_vec();
    sorted.sort_by(|&a, &b| compare_part_order(files, a, b));
    let mut parts = Vec::new();
    let mut seen: Vec<((Option<u32>, Option<u32>), Vec<usize>)> = Vec::new();
    for &i in &sorted {
        let slot = (files[i].tags.track.map(|t| t.number), files[i].tags.disc.map(|d| d.number));
        // Unnumbered files are never duplicates of each other (an untagged MP3 set).
        if slot.0.is_some() {
            if let Some((_, same)) = seen.iter_mut().find(|(s, _)| *s == slot) {
                same.push(i);
                continue;
            }
            seen.push((slot, vec![i]));
        }
        parts.push(i);
    }
    let mut problems = Vec::new();
    for ((track, disc), same) in &seen {
        if same.len() > 1 {
            problems.push(Problem::Duplicate { track: track.unwrap_or(0), disc: *disc, names: same.iter().map(|&i| files[i].name.clone()).collect() });
        }
    }
    // (disc, track) of the numbered parts. Track numbers that repeat mean numbering per disc (a CD
    // rip: 1…n on every disc), so gaps are looked for per disc; else over the whole set.
    let numbered: Vec<(u32, Numbering)> = parts.iter().filter_map(|&i| files[i].tags.track.map(|t| (disc_of(&files[i]), t))).collect();
    let mut tracks = HashSet::new();
    let per_disc = !numbered.iter().all(|(_, t)| tracks.insert(t.number));
    let mut discs: Vec<Option<u32>> = if per_disc { numbered.iter().map(|(d, _)| Some(*d)).collect() } else { vec![None] };
    discs.dedup();
    for disc in discs {
        let of_disc: Vec<Numbering> = numbered.iter().filter(|(d, _)| disc.is_none_or(|x| x == *d)).map(|(_, t)| *t).collect();
        let numbers: HashSet<u32> = of_disc.iter().map(|t| t.number).collect();
        let declared = of_disc.iter().filter_map(|t| t.of).max().unwrap_or(0);
        let highest = declared.max(numbers.iter().copied().max().unwrap_or(0)).min(10_000);
        let missing: Vec<u32> = (1..=highest).filter(|n| !numbers.contains(n)).collect();
        if !missing.is_empty() {
            problems.push(Problem::Gap { missing, disc: disc.filter(|d| *d > 0) });
        }
    }
    (parts, problems)
}

fn variant(files: &[Probed], kind: DeliveryKind, indices: Vec<usize>) -> Variant {
    let total_ms = total(files, &indices);
    Variant { kind, files: indices, total_ms }
}

/// Group key of a file: album + artist, or the folder for files without `album`.
fn group_key(file: &Probed) -> (Option<String>, Option<String>, Option<PathBuf>) {
    let candidates = file.tags.artist_candidates();
    let artist = candidates.first().map(|s| s.to_string());
    match file.tags.album.as_deref().filter(|a| !a.trim().is_empty()) {
        Some(album) => (Some(tag_match_key(album, artist.as_deref().unwrap_or(""))), artist, None),
        None => (None, artist, file.path.parent().map(PathBuf::from)),
    }
}

/// Builds the books of one group (same key, or the untagged files of one folder).
fn build_groups(files: &[Probed], key: Option<String>, artist: Option<String>, members: &[usize]) -> Vec<BookGroup> {
    let Some(&first) = members.first() else { return Vec::new() };
    let album = files[first].tags.album.clone();
    let mut completes: Vec<usize> = Vec::new();
    // Part sets in order of first appearance: (container, declared total) → files.
    let mut sets: Vec<((Container, Option<u32>), Vec<usize>)> = Vec::new();
    let mut add_to_set = |slot: (Container, Option<u32>), i: usize| match sets.iter_mut().find(|(s, _)| *s == slot) {
        Some((_, v)) => v.push(i),
        None => sets.push((slot, vec![i])),
    };
    let mut others: HashMap<Container, Vec<usize>> = HashMap::new();
    let mut other_order: Vec<Container> = Vec::new();
    for &i in members {
        let f = &files[i];
        // MP4 keeps its own rule in a folder of untagged files too: without `trkn` it is complete.
        if f.container == Container::Mp4 {
            if is_complete_mp4(f) {
                completes.push(i);
            } else {
                add_to_set((Container::Mp4, f.tags.track.and_then(|t| t.of)), i);
            }
        } else {
            if !others.contains_key(&f.container) {
                other_order.push(f.container);
            }
            others.entry(f.container).or_default().push(i);
        }
    }
    for container in other_order {
        let list = others.remove(&container).unwrap_or_default();
        let numbered_part = |i: &usize| files[*i].tags.track.is_some_and(|t| t.of.is_some_and(|o| o > 1) || t.number > 1);
        if list.len() == 1 && !list.iter().any(numbered_part) {
            completes.push(list[0]);
        } else {
            add_to_set((container, None), list[0]);
            for &i in &list[1..] {
                add_to_set((container, None), i);
            }
        }
    }
    completes.sort_by(|&a, &b| compare_part_order(files, a, b));

    let mut groups: Vec<BookGroup> = Vec::new();
    if sets.is_empty() {
        // Complete files only: equal totals are one book, the others interchangeable; else one book each.
        let mut remaining = completes;
        while !remaining.is_empty() {
            let head = remaining.remove(0);
            let (same, rest): (Vec<usize>, Vec<usize>) = remaining.into_iter().partition(|&i| same_total(files[i].duration_ms, files[head].duration_ms));
            remaining = rest;
            groups.push(BookGroup {
                key: key.clone(),
                album: album.clone(),
                artist: artist.clone(),
                primary: variant(files, DeliveryKind::Complete, vec![head]),
                interchangeable: same.into_iter().map(|i| variant(files, DeliveryKind::Complete, vec![i])).collect(),
                problems: Vec::new(),
            });
        }
        return groups;
    }

    let mut remaining = completes;
    let mut first_parts_ms = None;
    for (_, set) in &sets {
        let (parts, problems) = order_parts(files, set);
        let parts_variant = variant(files, DeliveryKind::Parts, parts);
        first_parts_ms.get_or_insert(parts_variant.total_ms);
        // A second part set of the same total joins the first book with that total.
        if let Some(g) = groups.iter_mut().find(|g| same_total(g.primary.total_ms, parts_variant.total_ms)) {
            g.interchangeable.push(parts_variant);
            g.problems.extend(problems);
            continue;
        }
        let (matching, rest): (Vec<usize>, Vec<usize>) = remaining.into_iter().partition(|&i| same_total(files[i].duration_ms, parts_variant.total_ms));
        remaining = rest;
        let group = match matching.split_first() {
            // The complete file is preferred (one file, as the shop delivers it), even when the part
            // set has a gap; the part set is interchangeable.
            Some((&head, rest)) => BookGroup {
                key: key.clone(),
                album: album.clone(),
                artist: artist.clone(),
                primary: variant(files, DeliveryKind::Complete, vec![head]),
                interchangeable: std::iter::once(parts_variant).chain(rest.iter().map(|&i| variant(files, DeliveryKind::Complete, vec![i]))).collect(),
                problems,
            },
            None => BookGroup { key: key.clone(), album: album.clone(), artist: artist.clone(), primary: parts_variant, interchangeable: Vec::new(), problems },
        };
        groups.push(group);
    }
    for i in remaining {
        groups.push(BookGroup {
            key: key.clone(),
            album: album.clone(),
            artist: artist.clone(),
            primary: variant(files, DeliveryKind::Complete, vec![i]),
            interchangeable: Vec::new(),
            problems: vec![Problem::VersionMismatch { complete_ms: files[i].duration_ms, parts_ms: first_parts_ms.unwrap_or(0) }],
        });
    }
    groups
}

/// Groups the files of an import into books, in the order of their first file in the input.
pub fn group_files(files: &[Probed]) -> Vec<BookGroup> {
    enum Slot {
        Tagged(String),
        Folder(PathBuf),
    }
    let mut tagged: HashMap<String, (Option<String>, Vec<usize>)> = HashMap::new();
    let mut folders: HashMap<PathBuf, (Option<String>, Vec<usize>)> = HashMap::new();
    let mut order: Vec<Slot> = Vec::new();
    for (i, f) in files.iter().enumerate() {
        match group_key(f) {
            (Some(key), artist, _) => match tagged.get_mut(&key) {
                Some((_, list)) => list.push(i),
                None => {
                    tagged.insert(key.clone(), (artist, vec![i]));
                    order.push(Slot::Tagged(key));
                }
            },
            (None, artist, folder) => {
                let folder = folder.unwrap_or_default();
                match folders.get_mut(&folder) {
                    Some((_, list)) => list.push(i),
                    None => {
                        folders.insert(folder.clone(), (artist, vec![i]));
                        order.push(Slot::Folder(folder));
                    }
                }
            }
        }
    }
    order
        .into_iter()
        .flat_map(|slot| match slot {
            Slot::Tagged(key) => {
                let (artist, list) = tagged.remove(&key).unwrap_or_default();
                build_groups(files, Some(key), artist, &list)
            }
            Slot::Folder(folder) => {
                let (artist, list) = folders.remove(&folder).unwrap_or_default();
                build_groups(files, None, artist, &list)
            }
        })
        .collect()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::audiobooks::{ChapterSource, Codec, Tags};

    /// A probed file for grouping tests (no real file behind it).
    pub(crate) fn file(name: &str, container: Container, album: Option<&str>, album_artist: Option<&str>, artist: Option<&str>, title: Option<&str>, track: Option<(u32, Option<u32>)>, ms: u64) -> Probed {
        Probed {
            path: PathBuf::from(format!("/import/{name}")),
            name: name.into(),
            size: 1,
            fingerprint: format!("v1:1:{name}"),
            container,
            codec: Codec::Aac,
            duration_ms: ms,
            chapters: vec![crate::audiobooks::Chapter { start_ms: 0, end_ms: ms, title: String::new() }],
            chapter_source: ChapterSource::None,
            tags: Tags {
                title: title.map(Into::into),
                album: album.map(Into::into),
                artist: artist.map(Into::into),
                album_artist: album_artist.map(Into::into),
                track: track.map(|(number, of)| Numbering { number, of }),
                ..Default::default()
            },
            cover: None,
        }
    }

    type Row = (&'static str, &'static str, Option<&'static str>, &'static str, Option<(u32, Option<u32>)>, u64);

    /// The real tag combinations of the owner's books (the app's test rows; tags and durations only).
    pub(crate) const ETHIK: [Row; 6] = [
        ("Christliche Ethik", "Christliche Ethik", Some("Johannes Crell"), "Johannes Crell", None, 127_343_491),
        ("Christliche Ethik – Teil 1: Vorwort und Erstes Buch", "Christliche Ethik", None, "Johannes Crell", Some((1, None)), 11_741_888),
        ("Christliche Ethik – Teil 2: Zweites Buch", "Christliche Ethik", None, "Johannes Crell", Some((2, None)), 31_652_134),
        ("Christliche Ethik – Teil 3: Drittes Buch", "Christliche Ethik", None, "Johannes Crell", Some((3, None)), 38_702_160),
        ("Christliche Ethik – Teil 4: Viertes Buch", "Christliche Ethik", None, "Johannes Crell", Some((4, None)), 27_237_454),
        ("Christliche Ethik – Teil 5: Fünftes Buch", "Christliche Ethik", None, "Johannes Crell", Some((5, None)), 17_934_207),
    ];
    pub(crate) const UNO_DEO: [Row; 5] = [
        ("Über den einen Gott, den Vater", "Über den einen Gott, den Vater", Some("Johannes Crell"), "Johannes Crell", None, 65_631_080),
        ("Über den einen Gott, den Vater – Teil 1: Vorwort, Vorreden und Erstes Buch, Erster Abschnitt", "Über den einen Gott, den Vater", Some("Johannes Crell"), "Johannes Crell", Some((1, Some(4))), 10_232_202),
        ("Über den einen Gott, den Vater – Teil 2: Erstes Buch, Zweiter Abschnitt", "Über den einen Gott, den Vater", Some("Johannes Crell"), "Johannes Crell", Some((2, Some(4))), 25_704_158),
        ("Über den einen Gott, den Vater – Teil 3: Erstes Buch, Dritter Abschnitt", "Über den einen Gott, den Vater", Some("Johannes Crell"), "Johannes Crell", Some((3, Some(4))), 16_107_091),
        ("Über den einen Gott, den Vater – Teil 4: Zweites Buch und Schlusswort", "Über den einen Gott, den Vater", Some("Johannes Crell"), "Johannes Crell", Some((4, Some(4))), 13_587_628),
    ];
    pub(crate) const RETTER: [Row; 5] = [
        ("Über Jesus Christus den Retter", "Über Jesus Christus den Retter", Some("Fausto Sozzini"), "Fausto Sozzini", None, 77_479_581),
        ("Über Jesus Christus den Retter – Teil 1: Vorwort, Vorreden und Erster Teil", "Über Jesus Christus den Retter", Some("Fausto Sozzini"), "Fausto Sozzini", Some((1, Some(4))), 13_563_239),
        ("Über Jesus Christus den Retter – Teil 2: Zweiter Teil", "Über Jesus Christus den Retter", Some("Fausto Sozzini"), "Fausto Sozzini", Some((2, Some(4))), 27_085_022),
        ("Über Jesus Christus den Retter – Teil 3: Dritter Teil", "Über Jesus Christus den Retter", Some("Fausto Sozzini"), "Fausto Sozzini", Some((3, Some(4))), 16_394_120),
        ("Über Jesus Christus den Retter – Teil 4: Vierter Teil und Schlusswort", "Über Jesus Christus den Retter", Some("Fausto Sozzini"), "Fausto Sozzini", Some((4, Some(4))), 20_437_201),
    ];
    pub(crate) const SAVIOUR: [Row; 5] = [
        ("On Jesus Christ the Saviour", "On Jesus Christ the Saviour", Some("Faustus Socinus"), "Faustus Socinus", None, 79_154_449),
        ("On Jesus Christ the Saviour – Part 1: Preface, Prefaces and Part One", "On Jesus Christ the Saviour", Some("Faustus Socinus"), "Faustus Socinus", Some((1, Some(4))), 13_986_956),
        ("On Jesus Christ the Saviour – Part 2: Part Two", "On Jesus Christ the Saviour", Some("Faustus Socinus"), "Faustus Socinus", Some((2, Some(4))), 28_034_755),
        ("On Jesus Christ the Saviour – Part 3: Part Three", "On Jesus Christ the Saviour", Some("Faustus Socinus"), "Faustus Socinus", Some((3, Some(4))), 16_485_314),
        ("On Jesus Christ the Saviour – Part 4: Part Four and Afterword", "On Jesus Christ the Saviour", Some("Faustus Socinus"), "Faustus Socinus", Some((4, Some(4))), 20_647_424),
    ];

    pub(crate) fn rows(book: &str, rows: &[Row], order: &[usize]) -> Vec<Probed> {
        order
            .iter()
            .map(|&i| {
                let (title, album, album_artist, artist, track, ms) = rows[i];
                file(&format!("{book}-{i}.m4b"), Container::Mp4, Some(album), album_artist, Some(artist), Some(title), track, ms)
            })
            .collect()
    }

    fn tracks(files: &[Probed], v: &Variant) -> Vec<u32> {
        v.files.iter().map(|&i| files[i].tags.track.map_or(0, |t| t.number)).collect()
    }

    #[test]
    fn complete_and_parts_of_four_are_one_book_with_parts_interchangeable() {
        for (book, rows_) in [("unoDeo", &UNO_DEO), ("retter", &RETTER), ("saviour", &SAVIOUR)] {
            let files = rows(book, rows_, &[3, 0, 1, 4, 2]);
            let groups = group_files(&files);
            assert_eq!(groups.len(), 1, "{book}");
            let g = &groups[0];
            assert_eq!(g.primary.kind, DeliveryKind::Complete);
            assert_eq!(g.interchangeable.len(), 1);
            assert_eq!(g.interchangeable[0].kind, DeliveryKind::Parts);
            assert_eq!(tracks(&files, &g.interchangeable[0]), vec![1, 2, 3, 4]);
            assert!(g.primary.total_ms.abs_diff(g.interchangeable[0].total_ms) <= 2);
            assert!(g.problems.is_empty());
        }
    }

    #[test]
    fn ethik_parts_group_by_artist_and_the_complete_file_is_another_version() {
        let files = rows("ethik", &ETHIK, &[5, 2, 0, 4, 1, 3]);
        let groups = group_files(&files);
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].primary.kind, DeliveryKind::Parts);
        assert_eq!(tracks(&files, &groups[0].primary), vec![1, 2, 3, 4, 5]);
        assert!(groups[0].problems.is_empty());
        assert_eq!(groups[0].primary.total_ms, 127_267_843);
        assert_eq!(groups[1].primary.kind, DeliveryKind::Complete);
        assert_eq!(groups[1].problems, vec![Problem::VersionMismatch { complete_ms: 127_343_491, parts_ms: 127_267_843 }]);
        assert_eq!(groups[0].key, groups[1].key);
    }

    #[test]
    fn only_parts_and_several_books_stay_apart_in_input_order() {
        let files = rows("saviour", &SAVIOUR, &[4, 2, 1, 3]);
        let groups = group_files(&files);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].primary.kind, DeliveryKind::Parts);
        assert_eq!(groups[0].primary.files.iter().map(|&i| files[i].name.as_str()).collect::<Vec<_>>(), vec!["saviour-1.m4b", "saviour-2.m4b", "saviour-3.m4b", "saviour-4.m4b"]);
        let mut mixed = rows("retter", &RETTER, &[1, 2]);
        mixed.extend(rows("unoDeo", &UNO_DEO, &[0]));
        mixed.extend(rows("retter", &RETTER, &[3, 4]));
        let groups = group_files(&mixed);
        assert_eq!(groups.iter().map(|g| g.album.clone().unwrap()).collect::<Vec<_>>(), vec!["Über Jesus Christus den Retter", "Über den einen Gott, den Vater"]);
        assert_eq!(groups[0].primary.files.len(), 4);
    }

    fn simple(name: &str, track: Option<(u32, Option<u32>)>, ms: u64) -> Probed {
        file(name, Container::Mp4, Some("Buch"), Some("Autor"), Some("Autor"), None, track, ms)
    }

    #[test]
    fn order_gaps_and_duplicates() {
        let files = vec![simple("b", Some((2, Some(2))), 1000), simple("a1", Some((1, Some(2))), 1000), simple("a2", Some((1, Some(2))), 1000)];
        let (parts, problems) = order_parts(&files, &[0, 1, 2]);
        assert_eq!(parts, vec![1, 0]);
        assert_eq!(problems, vec![Problem::Duplicate { track: 1, disc: None, names: vec!["a1".into(), "a2".into()] }]);
        let with_total = vec![simple("1", Some((1, Some(4))), 1000), simple("2", Some((2, Some(4))), 1000)];
        assert_eq!(order_parts(&with_total, &[0, 1]).1, vec![Problem::Gap { missing: vec![3, 4], disc: None }]);
        let without_total = vec![simple("1", Some((1, None)), 1000), simple("2", Some((2, None)), 1000), simple("4", Some((4, None)), 1000)];
        assert_eq!(order_parts(&without_total, &[0, 1, 2]).1, vec![Problem::Gap { missing: vec![3], disc: None }]);
    }

    /// A file of a two-disc rip: tracks numbered per disc.
    fn on_disc(name: &str, container: Container, disc: u32, track: u32, of: u32) -> Probed {
        let mut f = file(name, container, Some("Buch"), Some("Autor"), Some("Autor"), None, Some((track, Some(of))), 1000);
        f.tags.disc = Some(Numbering { number: disc, of: Some(2) });
        f
    }

    /// QA1 no. 1: disc before track (ADR 0011 point 3), so a two-disc rip plays D1T1, D1T2, D2T1,
    /// D2T2 and not D1T1, D2T1, D1T2; gaps are reported per disc when tracks repeat across discs.
    #[test]
    fn a_two_disc_rip_plays_disc_by_disc_and_gaps_are_per_disc() {
        let files = vec![on_disc("d2t1", Container::Mp3, 2, 1, 3), on_disc("d1t2", Container::Mp3, 1, 2, 2), on_disc("d2t3", Container::Mp3, 2, 3, 3), on_disc("d1t1", Container::Mp3, 1, 1, 2)];
        let groups = group_files(&files);
        assert_eq!(groups.len(), 1);
        let names: Vec<&str> = groups[0].primary.files.iter().map(|&i| files[i].name.as_str()).collect();
        assert_eq!(names, ["d1t1", "d1t2", "d2t1", "d2t3"]);
        assert_eq!(groups[0].problems, vec![Problem::Gap { missing: vec![2], disc: Some(2) }]);
        // Numbering over the whole set (discs tagged, tracks unique) is checked as one sequence.
        let global = vec![on_disc("t3", Container::Mp4, 2, 3, 4), on_disc("t1", Container::Mp4, 1, 1, 4), on_disc("t2", Container::Mp4, 1, 2, 4), on_disc("t4", Container::Mp4, 2, 4, 4)];
        let (parts, problems) = order_parts(&global, &[0, 1, 2, 3]);
        assert_eq!(parts, vec![1, 2, 0, 3]);
        assert!(problems.is_empty(), "{problems:?}");
        // The gap's disc is serialised only when set.
        assert_eq!(serde_json::to_value(Problem::Gap { missing: vec![2], disc: None }).unwrap(), serde_json::json!({ "kind": "gap", "missing": [2] }));
    }

    /// QA1 no. 6: untagged M4Bs of one folder keep the MP4 rule (no `trkn`: a complete file), so
    /// three unrelated books are three books, not one part set.
    #[test]
    fn untagged_mp4_files_of_one_folder_stay_complete_files() {
        let files: Vec<Probed> = [("a.m4b", 10_000), ("b.m4b", 20_000), ("c.m4b", 30_000)].iter().map(|(n, ms)| file(n, Container::Mp4, None, None, None, None, None, *ms)).collect();
        let groups = group_files(&files);
        assert_eq!(groups.len(), 3);
        assert!(groups.iter().all(|g| g.primary.kind == DeliveryKind::Complete));
        // Untagged MP4 parts with `trkn` still form one set in their folder.
        let parts: Vec<Probed> = [1, 2].iter().map(|n| file(&format!("p{n}.m4a"), Container::Mp4, None, None, None, None, Some((*n, Some(2))), 1000)).collect();
        let groups = group_files(&parts);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].primary.kind, DeliveryKind::Parts);
    }

    #[test]
    fn a_complete_file_of_the_same_length_is_preferred_and_the_gap_reported() {
        let files = vec![simple("full", None, 3000), simple("p1", Some((1, Some(3))), 1500), simple("p3", Some((3, Some(3))), 1500)];
        let groups = group_files(&files);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].primary.files, vec![0]);
        assert_eq!(groups[0].problems, vec![Problem::Gap { missing: vec![2], disc: None }]);
        assert_eq!(groups[0].interchangeable.iter().map(|v| v.kind).collect::<Vec<_>>(), vec![DeliveryKind::Parts]);
    }

    #[test]
    fn complete_files_cluster_by_duration() {
        assert_eq!(group_files(&[simple("a", None, 10_000), simple("b", None, 11_999)]).len(), 1);
        assert_eq!(group_files(&[simple("a", None, 10_000), simple("b", None, 12_001)]).len(), 2);
        // trkn 1/1 is a complete file.
        let g = group_files(&[simple("z", Some((1, Some(1))), 5000)]);
        assert_eq!(g[0].primary.kind, DeliveryKind::Complete);
    }

    #[test]
    fn mp3_sets_and_untagged_folders_are_part_sets() {
        // An MP3 set of the same book next to the complete M4B and its part M4Bs: three variants.
        let mut files = vec![simple("komplett.m4b", None, 6000)];
        files.extend([1, 2].map(|n| simple(&format!("teil{n}.m4b"), Some((n, Some(2))), 3000)));
        files.extend([1, 2, 3].map(|n| file(&format!("{n:03}.mp3"), Container::Mp3, Some("Buch"), Some("Autor"), Some("Autor"), None, Some((n, Some(3))), 2900)));
        let groups = group_files(&files);
        assert_eq!(groups.len(), 2, "the MP3 set is 2.7 s longer: another version");
        assert_eq!(groups[0].primary.files, vec![0]);
        assert_eq!(groups[0].interchangeable.len(), 1);
        assert_eq!(groups[1].primary.kind, DeliveryKind::Parts);
        assert_eq!(groups[1].primary.files, vec![3, 4, 5]);

        // Untagged MP3s of one folder are one book in natural name order; a single one is a book.
        let untagged: Vec<Probed> = ["10 - x.mp3", "2 - y.mp3", "1 - z.mp3"].iter().map(|n| file(n, Container::Mp3, None, None, None, None, None, 1000)).collect();
        let groups = group_files(&untagged);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].key, None);
        assert_eq!(groups[0].primary.files, vec![2, 1, 0]);
        assert_eq!(group_files(&untagged[..1]).len(), 1);

        // Tagged MP3s without track numbers are a set too (ordered by title).
        let titled: Vec<Probed> = ["Kapitel 10", "Kapitel 9"].iter().map(|t| file(&format!("{t}.mp3"), Container::Mp3, Some("B"), None, Some("A"), Some(t), None, 1000)).collect();
        let groups = group_files(&titled);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].primary.files, vec![1, 0]);
    }
}
