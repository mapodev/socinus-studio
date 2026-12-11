//! EPUB 2/3 books: `META-INF/container.xml` → OPF package (metadata, manifest, spine), table of
//! contents from the EPUB 3 navigation document or the EPUB 2 NCX. Every spine document becomes
//! one section (its path is the section anchor); internal links become anchor links. Books with
//! DRM (encrypted content documents) are rejected; obfuscated fonts are irrelevant and ignored.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use super::xml::{self, Ev};
use crate::modules::markup::{collapse, plain_of};
use crate::modules::rich::{html_to_rich, Link};
use crate::modules::writer::{Meta, SectionEntry, Sink};
use crate::modules::{ModuleError, Result};

/// Largest single EPUB member read (bytes, uncompressed).
const MAX_MEMBER: u64 = 64 * 1024 * 1024;
const MAX_MEMBERS: usize = 20_000;

type Archive = zip::ZipArchive<File>;

fn archive(path: &Path) -> Result<Archive> {
    let a = zip::ZipArchive::new(File::open(path)?).map_err(|_| ModuleError::new("corrupt", "EPUB archive cannot be read"))?;
    if a.len() > MAX_MEMBERS {
        return Err(ModuleError::new("limit", "EPUB with too many files"));
    }
    Ok(a)
}

fn member(a: &mut Archive, name: &str) -> Result<Option<Vec<u8>>> {
    if a.index_for_name(name).is_some_and(|i| crate::modules::import::member_encrypted(a, i)) {
        return Err(ModuleError::new("encrypted", "EPUB protected by a password"));
    }
    let mut f = match a.by_name(name) {
        Ok(f) => f,
        Err(zip::result::ZipError::FileNotFound) => return Ok(None),
        Err(_) => return Err(ModuleError::new("corrupt", format!("EPUB member {name} damaged"))),
    };
    if f.size() > MAX_MEMBER {
        return Err(ModuleError::new("too-large", format!("EPUB member {name} too large")));
    }
    let mut out = Vec::with_capacity(f.size() as usize);
    f.by_ref().take(MAX_MEMBER).read_to_end(&mut out).map_err(|_| ModuleError::new("corrupt", format!("EPUB member {name} damaged")))?;
    Ok(Some(out))
}

/// Joins a relative href to the directory of `base` and normalises `.`/`..` (never above root).
pub fn resolve(base: &str, href: &str) -> String {
    let href = href.split('#').next().unwrap_or("");
    let href = percent_decode(href);
    let mut parts: Vec<&str> = if href.starts_with('/') { vec![] } else { base.rsplit_once('/').map(|(d, _)| d.split('/').collect()).unwrap_or_default() };
    for seg in href.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

pub(crate) fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    // Byte by byte: the two bytes after `%` may be part of a multi-byte character (`%aé`), so they
    // are never sliced out of the string (QA 0.4.0 R2-M1).
    let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(hi), Some(lo)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push(hi * 16 + lo);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

struct Package {
    meta: Meta,
    /// id → (href resolved, media type, properties)
    manifest: HashMap<String, (String, String, String)>,
    spine: Vec<String>,
    ncx_id: Option<String>,
}

fn package(a: &mut Archive) -> Result<Package> {
    let container = member(a, "META-INF/container.xml")?.ok_or_else(|| ModuleError::new("corrupt", "EPUB without META-INF/container.xml"))?;
    let mut opf_path = None;
    let mut p = xml::from_bytes(container);
    while let Some(ev) = p.next()? {
        if let Ev::Start { ref name, .. } | Ev::Empty { ref name, .. } = ev {
            if name == "rootfile" && ev.attr("media-type").is_none_or(|m| m.contains("oebps-package")) {
                opf_path = ev.attr("full-path").map(str::to_string);
                break;
            }
        }
    }
    let opf_path = opf_path.ok_or_else(|| ModuleError::new("corrupt", "EPUB without package document"))?;
    if let Some(enc) = member(a, "META-INF/encryption.xml")? {
        let text = String::from_utf8_lossy(&enc);
        // Font obfuscation (IDPF/Adobe) is harmless; any other algorithm means DRM.
        let drm = text.split("Algorithm=").skip(1).any(|rest| {
            let alg = rest.trim_start_matches(['"', '\'']).split(['"', '\'']).next().unwrap_or("");
            !(alg.contains("idpf.org/2008/embedding") || alg.contains("ns.adobe.com/pdf/enc#RC"))
        });
        if drm {
            return Err(ModuleError::new("encrypted", "EPUB protected by DRM"));
        }
    }
    let opf = member(a, &opf_path)?.ok_or_else(|| ModuleError::new("corrupt", "EPUB package document missing"))?;
    let mut p = xml::from_bytes(opf);
    let mut meta = Meta::default();
    let mut manifest = HashMap::new();
    let mut spine = Vec::new();
    let mut ncx_id = None;
    let mut in_meta = false;
    while let Some(ev) = p.next()? {
        match ev {
            Ev::Start { ref name, .. } if name == "metadata" => in_meta = true,
            Ev::End { ref name } if name == "metadata" => in_meta = false,
            Ev::Start { ref name, .. } if in_meta && ["title", "creator", "language", "rights", "description", "identifier", "publisher"].contains(&name.as_str()) => {
                let field = name.clone();
                let text = collapse(&plain_of(&p.text_until_end(&field)?));
                let slot = match field.as_str() {
                    "title" => &mut meta.title,
                    "creator" => &mut meta.author,
                    "language" => &mut meta.lang,
                    "rights" => &mut meta.license,
                    "description" => &mut meta.description,
                    _ => continue,
                };
                if slot.is_empty() {
                    *slot = text;
                } else if field == "creator" && slot.len() < 200 {
                    slot.push_str(", ");
                    slot.push_str(&text);
                }
            }
            Ev::Start { ref name, .. } | Ev::Empty { ref name, .. } if name == "item" => {
                if let (Some(id), Some(href)) = (ev.attr("id"), ev.attr("href")) {
                    manifest.insert(
                        id.to_string(),
                        (resolve(&opf_path, href), ev.attr("media-type").unwrap_or("").to_string(), ev.attr("properties").unwrap_or("").to_string()),
                    );
                }
            }
            Ev::Start { ref name, .. } if name == "spine" => ncx_id = ev.attr("toc").map(str::to_string),
            Ev::Start { ref name, .. } | Ev::Empty { ref name, .. } if name == "itemref" => {
                if ev.attr("linear") != Some("no") {
                    if let Some(id) = ev.attr("idref") {
                        spine.push(id.to_string());
                    }
                }
            }
            _ => {}
        }
    }
    if spine.is_empty() {
        return Err(ModuleError::new("empty", "EPUB without reading order"));
    }
    Ok(Package { meta, manifest, spine, ncx_id })
}

pub fn probe(path: &Path) -> Result<Meta> {
    let mut a = archive(path)?;
    Ok(package(&mut a)?.meta)
}

/// TOC entry: level (1-based), label, document path, fragment.
#[derive(Debug, Clone, PartialEq)]
pub struct TocItem {
    pub level: i64,
    pub title: String,
    pub doc: String,
    pub frag: Option<String>,
}

fn split_target(base: &str, href: &str) -> (String, Option<String>) {
    let frag = href.split_once('#').map(|(_, f)| percent_decode(f)).filter(|f| !f.is_empty());
    let doc = if href.starts_with('#') { base.to_string() } else { resolve(base, href) };
    (doc, frag)
}

/// EPUB 3 navigation document: `<nav epub:type="toc">` with nested `<ol><li><a>`.
pub fn nav_toc(bytes: Vec<u8>, nav_path: &str) -> Result<Vec<TocItem>> {
    let mut p = xml::from_bytes(bytes);
    let mut out = Vec::new();
    let mut in_toc = false;
    let mut nav_depth = 0usize;
    let mut ol_depth = 0i64;
    while let Some(ev) = p.next()? {
        match ev {
            Ev::Start { ref name, .. } if name == "nav" => {
                if in_toc {
                    nav_depth += 1;
                } else if ev.attr("type").is_some_and(|t| t.split_whitespace().any(|x| x == "toc")) {
                    in_toc = true;
                    nav_depth = 0;
                }
            }
            Ev::End { ref name } if name == "nav" && in_toc => {
                if nav_depth == 0 {
                    break;
                }
                nav_depth -= 1;
            }
            Ev::Start { ref name, .. } if in_toc && name == "ol" => ol_depth += 1,
            Ev::End { ref name } if in_toc && name == "ol" => ol_depth -= 1,
            Ev::Start { ref name, .. } if in_toc && (name == "a" || name == "span") => {
                let href = ev.attr("href").map(str::to_string);
                let label = collapse(&p.text_until_end(name)?);
                if let Some(h) = href {
                    if !label.is_empty() {
                        let (doc, frag) = split_target(nav_path, &h);
                        out.push(TocItem { level: ol_depth.max(1), title: label, doc, frag });
                    }
                }
            }
            _ => {}
        }
    }
    Ok(out)
}

/// EPUB 2 NCX: nested `navPoint` with `navLabel/text` and `content src`.
pub fn ncx_toc(bytes: Vec<u8>, ncx_path: &str) -> Result<Vec<TocItem>> {
    let mut p = xml::from_bytes(bytes);
    let mut out = Vec::new();
    let mut depth = 0i64;
    let mut label = String::new();
    while let Some(ev) = p.next()? {
        match ev {
            Ev::Start { ref name, .. } if name == "navPoint" => {
                depth += 1;
                label.clear();
            }
            Ev::End { ref name } if name == "navPoint" => depth -= 1,
            Ev::Start { ref name, .. } if name == "text" && depth > 0 => label = collapse(&p.text_until_end("text")?),
            Ev::Start { ref name, .. } | Ev::Empty { ref name, .. } if name == "content" && depth > 0 => {
                if let Some(src) = ev.attr("src") {
                    if !label.is_empty() {
                        let (doc, frag) = split_target(ncx_path, src);
                        out.push(TocItem { level: depth, title: std::mem::take(&mut label), doc, frag });
                    }
                }
            }
            _ => {}
        }
    }
    Ok(out)
}

fn toc_of(a: &mut Archive, pkg: &Package) -> Result<Vec<TocItem>> {
    if let Some((href, _, _)) = pkg.manifest.values().find(|(_, _, props)| props.split_whitespace().any(|p| p == "nav")) {
        if let Some(bytes) = member(a, href)? {
            let items = nav_toc(bytes, href)?;
            if !items.is_empty() {
                return Ok(items);
            }
        }
    }
    let ncx = pkg
        .ncx_id
        .as_ref()
        .and_then(|id| pkg.manifest.get(id))
        .or_else(|| pkg.manifest.values().find(|(_, mt, _)| mt == "application/x-dtbncx+xml"))
        .map(|(h, _, _)| h.clone());
    if let Some(href) = ncx {
        if let Some(bytes) = member(a, &href)? {
            return ncx_toc(bytes, &href);
        }
    }
    Ok(vec![])
}

pub fn read(path: &Path, sink: &mut dyn Sink) -> Result<()> {
    let mut a = archive(path)?;
    let pkg = package(&mut a)?;
    let toc = toc_of(&mut a, &pkg)?;
    let mut order: Vec<(i64, String)> = Vec::new();
    let mut section_of: HashMap<String, i64> = HashMap::new();
    let total = pkg.spine.len() as u64;
    // Title of each document: its first TOC entry (looked up once per document, not by scanning
    // the whole TOC for every document of the reading order).
    let mut toc_title: HashMap<&str, &str> = HashMap::new();
    for t in &toc {
        toc_title.entry(t.doc.as_str()).or_insert(t.title.as_str());
    }
    for (n, idref) in pkg.spine.iter().enumerate() {
        let Some((href, media, _)) = pkg.manifest.get(idref) else {
            sink.skip(1);
            continue;
        };
        if !(media.contains("html") || media.is_empty()) || section_of.contains_key(href) {
            continue;
        }
        let Some(bytes) = member(&mut a, href)? else {
            sink.skip(1);
            continue;
        };
        let html = crate::modules::sniff::decode_text(&bytes);
        let base = href.clone();
        let (body, truncated) = html_to_rich(&html, &move |h: &str| {
            let h = h.trim();
            if h.contains("://") || h.starts_with("mailto:") || h.is_empty() {
                return None;
            }
            let (doc, frag) = split_target(&base, h);
            Some(Link::Anchor(match frag {
                Some(f) => format!("{doc}#{f}"),
                None => doc,
            }))
        });
        if truncated {
            sink.truncated();
        }
        if body.is_empty() {
            continue;
        }
        let title = toc_title
            .get(href.as_str())
            .map(|t| t.to_string())
            .or_else(|| body.iter().find(|b| b.k.starts_with('h')).map(|b| collapse(&b.s.iter().map(|s| s.t.as_str()).collect::<String>())))
            .unwrap_or_else(|| format!("{}", n + 1));
        let id = sink.section(SectionEntry { level: 1, title: title.clone(), anchor: Some(href.clone()), page: None, body })?;
        order.push((id, title));
        section_of.insert(href.clone(), id);
        sink.progress(n as u64 + 1, total);
    }
    if section_of.is_empty() {
        return Err(ModuleError::new("empty", "EPUB without readable text"));
    }
    let mut listed = 0;
    for item in &toc {
        if let Some(&id) = section_of.get(&item.doc) {
            sink.toc(item.level, &item.title, id, item.frag.as_deref());
            listed += 1;
        }
    }
    if listed == 0 {
        for (id, title) in &order {
            sink.toc(1, title, *id, None);
        }
    }
    Ok(())
}
