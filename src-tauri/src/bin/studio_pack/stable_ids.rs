//! Stable ids of the library across content builds (`studio-pack --previous`).
//!
//! The pipeline numbers works, sections and blocks from 1 over the whole library, in the alphabetical
//! order of the works: one new work shifts every id behind it. Studio stores block and work ids in the
//! user's data (highlights, notes, bookmarks, lists, slides, open tabs, history), so a package with
//! shifted ids would show them at other paragraphs. This step gives everything that was in the
//! previous package its previous id, and new works, sections and blocks ids the library never used.
//!
//! Matching: works by slug and language; sections by the paragraphs they share, then by slug (renamed
//! ones through `slug_alias`); blocks in reading order by their content, then changed paragraphs between
//! two unchanged ones by the most similar wording, then paragraphs that moved to another section of the
//! same work.
//!
//! The step writes plaintext copies of `library.db` and `semantic.db` into a private temporary folder
//! (removed when [`Staged`] is dropped) and links the other pipeline files beside them.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OpenFlags};
use sha2::{Digest, Sha256};

use studio_lib::commands::semantic::VERSE_LANG;
use studio_lib::keys::sqlcipher_key_literal;

type Res<T> = Result<T, String>;

fn sql(e: rusqlite::Error) -> String {
    e.to_string()
}

/// The pipeline output with stable ids; deletes its folder on drop.
pub struct Staged {
    pub dir: PathBuf,
    pub report: Report,
}

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Report {
    /// Works of the previous package found again / new / gone.
    pub works: (usize, usize, usize),
    pub sections: (usize, usize, usize),
    pub blocks: (usize, usize, usize),
    /// Blocks found again although their text changed.
    pub reworded: usize,
    /// Blocks found again that had another id in the pipeline output.
    pub renumbered: usize,
    /// Ids of reworded blocks with less than [`SURE`] of their words as before: for a human to look at.
    pub weak: Vec<i64>,
}

struct Work {
    id: i64,
    slug: String,
    lang: String,
}

struct Section {
    id: i64,
    slug: String,
}

#[derive(Clone)]
struct Block {
    id: i64,
    kind: String,
    hash: [u8; 32],
    text: String,
}

#[derive(Default)]
struct Library {
    works: Vec<Work>,
    /// Sections of a work in reading order.
    sections: HashMap<i64, Vec<Section>>,
    /// Blocks of a section in reading order.
    blocks: HashMap<i64, Vec<Block>>,
    /// Work id → (old slug, new slug).
    aliases: HashMap<i64, Vec<(String, String)>>,
}

/// Hash of what the reader sees: type, text, level and marks. Not in it: `source` (the file the
/// paragraph came from) and the `footnoteId` of the marks, which contains the slug of the section and
/// the position of the paragraph in it, so it changes when a neighbour comes or goes.
fn content_hash(kind: &str, json: &str) -> Res<[u8; 32]> {
    let mut v: serde_json::Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    if let Some(o) = v.as_object_mut() {
        o.remove("source");
        for m in o.get_mut("marks").and_then(|m| m.as_array_mut()).into_iter().flatten() {
            if let Some(m) = m.as_object_mut() {
                m.remove("footnoteId");
            }
        }
    }
    // serde_json keeps object keys sorted unless `preserve_order` is on; the pipeline writes them in a
    // fixed order, so the text is stable either way.
    Ok(Sha256::new().chain_update(kind.as_bytes()).chain_update([0]).chain_update(v.to_string().as_bytes()).finalize().into())
}

fn read_library(c: &Connection) -> Res<Library> {
    let mut lib = Library::default();
    let mut q = c.prepare("SELECT id, slug, lang FROM work ORDER BY id").map_err(sql)?;
    for w in q.query_map([], |r| Ok(Work { id: r.get(0)?, slug: r.get(1)?, lang: r.get(2)? })).map_err(sql)? {
        lib.works.push(w.map_err(sql)?);
    }
    let mut q = c.prepare("SELECT work_id, id, slug FROM section ORDER BY work_id, ordinal, id").map_err(sql)?;
    for s in q.query_map([], |r| Ok((r.get::<_, i64>(0)?, Section { id: r.get(1)?, slug: r.get(2)? }))).map_err(sql)? {
        let (work, s) = s.map_err(sql)?;
        lib.sections.entry(work).or_default().push(s);
    }
    let mut q = c.prepare("SELECT section_id, id, type, json, json_extract(json, '$.text') FROM block ORDER BY section_id, ordinal").map_err(sql)?;
    let rows = q
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?)))
        .map_err(sql)?;
    for b in rows {
        let (section, id, kind, json, text) = b.map_err(sql)?;
        let hash = content_hash(&kind, &json).map_err(|e| format!("block {id}: {e}"))?;
        lib.blocks.entry(section).or_default().push(Block { id, kind, hash, text: text.unwrap_or_default() });
    }
    let mut q = c.prepare("SELECT work_id, old_slug, new_slug FROM slug_alias").map_err(sql)?;
    for a in q.query_map([], |r| Ok((r.get::<_, i64>(0)?, (r.get(1)?, r.get(2)?)))).map_err(sql)? {
        let (work, a) = a.map_err(sql)?;
        lib.aliases.entry(work).or_default().push(a);
    }
    Ok(lib)
}

/// The words of a text, sorted, for [`similarity`].
fn words(s: &str) -> Vec<String> {
    let mut w: Vec<String> = s.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect();
    w.sort_unstable();
    w
}

/// Shared words of two texts, 0 … 1 (Dice over the sorted word lists of [`words`]).
fn similarity(a: &[String], b: &[String]) -> f64 {
    if a.is_empty() && b.is_empty() {
        return 1.0;
    }
    let (mut i, mut j, mut shared) = (0, 0, 0u32);
    while i < a.len() && j < b.len() {
        match a[i].cmp(&b[j]) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            std::cmp::Ordering::Equal => {
                shared += 1;
                i += 1;
                j += 1;
            }
        }
    }
    2.0 * f64::from(shared) / (a.len() + b.len()) as f64
}

/// A changed paragraph is the same paragraph when at least half of its words are.
const SIMILAR: f64 = 0.5;
/// Below this the packer names the paragraph, so that someone looks at it.
pub const SURE: f64 = 0.8;

/// A pair of block positions, old and new, with their similarity (1 = unchanged).
type Pair = (usize, usize, f64);

/// Changed blocks of a gap: the order-preserving pairing with the greatest total similarity. The first
/// similar block would not do: long paragraphs of one author share half of their words anyway.
fn pair_changed(old: &[Block], new: &[Block], at: (usize, usize), pairs: &mut Vec<Pair>) {
    if old.is_empty() || new.is_empty() {
        return;
    }
    let (ow, nw): (Vec<_>, Vec<_>) = (old.iter().map(|b| words(&b.text)).collect(), new.iter().map(|b| words(&b.text)).collect());
    let sim: Vec<Vec<f64>> = old
        .iter()
        .zip(&ow)
        .map(|(o, a)| {
            new.iter()
                .zip(&nw)
                .map(|(n, b)| if o.kind == n.kind { similarity(a, b) } else { 0.0 })
                .map(|v| if v >= SIMILAR { v } else { 0.0 })
                .collect()
        })
        .collect();
    let mut best = vec![vec![0f64; new.len() + 1]; old.len() + 1];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            let skip = best[i + 1][j].max(best[i][j + 1]);
            best[i][j] = if sim[i][j] > 0.0 { skip.max(sim[i][j] + best[i + 1][j + 1]) } else { skip };
        }
    }
    let (mut i, mut j) = (0, 0);
    while i < old.len() && j < new.len() {
        if sim[i][j] > 0.0 && best[i][j] == sim[i][j] + best[i + 1][j + 1] {
            pairs.push((at.0 + i, at.1 + j, sim[i][j]));
            i += 1;
            j += 1;
        } else if best[i][j] == best[i + 1][j] {
            i += 1;
        } else {
            j += 1;
        }
    }
}

/// Pairs of block positions: unchanged blocks as a longest common subsequence, then the changed ones
/// between them. Both sides keep their order.
fn align(old: &[Block], new: &[Block]) -> Vec<Pair> {
    let start = old.iter().zip(new).take_while(|(a, b)| a.hash == b.hash).count();
    let end = old[start..].iter().rev().zip(new[start..].iter().rev()).take_while(|(a, b)| a.hash == b.hash).count();
    let (o, n) = (&old[start..old.len() - end], &new[start..new.len() - end]);
    let mut lcs = vec![vec![0u32; n.len() + 1]; o.len() + 1];
    for i in (0..o.len()).rev() {
        for j in (0..n.len()).rev() {
            lcs[i][j] = if o[i].hash == n[j].hash { lcs[i + 1][j + 1] + 1 } else { lcs[i + 1][j].max(lcs[i][j + 1]) };
        }
    }
    let mut pairs: Vec<Pair> = (0..start).map(|i| (i, i, 1.0)).collect();
    let (mut i, mut j) = (0, 0);
    let (mut gap_o, mut gap_n) = (0, 0);
    while i < o.len() && j < n.len() {
        if o[i].hash == n[j].hash {
            pair_changed(&o[gap_o..i], &n[gap_n..j], (start + gap_o, start + gap_n), &mut pairs);
            pairs.push((start + i, start + j, 1.0));
            i += 1;
            j += 1;
            (gap_o, gap_n) = (i, j);
        } else if lcs[i + 1][j] >= lcs[i][j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    pair_changed(&o[gap_o..], &n[gap_n..], (start + gap_o, start + gap_n), &mut pairs);
    pairs.extend((0..end).rev().map(|k| (old.len() - 1 - k, new.len() - 1 - k, 1.0)));
    pairs
}

/// Pairs `(new, old)` of the sections of one work. The slug alone is not enough: the pipeline numbers
/// equal titles in document order (`letter`, `letter-2`, `letter-3`), so a new letter in the middle
/// shifts the slugs behind it. Sections that share at least half of the text of one of them go first:
/// those with the same slug, then the ones with the most shared text. Sections corrected throughout
/// follow by the similarity of their words, the rest by slug alone, then by alias.
fn pair_sections(old: &[Section], new: &[Section], old_blocks: &HashMap<i64, Vec<Block>>, new_blocks: &HashMap<i64, Vec<Block>>, aliases: &[(String, String)]) -> Vec<(i64, i64)> {
    let sizes = |s: &Section, blocks: &HashMap<i64, Vec<Block>>| -> HashMap<[u8; 32], (usize, usize)> {
        let mut out: HashMap<[u8; 32], (usize, usize)> = HashMap::new();
        for b in blocks.get(&s.id).into_iter().flatten() {
            let e = out.entry(b.hash).or_insert((0, b.text.len() + 1));
            e.0 += 1;
        }
        out
    };
    let total = |m: &HashMap<[u8; 32], (usize, usize)>| m.values().map(|(n, len)| n * len).sum::<usize>();
    let (os, ns): (Vec<_>, Vec<_>) = (old.iter().map(|s| sizes(s, old_blocks)).collect(), new.iter().map(|s| sizes(s, new_blocks)).collect());
    let mut home: HashMap<[u8; 32], Vec<usize>> = HashMap::new();
    for (i, m) in os.iter().enumerate() {
        for h in m.keys() {
            home.entry(*h).or_default().push(i);
        }
    }
    // (same slug, shared text, distance in the order, new, old)
    let mut found: Vec<(bool, usize, usize, usize, usize)> = Vec::new();
    for (n, m) in ns.iter().enumerate() {
        let mut shared: HashMap<usize, usize> = HashMap::new();
        for (h, (count, len)) in m {
            for &o in home.get(h).into_iter().flatten() {
                *shared.entry(o).or_default() += count.min(&os[o][h].0) * len;
            }
        }
        for (o, text) in shared {
            if 2 * text >= total(m).min(total(&os[o])) {
                found.push((old[o].slug == new[n].slug, text, o.abs_diff(n), n, o));
            }
        }
    }
    found.sort_unstable_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)).then(a.2.cmp(&b.2)).then((a.3, a.4).cmp(&(b.3, b.4))));
    let mut to_old: Vec<Option<usize>> = vec![None; new.len()];
    let mut taken = vec![false; old.len()];
    for (_, _, _, n, o) in found {
        if to_old[n].is_none() && !taken[o] {
            to_old[n] = Some(o);
            taken[o] = true;
        }
    }
    // Nearly every paragraph corrected: no shared text is left, but the words still tell the sections
    // of a numbered family apart.
    let all_words = |s: &Section, blocks: &HashMap<i64, Vec<Block>>| {
        let mut w: Vec<String> = blocks.get(&s.id).into_iter().flatten().flat_map(|b| words(&b.text)).collect();
        w.sort_unstable();
        w
    };
    let left_old: Vec<(usize, Vec<String>)> = (0..old.len()).filter(|&o| !taken[o]).map(|o| (o, all_words(&old[o], old_blocks))).filter(|(_, w)| !w.is_empty()).collect();
    let left_new: Vec<(usize, Vec<String>)> = (0..new.len()).filter(|&n| to_old[n].is_none()).map(|n| (n, all_words(&new[n], new_blocks))).filter(|(_, w)| !w.is_empty()).collect();
    let mut alike: Vec<(f64, bool, usize, usize)> = Vec::new();
    for (n, a) in &left_new {
        for (o, b) in &left_old {
            let sim = similarity(a, b);
            if sim >= SIMILAR {
                alike.push((sim, old[*o].slug == new[*n].slug, *n, *o));
            }
        }
    }
    alike.sort_unstable_by(|a, b| b.0.total_cmp(&a.0).then(b.1.cmp(&a.1)).then((a.2, a.3).cmp(&(b.2, b.3))));
    for (_, _, n, o) in alike {
        if to_old[n].is_none() && !taken[o] {
            to_old[n] = Some(o);
            taken[o] = true;
        }
    }
    let mut pair = |n: usize, o: usize| {
        if to_old[n].is_none() && !taken[o] {
            to_old[n] = Some(o);
            taken[o] = true;
        }
    };
    let by_slug: HashMap<&str, usize> = old.iter().enumerate().map(|(i, s)| (s.slug.as_str(), i)).collect();
    for (n, s) in new.iter().enumerate() {
        if let Some(&o) = by_slug.get(s.slug.as_str()) {
            pair(n, o);
        }
    }
    for (n, s) in new.iter().enumerate() {
        for (from, _) in aliases.iter().filter(|(_, to)| *to == s.slug) {
            if let Some(&o) = by_slug.get(from.as_str()) {
                pair(n, o);
            }
        }
    }
    to_old.into_iter().enumerate().filter_map(|(n, o)| o.map(|o| (new[n].id, old[o].id))).collect()
}

/// Shorter paragraphs ("Amen.", a heading) are not looked for in other sections.
const MOVED_MIN_CHARS: usize = 40;

/// Pipeline id → id of the package.
#[derive(Default)]
struct Maps {
    works: HashMap<i64, i64>,
    sections: HashMap<i64, i64>,
    blocks: HashMap<i64, i64>,
}

/// Ids after the highest one any package has used, so a freed id never comes back.
#[derive(Clone, Copy)]
struct Next {
    work: i64,
    section: i64,
    block: i64,
}

const NEXT_KEYS: [&str; 3] = ["studio_next_work_id", "studio_next_section_id", "studio_next_block_id"];

fn next_ids(prev: &Connection) -> Res<Next> {
    let next = |key: &str, table: &str| -> Res<i64> {
        let max: i64 = prev.query_row(&format!("SELECT ifnull(max(id), 0) + 1 FROM {table}"), [], |r| r.get(0)).map_err(sql)?;
        let kept: i64 = prev.query_row("SELECT ifnull(max(CAST(value AS INTEGER)), 0) FROM meta WHERE key = ?1", [key], |r| r.get(0)).map_err(sql)?;
        Ok(max.max(kept))
    };
    Ok(Next { work: next(NEXT_KEYS[0], "work")?, section: next(NEXT_KEYS[1], "section")?, block: next(NEXT_KEYS[2], "block")? })
}

fn take(next: &mut i64) -> i64 {
    *next += 1;
    *next - 1
}

fn map_ids(old: &Library, new: &Library, next: &mut Next) -> (Maps, Report) {
    let mut maps = Maps::default();
    let mut rep = Report::default();
    let old_works: HashMap<(&str, &str), i64> = old.works.iter().map(|w| ((w.slug.as_str(), w.lang.as_str()), w.id)).collect();
    let none_s: Vec<Section> = Vec::new();
    let none_b: Vec<Block> = Vec::new();
    for w in &new.works {
        let sections = new.sections.get(&w.id).unwrap_or(&none_s);
        let Some(&old_id) = old_works.get(&(w.slug.as_str(), w.lang.as_str())) else {
            maps.works.insert(w.id, take(&mut next.work));
            rep.works.1 += 1;
            for s in sections {
                maps.sections.insert(s.id, take(&mut next.section));
                rep.sections.1 += 1;
                for b in new.blocks.get(&s.id).unwrap_or(&none_b) {
                    maps.blocks.insert(b.id, take(&mut next.block));
                    rep.blocks.1 += 1;
                }
            }
            continue;
        };
        maps.works.insert(w.id, old_id);
        rep.works.0 += 1;
        let old_sections = old.sections.get(&old_id).unwrap_or(&none_s);
        let aliases = new.aliases.get(&w.id).map_or(&[][..], Vec::as_slice);
        let mut used: HashSet<i64> = HashSet::new();
        for (n, o) in pair_sections(old_sections, sections, &old.blocks, &new.blocks, aliases) {
            maps.sections.insert(n, o);
            rep.sections.0 += 1;
            let (ob, nb) = (old.blocks.get(&o).unwrap_or(&none_b), new.blocks.get(&n).unwrap_or(&none_b));
            for (a, b, same) in align(ob, nb) {
                maps.blocks.insert(nb[b].id, ob[a].id);
                used.insert(ob[a].id);
                rep.blocks.0 += 1;
                rep.reworded += usize::from(ob[a].hash != nb[b].hash);
                if same < SURE {
                    rep.weak.push(ob[a].id);
                }
            }
        }
        // Paragraphs that moved to another section: long enough to be recognised, and their content
        // exists once in the whole work on both sides.
        let once = |sections: &[Section], blocks: &HashMap<i64, Vec<Block>>| -> HashMap<[u8; 32], Option<i64>> {
            let mut out: HashMap<[u8; 32], Option<i64>> = HashMap::new();
            for b in sections.iter().flat_map(|s| blocks.get(&s.id).into_iter().flatten()).filter(|b| b.text.chars().count() >= MOVED_MIN_CHARS) {
                out.entry(b.hash).and_modify(|e| *e = None).or_insert(Some(b.id));
            }
            out
        };
        let (was, is) = (once(old_sections, &old.blocks), once(sections, &new.blocks));
        for b in sections.iter().flat_map(|s| new.blocks.get(&s.id).unwrap_or(&none_b)) {
            if maps.blocks.contains_key(&b.id) {
                continue;
            }
            let moved = is.get(&b.hash).copied().flatten().and_then(|_| was.get(&b.hash).copied().flatten()).filter(|id| !used.contains(id));
            let id = match moved {
                Some(id) => {
                    used.insert(id);
                    rep.blocks.0 += 1;
                    id
                }
                None => {
                    rep.blocks.1 += 1;
                    take(&mut next.block)
                }
            };
            maps.blocks.insert(b.id, id);
        }
        for s in sections {
            maps.sections.entry(s.id).or_insert_with(|| {
                rep.sections.1 += 1;
                take(&mut next.section)
            });
        }
    }
    let total = |l: &Library| (l.works.len(), l.sections.values().map(Vec::len).sum::<usize>(), l.blocks.values().map(Vec::len).sum::<usize>());
    let (w, s, b) = total(old);
    rep.works.2 = w - rep.works.0;
    rep.sections.2 = s - rep.sections.0;
    rep.blocks.2 = b - rep.blocks.0;
    let known: HashSet<i64> = old.blocks.values().flatten().map(|b| b.id).collect();
    rep.renumbered = maps.blocks.iter().filter(|(a, b)| a != b && known.contains(b)).count();
    (maps, rep)
}

fn load_map(c: &Connection, table: &str, map: &HashMap<i64, i64>) -> Res<()> {
    c.execute_batch(&format!("CREATE TEMP TABLE {table} (a INTEGER PRIMARY KEY, b INTEGER NOT NULL UNIQUE);")).map_err(sql)?;
    let mut ins = c.prepare(&format!("INSERT INTO {table} VALUES (?1, ?2)")).map_err(sql)?;
    for (a, b) in map {
        ins.execute(params![a, b]).map_err(|e| format!("{table}: {a} → {b}: {e}"))?;
    }
    Ok(())
}

fn count(c: &Connection, q: &str) -> Res<i64> {
    c.query_row(q, [], |r| r.get(0)).map_err(sql)
}

/// Writes the ids into the plaintext copy of `library.db`.
fn renumber_library(c: &mut Connection, maps: &Maps, next: Next) -> Res<()> {
    c.execute_batch("PRAGMA foreign_keys = OFF;").map_err(sql)?;
    let tx = c.transaction().map_err(sql)?;
    load_map(&tx, "m_work", &maps.works)?;
    load_map(&tx, "m_section", &maps.sections)?;
    load_map(&tx, "m_block", &maps.blocks)?;
    // Through negative numbers: old and new ids overlap, and the keys are unique at every row.
    tx.execute_batch(
        "UPDATE work SET id = -(SELECT b FROM m_work WHERE a = work.id);
         UPDATE work SET id = -id;
         UPDATE section SET id = -(SELECT b FROM m_section WHERE a = section.id),
                            work_id = -(SELECT b FROM m_work WHERE a = section.work_id),
                            parent_id = -(SELECT b FROM m_section WHERE a = section.parent_id);
         UPDATE section SET id = -id, work_id = -work_id, parent_id = -parent_id;
         UPDATE block SET id = -(SELECT b FROM m_block WHERE a = block.id),
                          section_id = -(SELECT b FROM m_section WHERE a = block.section_id);
         UPDATE block SET id = -id, section_id = -section_id;
         UPDATE footnote SET block_id = -(SELECT b FROM m_block WHERE a = footnote.block_id);
         UPDATE footnote SET block_id = -block_id;
         UPDATE ref SET work_id = (SELECT b FROM m_work WHERE a = ref.work_id);
         UPDATE ref SET host_id = (SELECT b FROM m_block WHERE a = ref.host_id) WHERE host_kind = 'block';
         UPDATE glossary SET work_id = -(SELECT b FROM m_work WHERE a = glossary.work_id);
         UPDATE glossary SET work_id = -work_id;
         UPDATE slug_alias SET work_id = -(SELECT b FROM m_work WHERE a = slug_alias.work_id);
         UPDATE slug_alias SET work_id = -work_id;",
    )
    .map_err(sql)?;
    for (key, value) in NEXT_KEYS.iter().zip([next.work, next.section, next.block]) {
        tx.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![key, value.to_string()]).map_err(sql)?;
    }
    for (what, q) in [
        ("sections without work", "SELECT count(*) FROM section WHERE work_id NOT IN (SELECT id FROM work)"),
        ("sections without parent", "SELECT count(*) FROM section WHERE parent_id IS NOT NULL AND parent_id NOT IN (SELECT id FROM section)"),
        ("blocks without section", "SELECT count(*) FROM block WHERE section_id NOT IN (SELECT id FROM section)"),
        ("footnotes without block", "SELECT count(*) FROM footnote WHERE block_id NOT IN (SELECT id FROM block)"),
        ("references without work", "SELECT count(*) FROM ref WHERE work_id NOT IN (SELECT id FROM work)"),
        ("references without block", "SELECT count(*) FROM ref WHERE host_kind = 'block' AND host_id NOT IN (SELECT id FROM block)"),
        ("glossaries without work", "SELECT count(*) FROM glossary WHERE work_id NOT IN (SELECT id FROM work)"),
        ("ids of 0 or less", "SELECT (SELECT count(*) FROM work WHERE id < 1) + (SELECT count(*) FROM section WHERE id < 1) + (SELECT count(*) FROM block WHERE id < 1)"),
    ] {
        let n = count(&tx, q)?;
        if n != 0 {
            return Err(format!("library.db after renumbering: {n} {what}"));
        }
    }
    // The app's word indexes are contentless FTS5 tables keyed by the pipeline's block ids. Studio
    // has its own (`work_fts` in studio.szdb), so they stay out of the package.
    let names: Vec<String> = {
        let mut q = tx.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'fts_library_%' AND sql LIKE 'CREATE VIRTUAL%'").map_err(sql)?;
        let rows = q.query_map([], |r| r.get(0)).map_err(sql)?;
        rows.collect::<Result<_, _>>().map_err(sql)?
    };
    for n in names {
        // The vocabulary table reads the index it belongs to: it goes first.
        if !n.ends_with("_vocab") {
            tx.execute_batch(&format!("DROP TABLE IF EXISTS \"{n}_vocab\"; DROP TABLE \"{n}\";")).map_err(|e| format!("{n}: {e}"))?;
        }
    }
    tx.execute_batch("DROP TABLE m_work; DROP TABLE m_section; DROP TABLE m_block;").map_err(sql)?;
    tx.commit().map_err(sql)
}

/// Writes the block ids into the plaintext copy of `semantic.db`: `doc_refs` holds a block id for a
/// paragraph and a verse number for a verse, `doc_langs` says which.
fn renumber_semantic(c: &Connection, blocks: &HashMap<i64, i64>) -> Res<usize> {
    let part = |name: &str| -> Res<Vec<(i64, Vec<u8>)>> {
        let mut q = c.prepare("SELECT ordinal, data FROM part WHERE name = ?1 ORDER BY ordinal").map_err(sql)?;
        let rows = q.query_map([name], |r| Ok((r.get(0)?, r.get(1)?))).map_err(sql)?;
        rows.collect::<Result<_, _>>().map_err(sql)
    };
    let langs: Vec<u8> = part("doc_langs")?.into_iter().flat_map(|p| p.1).collect();
    let refs = part("doc_refs")?;
    if refs.iter().map(|p| p.1.len()).sum::<usize>() != langs.len() * 4 || refs.iter().any(|p| p.1.len() % 4 != 0) {
        return Err("semantic.db: doc_refs and doc_langs do not match".into());
    }
    let (mut doc, mut mapped) = (0, 0);
    for (ordinal, mut data) in refs {
        for cell in data.chunks_exact_mut(4) {
            if langs[doc] < VERSE_LANG {
                let id = i64::from(i32::from_le_bytes([cell[0], cell[1], cell[2], cell[3]]));
                let to = blocks.get(&id).ok_or_else(|| format!("semantic.db: block {id} is not in library.db"))?;
                cell.copy_from_slice(&i32::try_from(*to).map_err(|_| "semantic.db: block id too large")?.to_le_bytes());
                mapped += 1;
            }
            doc += 1;
        }
        c.execute("UPDATE part SET data = ?2 WHERE name = 'doc_refs' AND ordinal = ?1", params![ordinal, data]).map_err(sql)?;
    }
    Ok(mapped)
}

const TEMP_PREFIX: &str = "studio-pack-";

/// Deletes the plaintext folders of runs that were killed (older than an hour: another run may be busy).
fn remove_leftovers(temp: &Path) {
    let hour = std::time::Duration::from_secs(3600);
    for e in fs::read_dir(temp).into_iter().flatten().flatten() {
        let name = e.file_name();
        let ours = name.to_str().and_then(|n| n.strip_prefix(TEMP_PREFIX)).is_some_and(|n| n.len() == 16 && n.bytes().all(|b| b.is_ascii_hexdigit()));
        let old = e.metadata().is_ok_and(|m| m.is_dir() && m.modified().is_ok_and(|t| t.elapsed().is_ok_and(|a| a > hour)));
        if ours && old {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

/// Copies the pipeline output `from` with the ids of the previous package `prev_library`
/// (`library.szdb` and its key).
pub fn stage(from: &Path, prev_library: &Path, prev_key: &[u8; 32]) -> Res<Staged> {
    let prev = Connection::open_with_flags(prev_library, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(sql)?;
    prev.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(prev_key))).map_err(sql)?;
    let old = read_library(&prev).map_err(|e| format!("{}: {e}", prev_library.display()))?;
    let mut next = next_ids(&prev)?;
    drop(prev);

    remove_leftovers(&std::env::temp_dir());
    for f in ["library.db-wal", "semantic.db-wal"] {
        if fs::metadata(from.join(f)).is_ok_and(|m| m.len() > 0) {
            return Err(format!("{f} holds changes that are not in the database file yet: close the program that writes it"));
        }
    }
    let mut name = [0u8; 8];
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut name);
    let dir = std::env::temp_dir().join(format!("{TEMP_PREFIX}{}", hex::encode(name)));
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut staged = Staged { dir, report: Report::default() };
    for e in fs::read_dir(from).map_err(|e| e.to_string())?.flatten() {
        let (path, file) = (e.path(), e.file_name());
        let to = staged.dir.join(&file);
        match file.to_str() {
            Some("library.db" | "semantic.db") => {
                fs::copy(&path, &to).map_err(|e| format!("{}: {e}", path.display()))?;
                #[cfg(unix)]
                fs::set_permissions(&to, std::os::unix::fs::PermissionsExt::from_mode(0o600)).map_err(|e| e.to_string())?;
            }
            Some(f) if f.ends_with(".db") => {
                let path = path.canonicalize().map_err(|e| e.to_string())?;
                #[cfg(unix)]
                std::os::unix::fs::symlink(&path, &to).map_err(|e| e.to_string())?;
                #[cfg(not(unix))]
                fs::copy(&path, &to).map(|_| ()).map_err(|e| e.to_string())?;
            }
            _ => {}
        }
    }
    let mut lib = Connection::open(staged.dir.join("library.db")).map_err(sql)?;
    let new = read_library(&lib)?;
    let (maps, report) = map_ids(&old, &new, &mut next);
    renumber_library(&mut lib, &maps, next)?;
    let same = check(&old, &read_library(&lib)?)?;
    if same != report.blocks.0 - report.reworded {
        return Err(format!("{same} paragraphs have their id and content as before, expected {}", report.blocks.0 - report.reworded));
    }
    drop(lib);
    let semantic = staged.dir.join("semantic.db");
    if semantic.exists() {
        renumber_semantic(&Connection::open(&semantic).map_err(sql)?, &maps.blocks)?;
    }
    staged.report = report;
    Ok(staged)
}

/// The rule the user's data relies on, checked on the written file: a paragraph id of the previous
/// package never names a paragraph of another work, and a work id never another work. Returns how many
/// paragraphs have the same id and the same content in both.
fn check(old: &Library, new: &Library) -> Res<usize> {
    let homes = |l: &Library| -> HashMap<i64, (String, String)> {
        let mut out = HashMap::new();
        for w in &l.works {
            for b in l.sections.get(&w.id).into_iter().flatten().flat_map(|s| l.blocks.get(&s.id).into_iter().flatten()) {
                out.insert(b.id, (w.slug.clone(), w.lang.clone()));
            }
        }
        out
    };
    let works: HashMap<i64, (&str, &str)> = old.works.iter().map(|w| (w.id, (w.slug.as_str(), w.lang.as_str()))).collect();
    if let Some(w) = new.works.iter().find(|w| works.get(&w.id).is_some_and(|o| *o != (w.slug.as_str(), w.lang.as_str()))) {
        return Err(format!("work id {} names another work than before ({}, {})", w.id, w.slug, w.lang));
    }
    let (a, b) = (homes(old), homes(new));
    if let Some((id, home)) = b.iter().find(|(id, home)| a.get(id).is_some_and(|o| o != *home)) {
        return Err(format!("block id {id} names a paragraph of another work than before ({}, {})", home.0, home.1));
    }
    let content = |l: &Library| -> HashMap<i64, [u8; 32]> { l.blocks.values().flatten().map(|b| (b.id, b.hash)).collect() };
    let before = content(old);
    Ok(content(new).iter().filter(|(id, hash)| before.get(id) == Some(*hash)).count())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCHEMA: &str = "
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE work (id INTEGER PRIMARY KEY, slug TEXT NOT NULL, lang TEXT NOT NULL);
        CREATE TABLE section (id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, parent_id INTEGER, ordinal INTEGER NOT NULL, slug TEXT NOT NULL, UNIQUE (work_id, slug));
        CREATE TABLE block (id INTEGER PRIMARY KEY, section_id INTEGER NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL, json TEXT NOT NULL, UNIQUE (section_id, ordinal));
        CREATE TABLE footnote (id INTEGER PRIMARY KEY, block_id INTEGER NOT NULL, ordinal INTEGER NOT NULL, json TEXT NOT NULL, UNIQUE (block_id, ordinal));
        CREATE TABLE ref (id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, host_kind TEXT NOT NULL, host_id INTEGER NOT NULL);
        CREATE TABLE glossary (work_id INTEGER NOT NULL, key TEXT NOT NULL, PRIMARY KEY (work_id, key));
        CREATE TABLE slug_alias (work_id INTEGER NOT NULL, old_slug TEXT NOT NULL, new_slug TEXT NOT NULL, build_id TEXT NOT NULL, PRIMARY KEY (work_id, old_slug, build_id));
        CREATE VIRTUAL TABLE fts_library_de USING fts5(text, content='');";

    type Work<'a> = (&'a str, &'a [(&'a str, &'a [&'a str])]);

    /// A library as the pipeline numbers it: running ids in the order given.
    fn library(c: &Connection, works: &[Work]) {
        c.execute_batch(SCHEMA).unwrap();
        let (mut s, mut b) = (0, 0);
        for (w, (slug, sections)) in works.iter().enumerate() {
            let w = w as i64 + 1;
            c.execute("INSERT INTO work VALUES (?1, ?2, 'de')", params![w, slug]).unwrap();
            c.execute("INSERT INTO glossary VALUES (?1, 'k')", [w]).unwrap();
            let root = s + 1;
            for (i, (sslug, blocks)) in sections.iter().enumerate() {
                s += 1;
                c.execute("INSERT INTO section VALUES (?1, ?2, ?3, ?4, ?5)", params![s, w, (i > 0).then_some(root), i as i64, sslug]).unwrap();
                for (k, text) in blocks.iter().enumerate() {
                    b += 1;
                    c.execute("INSERT INTO block VALUES (?1, ?2, ?3, 'p', json_object('text', ?4))", params![b, s, k as i64, text]).unwrap();
                    c.execute("INSERT INTO footnote VALUES (?1, ?1, 1, json_object('text', 'note on ' || ?2))", params![b, text]).unwrap();
                    c.execute("INSERT INTO ref VALUES (?1, ?2, 'block', ?1), (?1 + 1000, ?2, 'footnote', ?1)", params![b, w]).unwrap();
                }
            }
        }
    }

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("studio-ids-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    const KEY: [u8; 32] = [3; 32];

    /// Previous package from `old`, pipeline output from `new`, staged.
    fn staged(name: &str, old: &[Work], new: &[Work], prepare: impl Fn(&Connection, &Connection)) -> (Staged, Connection, Connection, PathBuf) {
        let d = dir(name);
        let prev = Connection::open(d.join("library.szdb")).unwrap();
        prev.execute_batch(&format!("PRAGMA key = \"{}\";", sqlcipher_key_literal(&KEY))).unwrap();
        library(&prev, old);
        let from = d.join("out");
        fs::create_dir_all(&from).unwrap();
        let lib = Connection::open(from.join("library.db")).unwrap();
        library(&lib, new);
        prepare(&prev, &lib);
        let s = stage(&from, &d.join("library.szdb"), &KEY).unwrap();
        let out = Connection::open(s.dir.join("library.db")).unwrap();
        (s, prev, out, d)
    }

    fn block_id(c: &Connection, text: &str) -> i64 {
        c.query_row("SELECT id FROM block WHERE json_extract(json, '$.text') = ?1", [text], |r| r.get(0)).unwrap()
    }

    #[test]
    fn a_new_work_in_the_middle_moves_no_old_id() {
        let a: Work = ("a", &[("one", &["alpha one", "alpha two"]), ("two", &["alpha three"])]);
        let m: Work = ("m", &[("one", &["mu one", "mu two", "mu three"])]);
        let z: Work = ("z", &[("one", &["zeta one"]), ("two", &["zeta two", "zeta three"])]);
        let (s, prev, out, d) = staged("middle", &[a, z], &[a, m, z], |_, _| {});
        for t in ["alpha one", "alpha two", "alpha three", "zeta one", "zeta two", "zeta three"] {
            assert_eq!(block_id(&out, t), block_id(&prev, t), "{t}");
        }
        let work = |c: &Connection, slug: &str| c.query_row("SELECT id FROM work WHERE slug = ?1", [slug], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((work(&out, "a"), work(&out, "z"), work(&out, "m")), (1, 2, 3));
        assert_eq!([block_id(&out, "mu one"), block_id(&out, "mu two"), block_id(&out, "mu three")], [7, 8, 9]);
        assert_eq!(s.report, Report { works: (2, 1, 0), sections: (4, 1, 0), blocks: (6, 3, 0), reworded: 0, renumbered: 3, weak: vec![] });
        // Everything that points to a paragraph or work moved with it.
        let wrong: i64 = count(
            &out,
            "SELECT count(*) FROM footnote f JOIN block b ON b.id = f.block_id WHERE json_extract(f.json, '$.text') <> 'note on ' || json_extract(b.json, '$.text')",
        )
        .unwrap();
        assert_eq!(wrong, 0);
        let wrong = count(&out, "SELECT count(*) FROM ref r JOIN block b ON b.id = r.host_id JOIN section s ON s.id = b.section_id WHERE r.host_kind = 'block' AND r.work_id <> s.work_id").unwrap();
        assert_eq!(wrong, 0);
        // References of footnotes keep the footnote's id.
        assert_eq!(count(&out, "SELECT count(*) FROM ref r JOIN footnote f ON f.id = r.host_id WHERE r.host_kind = 'footnote' AND r.id = f.id + 1000").unwrap(), 9);
        assert_eq!(count(&out, "SELECT count(*) FROM section s JOIN section p ON p.id = s.parent_id WHERE p.work_id <> s.work_id").unwrap(), 0);
        assert_eq!(count(&out, "SELECT count(*) FROM sqlite_master WHERE name LIKE 'fts_library%'").unwrap(), 0);
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn changed_paragraphs_keep_their_id_and_new_ones_get_a_fresh_one() {
        let old: Work = ("a", &[("one", &["first paragraph stays", "the second paragraph has a tpyo in it", "third stays"]), ("two", &["moves away from here, a sentence long enough", "stays in two"])]);
        let new: Work = ("a", &[("one", &["first paragraph stays", "entirely fresh words", "the second paragraph has a typo in it", "third stays"]), ("two", &["stays in two"]), ("three", &["moves away from here, a sentence long enough"])]);
        let (s, prev, out, d) = staged("changed", &[old], &[new], |_, _| {});
        assert_eq!(block_id(&out, "the second paragraph has a typo in it"), block_id(&prev, "the second paragraph has a tpyo in it"));
        for t in ["first paragraph stays", "third stays", "stays in two", "moves away from here, a sentence long enough"] {
            assert_eq!(block_id(&out, t), block_id(&prev, t), "{t}");
        }
        assert_eq!(block_id(&out, "entirely fresh words"), 6);
        assert_eq!((s.report.blocks, s.report.reworded, s.report.sections), ((5, 1, 0), 1, (2, 1, 0)));
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn a_new_letter_in_the_middle_does_not_shift_the_numbered_ones() {
        let texts: Vec<String> = (1..=5).map(|i| format!("letter number {i} speaks about matter {i} and nothing else {i}")).collect();
        let t = |i: usize| -> &str { &texts[i - 1] };
        let (l1, l2, l3, l4) = ([t(1), "Farewell."], [t(2), "Farewell."], [t(3), "Farewell."], [t(4), "Farewell."]);
        let fresh = [t(5), "Farewell."];
        let old: &[(&str, &[&str])] = &[("letter", &l1), ("letter-2", &l2), ("letter-3", &l3), ("letter-4", &l4)];
        let new: &[(&str, &[&str])] = &[("letter", &l1), ("letter-2", &l2), ("letter-3", &fresh), ("letter-4", &l3), ("letter-5", &l4)];
        let (s, prev, out, d) = staged("letters", &[("a", old)], &[("a", new)], |_, _| {});
        for i in 1..=4 {
            assert_eq!(block_id(&out, t(i)), block_id(&prev, t(i)), "letter {i}");
        }
        assert_eq!(count(&out, "SELECT id FROM section WHERE slug = 'letter-4'").unwrap(), 3);
        assert_eq!((s.report.sections, s.report.blocks), ((4, 1, 0), (8, 2, 0)));
        assert_eq!(block_id(&out, t(5)), 9);
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn a_new_letter_in_a_corrected_family_does_not_shift_it() {
        let text = |i: usize, end: &str| format!("letter{i} speaks{i} about{i} matter{i} and nothing else {end}");
        let was: Vec<String> = (1..=4).map(|i| text(i, "then")).collect();
        let now: Vec<String> = (1..=4).map(|i| text(i, "now")).collect();
        let fresh = "something entirely different arrives with this one".to_string();
        let one = |s: &String| -> Vec<String> { vec![s.clone()] };
        let (o, n): (Vec<_>, Vec<_>) = (was.iter().map(one).collect(), [&now[0], &now[1], &fresh, &now[2], &now[3]].map(one).into_iter().collect());
        let refs = |v: &[Vec<String>]| -> Vec<Vec<&'static str>> { v.iter().map(|b| b.iter().map(|t| &*t.clone().leak()).collect()).collect() };
        let (o, n) = (refs(&o), refs(&n));
        let slugs = ["letter", "letter-2", "letter-3", "letter-4", "letter-5"];
        let old: Vec<(&str, &[&str])> = o.iter().enumerate().map(|(i, b)| (slugs[i], &b[..])).collect();
        let new: Vec<(&str, &[&str])> = n.iter().enumerate().map(|(i, b)| (slugs[i], &b[..])).collect();
        let (s, prev, out, d) = staged("corrected", &[("a", &old)], &[("a", &new)], |_, _| {});
        for i in 0..4 {
            assert_eq!(block_id(&out, &now[i]), block_id(&prev, &was[i]), "letter {i}");
        }
        assert_eq!((s.report.sections, s.report.blocks), ((4, 1, 0), (4, 1, 0)));
        let _ = fs::remove_dir_all(d);
    }

    /// Long paragraphs of one author share half of their words: the removed one must not hand its id on.
    #[test]
    fn a_removed_paragraph_gives_its_id_to_nobody() {
        let common = "and the word of God that is in the scripture for all of us";
        let a = format!("{common} alpha beta gamma delta epsilon zeta eta theta iota kappa");
        let b = format!("{common} one two three four five six seven eight nine ten");
        let c = format!("{common} red green blue black white brown pink grey gold lime");
        let (b2, c2) = (b.replace("ten", "zehn"), c.replace("lime", "teal"));
        let (s, prev, out, d) = staged("removed", &[("a", &[("one", &[&a, &b, &c])])], &[("a", &[("one", &[&b2, &c2])])], |_, _| {});
        assert_eq!((block_id(&out, &b2), block_id(&out, &c2)), (block_id(&prev, &b), block_id(&prev, &c)));
        assert_eq!((s.report.blocks, s.report.reworded, s.report.weak.len()), ((2, 0, 1), 2, 0));
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn position_and_file_of_a_paragraph_are_not_its_content() {
        let j = |file: &str, note: &str, end: i32| format!(r#"{{"text":"t","source":"{file}","marks":[{{"kind":"fn","start":0,"end":{end},"footnoteId":"{note}"}}]}}"#);
        let h = |j: String| content_hash("p", &j).unwrap();
        assert_eq!(h(j("a.tex", "w.de#s/b1/fn1", 1)), h(j("b.tex", "w.de#s/b2/fn1", 1)));
        assert_ne!(h(j("a.tex", "w.de#s/b1/fn1", 1)), h(j("a.tex", "w.de#s/b1/fn1", 0)));
        assert_ne!(content_hash("p", r#"{"text":"t"}"#), content_hash("h", r#"{"text":"t"}"#));
    }

    #[test]
    fn short_texts_are_not_taken_for_moved_ones() {
        let old: Work = ("a", &[("one", &["alpha alpha", "Amen."]), ("two", &["beta beta"])]);
        let new: Work = ("a", &[("one", &["alpha alpha"]), ("two", &["beta beta", "Amen."])]);
        let (s, _, out, d) = staged("amen", &[old], &[new], |_, _| {});
        assert_eq!(block_id(&out, "Amen."), 4);
        assert_eq!(s.report.blocks, (2, 1, 1));
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn a_renamed_section_is_found_through_its_alias() {
        let old: Work = ("a", &[("alt", &["alpha"]), ("b", &["beta"])]);
        let new: Work = ("a", &[("neu", &["alpha"]), ("b", &["beta"])]);
        let (s, _, out, d) = staged("alias", &[old], &[new], |_, lib| {
            lib.execute("INSERT INTO slug_alias VALUES (1, 'alt', 'neu', 'x')", []).unwrap();
        });
        assert_eq!(count(&out, "SELECT id FROM section WHERE slug = 'neu'").unwrap(), 1);
        assert_eq!(s.report.sections, (2, 0, 0));
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn a_freed_id_is_never_given_again() {
        let long: Work = ("a", &[("one", &["alpha", "beta", "gamma"])]);
        let short: Work = ("a", &[("one", &["alpha", "beta"])]);
        let again: Work = ("a", &[("one", &["alpha", "beta", "something else"])]);
        let (_s, _, out, d) = staged("freed", &[long], &[short], |_, _| {});
        assert_eq!(out.query_row("SELECT value FROM meta WHERE key = 'studio_next_block_id'", [], |r| r.get::<_, String>(0)).unwrap(), "4");
        let (_s2, _, out, d2) = staged("freed2", &[short], &[again], |prev, _| {
            prev.execute("INSERT INTO meta VALUES ('studio_next_block_id', '4')", []).unwrap();
        });
        assert_eq!(block_id(&out, "something else"), 4);
        let _ = (fs::remove_dir_all(d), fs::remove_dir_all(d2));
    }

    #[test]
    fn the_meaning_search_follows_the_blocks() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE part (name TEXT, ordinal INTEGER, data BLOB, PRIMARY KEY (name, ordinal));").unwrap();
        let le = |v: &[i32]| v.iter().flat_map(|n| n.to_le_bytes()).collect::<Vec<u8>>();
        c.execute("INSERT INTO part VALUES ('doc_langs', 0, ?1)", [vec![0u8, 1, VERSE_LANG]]).unwrap();
        c.execute("INSERT INTO part VALUES ('doc_refs', 0, ?1), ('doc_refs', 1, ?2)", params![le(&[1, 2]), le(&[2])]).unwrap();
        assert_eq!(renumber_semantic(&c, &HashMap::from([(1, 7), (2, 1)])).unwrap(), 2);
        let get = |o: i64| c.query_row("SELECT data FROM part WHERE name = 'doc_refs' AND ordinal = ?1", [o], |r| r.get::<_, Vec<u8>>(0)).unwrap();
        assert_eq!((get(0), get(1)), (le(&[7, 1]), le(&[2])));
        assert!(renumber_semantic(&c, &HashMap::from([(7, 1)])).unwrap_err().contains("block 1"));
    }
}
