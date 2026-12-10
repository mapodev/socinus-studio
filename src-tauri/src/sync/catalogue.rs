//! The entity catalogue (§7): `docs/sync/catalogue.json`, compiled in as the single source.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

/// The normative catalogue, byte for byte as in the repository.
pub const CATALOGUE_JSON: &str = include_str!("../../../docs/sync/catalogue.json");

/// §5.2 merge kinds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Lww,
    LwwText,
    Max,
    Min,
}

#[derive(Debug, Clone)]
pub struct FieldSpec {
    pub kind: Kind,
    /// §7.1 type, e.g. `str<=200`, `anchor?`.
    pub ty: String,
    pub key: bool,
    pub default: Option<Value>,
    pub no_revive: bool,
}

#[derive(Debug, Clone)]
pub struct EntitySpec {
    /// `B`, `S` or `A` (§7.2).
    pub sync: String,
    pub fields: BTreeMap<String, FieldSpec>,
    pub volatile: bool,
    pub ephemeral: bool,
}

impl EntitySpec {
    /// The `lwwText` fields (§5.5).
    pub fn text_fields(&self) -> impl Iterator<Item = &str> {
        self.fields.iter().filter(|(_, f)| f.kind == Kind::LwwText).map(|(n, _)| n.as_str())
    }
}

#[derive(Debug, Clone)]
pub struct PrefSpec {
    pub ty: String,
    pub studio: bool,
    pub app: bool,
}

#[derive(Debug, Clone)]
pub struct Catalogue {
    pub entities: BTreeMap<String, EntitySpec>,
    pub prefs: BTreeMap<String, PrefSpec>,
    pub free_editions: Vec<String>,
    pub module_code_re: Regex,
    pub edition_re: Regex,
    /// §5.9 history window.
    pub history_window: usize,
}

impl Catalogue {
    /// Parses a catalogue in the format of `catalogue.json`.
    pub fn parse(text: &str) -> Result<Self, String> {
        let v: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
        let s = |x: &Value| x.as_str().map(str::to_string).ok_or("catalogue: string expected".to_string());
        let mut entities = BTreeMap::new();
        for (name, e) in v["entities"].as_object().ok_or("catalogue: entities")? {
            let mut fields = BTreeMap::new();
            for (fname, f) in e["fields"].as_object().ok_or("catalogue: fields")? {
                let kind = match f["kind"].as_str() {
                    Some("lww") => Kind::Lww,
                    Some("lwwText") => Kind::LwwText,
                    Some("max") => Kind::Max,
                    Some("min") => Kind::Min,
                    k => return Err(format!("catalogue: kind {k:?} of {name}.{fname}")),
                };
                fields.insert(
                    fname.clone(),
                    FieldSpec {
                        kind,
                        ty: s(&f["type"])?,
                        key: f["key"].as_bool().unwrap_or(false),
                        default: f.get("default").cloned(),
                        no_revive: f["noRevive"].as_bool().unwrap_or(false),
                    },
                );
            }
            entities.insert(
                name.clone(),
                EntitySpec {
                    sync: s(&e["sync"])?,
                    fields,
                    volatile: e["volatile"].as_bool().unwrap_or(false),
                    ephemeral: e["ephemeral"].as_bool().unwrap_or(false),
                },
            );
        }
        let mut prefs = BTreeMap::new();
        for (k, p) in v["prefs"].as_object().ok_or("catalogue: prefs")? {
            prefs.insert(k.clone(), PrefSpec { ty: s(&p["type"])?, studio: p.get("studio").is_some(), app: p.get("app").is_some() });
        }
        let re = |k: &str| Regex::new(v[k].as_str().unwrap_or("")).map_err(|e| e.to_string());
        Ok(Self {
            entities,
            prefs,
            free_editions: v["freeEditions"].as_array().ok_or("catalogue: freeEditions")?.iter().map(s).collect::<Result<_, _>>()?,
            module_code_re: re("moduleCodeRe")?,
            edition_re: re("editionRe")?,
            history_window: v["historyWindow"].as_u64().ok_or("catalogue: historyWindow")? as usize,
        })
    }

    /// Whether `ed` is a free edition (§11.1): listed, or a module code.
    pub fn is_free(&self, ed: &str) -> bool {
        self.free_editions.iter().any(|x| x == ed) || self.module_code_re.is_match(ed)
    }
}

/// The compiled-in catalogue.
pub fn global() -> &'static Catalogue {
    static CAT: OnceLock<Catalogue> = OnceLock::new();
    CAT.get_or_init(|| Catalogue::parse(CATALOGUE_JSON).expect("docs/sync/catalogue.json is valid"))
}
