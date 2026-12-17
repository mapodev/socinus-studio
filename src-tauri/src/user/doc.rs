//! Note documents: rich text as ProseMirror JSON (TipTap in the `notes` panel).
//!
//! Before saving, Rust sanitizes every document: nodes with a protected anchor (`attrs.anchor`,
//! work passage or Racovian NT, or a Bible anchor without edition) lose their content and text
//! attributes. Protected text therefore never reaches `user.db`, whatever the UI sends; it is
//! displayed via `user_resolve_quotes`. Free verses (Luther 1912, KJV …) stay embedded as text.
//!
//! Dispute dossiers (`dossierEmbed` nodes, ADR 0002) keep only their id and language; their text
//! is resolved through `commands::dossier::dossier_embeds` for display and export.

use serde_json::Value;

use super::{Anchor, Result, UserError};

/// Maximum size of a document (JSON).
pub const MAX_DOC_BYTES: usize = 2 * 1024 * 1024;
const MAX_DEPTH: usize = 64;

/// Attributes that could carry text and are removed for protected anchors.
const TEXT_ATTRS: [&str; 4] = ["text", "html", "content", "quote"];
/// Node type of an embedded dispute dossier and the only attributes it keeps.
pub const DOSSIER_EMBED: &str = "dossierEmbed";
const DOSSIER_ATTRS: [&str; 2] = ["dossierId", "lang"];
/// Attributes a wiki link (`user::links`) keeps: references and the user's own label only.
const WIKI_ATTRS: [&str; 5] = ["target", "key", "from", "to", "label"];

/// Validates and sanitizes a document; returns the clean document and its plain text (search).
pub fn sanitize(doc: &Value) -> Result<(Value, String)> {
    if doc.get("type").and_then(Value::as_str) != Some("doc") {
        return Err(UserError::Invalid("note document must be of type doc".into()));
    }
    let mut clean = doc.clone();
    strip(&mut clean, 0)?;
    let bytes = serde_json::to_vec(&clean).map_err(|e| UserError::Invalid(e.to_string()))?;
    if bytes.len() > MAX_DOC_BYTES {
        return Err(UserError::Invalid("note document too large".into()));
    }
    let mut text = String::new();
    plain(&clean, &mut text);
    Ok((clean, text.trim().to_string()))
}

fn protected_anchor(node: &Value) -> Option<bool> {
    let anchor = node.get("attrs")?.get("anchor")?;
    match serde_json::from_value::<Anchor>(anchor.clone()) {
        // An embed without edition counts as protected: its text cannot be tied to a free edition.
        Ok(Anchor::Bible { version: None, .. }) => Some(true),
        Ok(a) => Some(a.is_protected()),
        // Unreadable anchor: treat as protected to be safe.
        Err(_) => Some(true),
    }
}

fn strip(node: &mut Value, depth: usize) -> Result<()> {
    if depth > MAX_DEPTH {
        return Err(UserError::Invalid("note document nested too deeply".into()));
    }
    let Some(obj) = node.as_object_mut() else {
        return Err(UserError::Invalid("node must be an object".into()));
    };
    if obj.get("type").and_then(Value::as_str) == Some(DOSSIER_EMBED) {
        obj.remove("content");
        obj.remove("text");
        obj.remove("marks");
        if let Some(attrs) = obj.get_mut("attrs").and_then(Value::as_object_mut) {
            attrs.retain(|k, v| DOSSIER_ATTRS.contains(&k.as_str()) && v.as_str().is_some_and(|s| s.len() <= 64));
        }
        return Ok(());
    }
    if obj.get("type").and_then(Value::as_str) == Some(super::links::WIKI_LINK) {
        obj.remove("content");
        obj.remove("text");
        if let Some(attrs) = obj.get_mut("attrs").and_then(Value::as_object_mut) {
            attrs.retain(|k, v| {
                WIKI_ATTRS.contains(&k.as_str()) && (v.is_i64() || v.as_str().is_some_and(|s| s.chars().count() <= super::links::MAX_KEY))
            });
        }
        return Ok(());
    }
    if protected_anchor(&Value::Object(obj.clone())) == Some(true) {
        obj.remove("content");
        obj.remove("text");
        if let Some(attrs) = obj.get_mut("attrs").and_then(Value::as_object_mut) {
            for a in TEXT_ATTRS {
                attrs.remove(a);
            }
        }
        return Ok(());
    }
    if let Some(children) = obj.get_mut("content") {
        let Some(list) = children.as_array_mut() else {
            return Err(UserError::Invalid("content must be a list".into()));
        };
        for child in list {
            strip(child, depth + 1)?;
        }
    }
    Ok(())
}

const BLOCKS: [&str; 8] = ["paragraph", "heading", "blockquote", "listItem", "bulletList", "orderedList", "verseEmbed", "codeBlock"];

fn plain(node: &Value, out: &mut String) {
    if let Some(t) = node.get("text").and_then(Value::as_str) {
        out.push_str(t);
    }
    // A wiki link reads as its label.
    if node.get("type").and_then(Value::as_str) == Some(super::links::WIKI_LINK) {
        if let Some(t) = node.get("attrs").and_then(|a| a.get("label")).and_then(Value::as_str) {
            out.push_str(t);
        }
        return;
    }
    // Embedded free verses keep their text as an attribute (protected ones lost it in `strip`).
    if let Some(t) = node.get("attrs").and_then(|a| a.get("text")).and_then(Value::as_str) {
        out.push_str(t);
    }
    if let Some(children) = node.get("content").and_then(Value::as_array) {
        for c in children {
            plain(c, out);
        }
    }
    let is_block = node.get("type").and_then(Value::as_str).is_some_and(|t| BLOCKS.contains(&t));
    if is_block && !out.ends_with('\n') {
        out.push('\n');
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn protected_embeds_lose_their_text() {
        let doc = json!({"type":"doc","content":[
            {"type":"paragraph","content":[{"type":"text","text":"Own thoughts"}]},
            {"type":"verseEmbed","attrs":{"anchor":{"type":"work","workSlug":"k","lang":"de","blockId":3,"charStart":0,"charEnd":50},"text":"GEHEIM"},
             "content":[{"type":"text","text":"GEHEIMER WERKTEXT"}]},
            {"type":"verseEmbed","attrs":{"anchor":{"type":"bible","version":"RNT1630","canonFrom":43003016,"canonTo":43003016}},
             "content":[{"type":"text","text":"Sic Deus dilexit"}]},
            {"type":"verseEmbed","attrs":{"anchor":{"type":"bible","version":"LUT1912","canonFrom":43003016,"canonTo":43003016}},
             "content":[{"type":"text","text":"Also hat Gott die Welt geliebt"}]}
        ]});
        let (clean, text) = sanitize(&doc).unwrap();
        let s = clean.to_string();
        assert!(!s.contains("GEHEIM"));
        assert!(s.contains("Sic Deus dilexit"), "the Racovian NT is free since 2026-12-14");
        assert!(s.contains("Also hat Gott"));
        assert!(text.contains("Own thoughts"));
        assert!(text.contains("Also hat Gott"));
        assert!(!text.contains("GEHEIM"));
    }

    #[test]
    fn dossier_embeds_keep_only_their_reference() {
        let doc = json!({"type":"doc","content":[
            {"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"John 1:1"}]},
            {"type":"dossierEmbed","attrs":{"dossierId":"joh-1-1","lang":"de","text":"DOSSIERTEXT","common":"RECEIVED","html":"<b>X</b>"},
             "content":[{"type":"paragraph","content":[{"type":"text","text":"SOZINIANISCHE ANTWORT"}]}]}
        ]});
        let (clean, text) = sanitize(&doc).unwrap();
        let s = clean.to_string();
        for secret in ["DOSSIERTEXT", "RECEIVED", "SOZINIANISCHE", "<b>"] {
            assert!(!s.contains(secret), "{secret} in {s}");
            assert!(!text.contains(secret));
        }
        assert_eq!(clean["content"][1], json!({"type":"dossierEmbed","attrs":{"dossierId":"joh-1-1","lang":"de"}}));
        // Study packs (.sstudy) go through the same sanitizer.
        let (packed, _) = super::super::structured::sanitize("note", &doc).unwrap();
        assert!(!packed.to_string().contains("SOZINIANISCHE"));
    }

    #[test]
    fn free_embed_text_attribute_is_kept_and_searchable() {
        let doc = json!({"type":"doc","content":[
            {"type":"verseEmbed","attrs":{"anchor":{"type":"bible","version":"KJV","canonFrom":43003016,"canonTo":43003016},"text":"For God so loved"}},
            {"type":"verseEmbed","attrs":{"anchor":{"type":"bible","version":"RNT1630","canonFrom":43003016,"canonTo":43003016},"text":"RNT-ATTR"}},
            {"type":"verseEmbed","attrs":{"anchor":{"type":"work","workSlug":"k","lang":"de","blockId":3,"charStart":0,"charEnd":50},"text":"WORK-ATTR"}}
        ]});
        let (clean, text) = sanitize(&doc).unwrap();
        assert!(text.contains("For God so loved"));
        assert!(text.contains("RNT-ATTR"), "the Racovian NT is free since 2026-12-14");
        assert!(!clean.to_string().contains("WORK-ATTR"));
        assert!(!text.contains("WORK-ATTR"));
    }

    #[test]
    fn embed_without_version_or_with_broken_anchor_is_stripped() {
        let doc = json!({"type":"doc","content":[
            {"type":"verseEmbed","attrs":{"anchor":{"type":"bible","canonFrom":43003016,"canonTo":43003016}},"content":[{"type":"text","text":"X1"}]},
            {"type":"verseEmbed","attrs":{"anchor":{"type":"unsinn"}},"content":[{"type":"text","text":"X2"}]}
        ]});
        let (clean, _) = sanitize(&doc).unwrap();
        assert!(!clean.to_string().contains("X1"));
        assert!(!clean.to_string().contains("X2"));
    }

    #[test]
    fn wiki_links_keep_only_references_and_label() {
        let doc = json!({"type":"doc","content":[{"type":"paragraph","content":[
            {"type":"text","text":"See "},
            {"type":"wikiLink","attrs":{"target":"doc","key":"0123456789abcdef","from":0,"to":0,"label":"Trinity","html":"<b>GEHEIM</b>","quote":"WERKTEXT"},
             "content":[{"type":"text","text":"INNEN"}]}
        ]}]});
        let (clean, text) = sanitize(&doc).unwrap();
        let s = clean.to_string();
        for secret in ["GEHEIM", "WERKTEXT", "INNEN"] {
            assert!(!s.contains(secret), "{secret} in {s}");
        }
        assert_eq!(text, "See Trinity");
    }

    #[test]
    fn rejects_non_documents_and_deep_nesting() {
        assert!(sanitize(&json!({"type":"paragraph"})).is_err());
        let mut node = json!({"type":"text","text":"x"});
        for _ in 0..100 {
            node = json!({"type":"blockquote","content":[node]});
        }
        assert!(sanitize(&json!({"type":"doc","content":[node]})).is_err());
    }
}
