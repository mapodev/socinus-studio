//! Word information in the interface language: lexicon gloss and definition (`strong`,
//! `strong_pl`), context glosses of source words (`src_gloss_de`, `src_gloss_pl`) and morphology
//! labels (`morph_code`, Polish by rule from `morph_labels.rs`).
//!
//! Every text carries the language it is actually in. Where the interface language has no text,
//! the field falls back to English (then German) and is flagged, so the UI can mark exactly that
//! field instead of switching the whole entry to another language.

use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::{morph, morph_labels};
use crate::content::Result;
pub use crate::pdf::labels::Lang;

/// A text in a known language; `fallback` is set when it is not in the requested language.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LText {
    pub text: String,
    pub lang: &'static str,
    pub fallback: bool,
}

/// Interface language from its code (`de`, `en`, `pl`); anything else counts as English.
pub fn lang_of(code: &str) -> Lang {
    match code {
        "de" => Lang::De,
        "pl" => Lang::Pl,
        _ => Lang::En,
    }
}

/// Placeholders of the sources that carry no text ("–", "¿").
fn shown(s: Option<String>) -> Option<String> {
    let s = s?;
    let t = s.trim();
    (!t.is_empty() && !matches!(t, "–" | "-" | "¿" | "?")).then(|| t.to_string())
}

/// Picks the text of `lang`; else English, else German, flagged as fallback.
pub fn localized(lang: Lang, de: Option<String>, en: Option<String>, pl: Option<String>) -> Option<LText> {
    let (de, en, pl) = (shown(de), shown(en), shown(pl));
    let own = match lang {
        Lang::De => de.clone(),
        Lang::En => en.clone(),
        Lang::Pl => pl,
    };
    if let Some(text) = own {
        return Some(LText { text, lang: lang.code(), fallback: false });
    }
    en.map(|text| LText { text, lang: "en", fallback: true })
        .or_else(|| de.map(|text| LText { text, lang: "de", fallback: lang != Lang::De }))
}

/// Whether `name` exists as a table, or as a temporary view (tables split by the open data package,
/// `content::open::attach`).
pub(crate) fn has_table(c: &Connection, name: &str) -> bool {
    c.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1
         UNION ALL SELECT 1 FROM sqlite_temp_master WHERE type = 'view' AND name = ?1 LIMIT 1",
        [name],
        |_| Ok(()),
    )
        .optional()
        .ok()
        .flatten()
        .is_some()
}

fn has_column(c: &Connection, table: &str, column: &str) -> bool {
    c.query_row("SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2", params![table, column], |_| Ok(()))
        .optional()
        .ok()
        .flatten()
        .is_some()
}

/// SQL for gloss and definition of a Strong number in all three languages (`strong_pl` may be absent).
pub fn strong_columns_sql(c: &Connection) -> &'static str {
    if has_table(c, "strong_pl") {
        "SELECT s.gloss_de, s.gloss_en, p.gloss_pl, s.def_de, s.def_en, p.def_pl
           FROM strong s LEFT JOIN strong_pl p ON p.testament = s.testament AND p.number = s.number
          WHERE s.testament = ?1 AND s.number = ?2"
    } else {
        "SELECT gloss_de, gloss_en, NULL, def_de, def_en, NULL FROM strong WHERE testament = ?1 AND number = ?2"
    }
}

/// Gloss and definition of a lexicon entry in `lang`, field by field.
pub fn strong_text(c: &Connection, lang: Lang, testament: &str, number: i64) -> Result<(Option<LText>, Option<LText>)> {
    strong_text_by(c, strong_columns_sql(c), lang, testament, number)
}

/// [`strong_text`] with the statement of [`strong_columns_sql`] already chosen.
fn strong_text_by(c: &Connection, sql: &str, lang: Lang, testament: &str, number: i64) -> Result<(Option<LText>, Option<LText>)> {
    let row = c
        .prepare_cached(sql)?
        .query_row(params![testament, number], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
        })
        .optional()?;
    Ok(match row {
        Some((gde, gen, gpl, dde, den, dpl)) => (localized(lang, gde, gen, gpl), localized(lang, dde, den, dpl)),
        None => (None, None),
    })
}

/// Compact label from `morph_code`: `"Wortart=Präposition / Wortart=Substantiv ; Genus=Femininum"`
/// → `"Präposition + Substantiv · Femininum"`; parenthesised explanations are dropped.
pub fn compact_label(label: &str) -> String {
    let mut plain = String::with_capacity(label.len());
    let mut depth = 0u32;
    for ch in label.chars() {
        match ch {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ if depth == 0 => plain.push(ch),
            _ => {}
        }
    }
    plain
        .split(" / ")
        .map(|seg| {
            seg.split(';')
                .map(|item| item.split_once('=').map(|(_, v)| v).unwrap_or(item).trim())
                .filter(|v| !v.is_empty())
                .collect::<Vec<_>>()
                .join(" · ")
        })
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" + ")
}

/// Word texts for many source words at once (reader chapter, interlinear, word lists).
pub struct WordText<'c> {
    c: &'c Connection,
    pub lang: Lang,
    src_gloss: Option<&'static str>,
    morph_table: bool,
    label_pl: bool,
    /// [`strong_columns_sql`] of the connection, looked up once (not per Strong number).
    strong_sql: &'static str,
    morph_cache: HashMap<(bool, String), Option<LText>>,
    strong_cache: HashMap<(String, i64), Option<LText>>,
    /// Translated context glosses by (testament, strong, English gloss, morphology): a chapter
    /// repeats the same words many times.
    gloss_cache: HashMap<(String, i64, String, String), Option<String>>,
}

impl<'c> WordText<'c> {
    pub fn new(c: &'c Connection, lang: Lang) -> WordText<'c> {
        let src_gloss = match lang {
            Lang::De => Some("src_gloss_de"),
            Lang::Pl => Some("src_gloss_pl"),
            Lang::En => None,
        }
        .filter(|t| has_table(c, t));
        let morph_table = has_table(c, "morph_code");
        let label_pl = lang == Lang::Pl && morph_table && has_column(c, "morph_code", "label_pl");
        WordText {
            c,
            lang,
            src_gloss,
            morph_table,
            label_pl,
            strong_sql: strong_columns_sql(c),
            morph_cache: HashMap::new(),
            strong_cache: HashMap::new(),
            gloss_cache: HashMap::new(),
        }
    }

    /// Lexicon gloss of a Strong number (cached).
    pub fn strong_gloss(&mut self, testament: &str, number: i64) -> Result<Option<LText>> {
        let key = (testament.to_string(), number);
        if let Some(g) = self.strong_cache.get(&key) {
            return Ok(g.clone());
        }
        let (gloss, _) = strong_text_by(self.c, self.strong_sql, self.lang, testament, number)?;
        self.strong_cache.insert(key, gloss.clone());
        Ok(gloss)
    }

    /// Gloss of one source word in context: the translated context gloss, else the lexicon gloss in
    /// the interface language, else the English context gloss (flagged).
    pub fn word_gloss(&mut self, testament: &str, strong: Option<i64>, gloss_en: Option<&str>, morph: Option<&str>) -> Result<Option<LText>> {
        let en = shown(gloss_en.map(str::to_string));
        if self.lang == Lang::En {
            if let Some(text) = &en {
                return Ok(Some(LText { text: text.clone(), lang: "en", fallback: false }));
            }
        }
        if let (Some(table), Some(n), Some(en)) = (self.src_gloss, strong, en.as_deref()) {
            let col = if table == "src_gloss_de" { "gloss_de" } else { "gloss_pl" };
            let key = (testament.to_string(), n, en.to_string(), morph.unwrap_or("").to_string());
            let local: Option<String> = match self.gloss_cache.get(&key) {
                Some(hit) => hit.clone(),
                None => {
                    let sql = format!(
                        "SELECT {col} FROM {table} WHERE testament = ?1 AND strong = ?2 AND gloss_en = ?3 AND morph IN (?4, '')
                          ORDER BY morph DESC LIMIT 1"
                    );
                    let found: Option<String> =
                        self.c.prepare_cached(&sql)?.query_row(params![testament, n, en, morph.unwrap_or("")], |r| r.get(0)).optional()?;
                    self.gloss_cache.insert(key, found.clone());
                    found
                }
            };
            // A deliberately empty context gloss (Polish article G3588, decision P-E1): no gloss
            // at all rather than the English one.
            if local.as_deref().is_some_and(|l| l.trim().is_empty()) {
                return Ok(None);
            }
            if let Some(text) = shown(local) {
                return Ok(Some(LText { text, lang: self.lang.code(), fallback: false }));
            }
        }
        let lexicon = match strong {
            Some(n) => self.strong_gloss(testament, n)?,
            None => None,
        };
        if let Some(g) = lexicon.as_ref().filter(|g| !g.fallback) {
            return Ok(Some(g.clone()));
        }
        Ok(en.map(|text| LText { text, lang: "en", fallback: self.lang != Lang::En }).or(lexicon))
    }

    /// Plain-language morphology label of a code (cached). German and English come from
    /// `morph_code`; Polish from `morph_code.label_pl` when an overlay supplied it, else by rule.
    pub fn morph(&mut self, testament: &str, code: &str) -> Result<Option<LText>> {
        let key = (testament == "OT", code.to_string());
        if let Some(l) = self.morph_cache.get(&key) {
            return Ok(l.clone());
        }
        let label = self.morph_uncached(testament, code)?;
        self.morph_cache.insert(key, label.clone());
        Ok(label)
    }

    fn table_label(&self, testament: &str, code: &str, column: &str) -> Result<Option<String>> {
        if !self.morph_table {
            return Ok(None);
        }
        let sql = format!(
            "SELECT {column} FROM morph_code
              WHERE code = ?2 AND ((?1 = 'OT' AND scheme = 'tahot') OR (?1 = 'NT' AND scheme IN ('robinson', 'tagnt')))
                AND {column} IS NOT NULL AND {column} <> ''
              ORDER BY scheme = 'robinson' DESC LIMIT 1"
        );
        Ok(self.c.prepare_cached(&sql)?.query_row(params![testament, code], |r| r.get::<_, String>(0)).optional()?)
    }

    fn morph_uncached(&self, testament: &str, code: &str) -> Result<Option<LText>> {
        let code = code.trim();
        if code.is_empty() {
            return Ok(None);
        }
        let parse = morph::parse(code, testament);
        let rule = |lang: Lang| morph_labels::fully_known(&parse).then(|| morph_labels::summary(&parse, lang, " · "));
        let own = match self.lang {
            Lang::Pl => {
                let overlay = if self.label_pl { self.table_label(testament, code, "label_pl")? } else { None };
                overlay.map(|l| compact_label(&l)).or_else(|| rule(Lang::Pl))
            }
            lang => self
                .table_label(testament, code, if lang == Lang::De { "label_de" } else { "label_en" })?
                .map(|l| compact_label(&l))
                .or_else(|| rule(lang)),
        };
        if let Some(text) = own.filter(|t| !t.is_empty()) {
            return Ok(Some(LText { text, lang: self.lang.code(), fallback: false }));
        }
        if self.lang == Lang::En {
            return Ok(None);
        }
        Ok(self.table_label(testament, code, "label_en")?.map(|l| LText { text: compact_label(&l), lang: "en", fallback: true }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn field_level_fallback() {
        let s = |v: &str| Some(v.to_string());
        assert_eq!(localized(Lang::Pl, s("Wort"), s("word"), s("słowo")).unwrap(), LText { text: "słowo".into(), lang: "pl", fallback: false });
        assert_eq!(localized(Lang::Pl, s("Wort"), s("word"), None).unwrap(), LText { text: "word".into(), lang: "en", fallback: true });
        assert_eq!(localized(Lang::De, None, s("word"), s("–")).unwrap().lang, "en");
        assert_eq!(localized(Lang::En, s("Wort"), Some(" ".into()), None).unwrap(), LText { text: "Wort".into(), lang: "de", fallback: true });
        assert!(localized(Lang::De, s("¿"), None, None).is_none());
    }

    /// The lexicon gloss through `WordText` (its statement chosen once) is the one `strong_text`
    /// gives, with and without the Polish lexicon table.
    #[test]
    fn word_text_gloss_matches_strong_text() {
        for with_pl in [false, true] {
            let c = Connection::open_in_memory().unwrap();
            c.execute_batch(
                "CREATE TABLE strong (testament TEXT, number INTEGER, gloss_de TEXT, gloss_en TEXT, def_de TEXT, def_en TEXT);
                 INSERT INTO strong VALUES ('NT', 26, 'Liebe', 'love', NULL, NULL), ('NT', 27, NULL, 'beloved', NULL, NULL);",
            )
            .unwrap();
            if with_pl {
                c.execute_batch("CREATE TABLE strong_pl (testament TEXT, number INTEGER, gloss_pl TEXT, def_pl TEXT); INSERT INTO strong_pl VALUES ('NT', 26, 'miłość', NULL);")
                    .unwrap();
            }
            for lang in [Lang::De, Lang::En, Lang::Pl] {
                let mut words = WordText::new(&c, lang);
                for n in [26, 27, 28] {
                    assert_eq!(words.strong_gloss("NT", n).unwrap(), strong_text(&c, lang, "NT", n).unwrap().0, "{lang:?} G{n} pl={with_pl}");
                }
            }
            let mut pl = WordText::new(&c, Lang::Pl);
            assert_eq!(pl.strong_gloss("NT", 26).unwrap().map(|g| g.text), Some(if with_pl { "miłość" } else { "love" }.to_string()));
        }
    }

    /// An empty context gloss means "no gloss" (P-E1), a missing one falls back to English.
    #[test]
    fn deliberately_empty_context_gloss() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE strong (testament TEXT, number INTEGER, gloss_de TEXT, gloss_en TEXT, def_de TEXT, def_en TEXT);
             CREATE TABLE strong_pl (testament TEXT, number INTEGER, gloss_pl TEXT, def_pl TEXT);
             CREATE TABLE src_gloss_pl (testament TEXT, strong INTEGER, gloss_en TEXT, morph TEXT, gloss_pl TEXT);
             INSERT INTO strong VALUES ('NT', 3588, 'der, die, das', 'the', NULL, NULL), ('NT', 2, NULL, 'Aaron', NULL, NULL);
             INSERT INTO src_gloss_pl VALUES ('NT', 3588, 'the', '', ''), ('NT', 2, 'of Aaron', '', 'Aarona');",
        )
        .unwrap();
        let mut words = WordText::new(&c, Lang::Pl);
        assert_eq!(words.word_gloss("NT", Some(3588), Some("the"), Some("T-NSM")).unwrap(), None);
        assert_eq!(words.word_gloss("NT", Some(2), Some("of Aaron"), Some("N-GSM-P")).unwrap().unwrap().text, "Aarona");
        let g = words.word_gloss("NT", Some(2), Some("to Aaron"), None).unwrap().unwrap();
        assert_eq!((g.text.as_str(), g.lang, g.fallback), ("to Aaron", "en", true));
    }

    #[test]
    fn compact_labels() {
        assert_eq!(
            compact_label("Wortart=Präposition / Wortart=Substantiv ; Form=Gattungsname ; Genus=Femininum; Numerus=Singular; Status=absolut"),
            "Präposition + Substantiv · Gattungsname · Femininum · Singular · absolut"
        );
        assert_eq!(compact_label("Wortart=Verb ; Stamm=Qal (daher Handlung=einfach; Genus verbi=Aktiv)"), "Verb · Qal");
    }
}
