//! Shows of the Live Studio (`docs/livestream/SHOWS.md`): scenes, sources and canvas formats as
//! JSON files in `live-shows/` of the app data folder.
//!
//! - [`check_show`] validates and repairs a show exactly like `checkShow` in
//!   `src/live/scene/model.ts` (same limits, same results; `src/live/scene/check-show.cases.json`
//!   holds the cases both sides must agree on). Everything written goes through it, so a file
//!   holds only fields of the model: no paths, no protected text (verse sources never carry
//!   their text), nothing the webview made up.
//! - A file written by a newer app (`schema` above [`SHOW_SCHEMA`]) is never overwritten or
//!   renamed; it loads read-only (without its content).
//! - Writes go through a temporary file that is synced and renamed (`fileio::write_durable`).

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::LiveError;

pub const SHOW_SCHEMA: u32 = 1;
pub const MAX_FORMATS: usize = 4;
/// `commands/live.rs::check_start` takes one or two outputs; raise both together.
pub const MAX_ACTIVE_FORMATS: usize = 2;
pub const MAX_SOURCES: usize = 200;
pub const MAX_SCENES: usize = 100;
pub const MAX_ITEMS: usize = 64;
pub const MAX_NAME: usize = 80;
pub const MAX_TEXT: usize = 2000;
pub const MAX_MEDIA_IDS: usize = 500;
pub const MAX_COLOUR_STOPS: usize = 8;
/// `model.ts::MAX_VIDEO_S`: in and out points of a video source, in seconds.
pub const MAX_VIDEO_S: f64 = 86_400.0;
/// Longest countdown of a text source (`model.ts::MAX_COUNTDOWN_S`).
pub const MAX_COUNTDOWN_S: f64 = 86_400.0;
pub const MAX_RUN_ITEMS: usize = 200;
pub const MAX_RUN_RANGES: usize = 16;
pub const MAX_QUIZ_OPTIONS: usize = 6;
pub const MAX_QUIZ_QUESTION: usize = 300;
pub const MAX_QUIZ_OPTION: usize = 120;
/// Studio content on air (package S3): limits of the run entries and their envelope (`model.ts`).
pub const MAX_RUN_NOTES: usize = 4000;
pub const MAX_RUN_TITLE: usize = 200;
pub const MAX_RUN_LINE: usize = 300;
pub const MAX_RUN_LABEL: usize = 120;
pub const MAX_RUN_TAG: usize = 16;
pub const MAX_WORD_MEANING: usize = 600;
pub const MAX_OUTLINE_POINTS: usize = 40;
pub const MAX_TIMELINE_EVENTS: usize = 12;
pub const MAX_COMPARE_EDITIONS: usize = 3;
pub const MAX_SLIDE_INDEX: usize = 999;
pub const MAX_REF_NUMBER: i64 = 2_147_483_647;
pub const MAX_LOWER_THIRD_S: usize = 600;
/// Highest plan day and the years of timeline events (`model.ts` `MAX_PLAN_DAY`, `MIN_YEAR`, `MAX_YEAR`).
const MAX_PLAN_DAY: f64 = 9999.0;
const MIN_YEAR: i64 = -9999;
const MAX_YEAR: i64 = 9999;
pub const MIN_SIDE: u32 = 160;
pub const MAX_SIDE: u32 = 3840;
const MAX_EXTENT: f64 = 10.0;
const MIN_FRACTION: f64 = 1e-4;
/// `transform.ts::MIN_VISIBLE`: at least this fraction of a source stays visible after cropping.
const MIN_VISIBLE: f64 = 0.02;

const SOURCE_KINDS: &[&str] = &["camera", "screen", "image", "slideshow", "video", "colour", "text", "verse", "slide", "quiz", "card"];
/// `model.ts::CARD_PLACEMENTS`: where a card slot sits.
const CARD_PLACEMENTS: &[&str] = &["lowerThird", "side", "full"];
const FIT_MODES: &[&str] = &["fit", "fill", "stretch"];
/// `model.ts::RECORD_FORMATS`: what a recording takes (package K).
const RECORD_FORMATS: &[&str] = &["primary", "both"];
/// `model.ts::SCREEN_SURFACES` and `SCREEN_MAX_HEIGHTS` (screen sources, `sources/screen.ts`).
const SCREEN_SURFACES: &[&str] = &["any", "monitor", "window"];
const SCREEN_MAX_HEIGHTS: &[u32] = &[0, 720, 1080, 1440, 2160];
/// `VERSE_STYLES`: the share-card colourways of verse and quiz sources.
const VERSE_STYLES: &[&str] = &["paper", "ink", "ultramarine", "carmine"];
/// Lowest and highest canon id (book 1–66, chapter and verse 0–999).
const MIN_CANON: i64 = 1_000_000;
const MAX_CANON: i64 = 66_999_999;

/// Folder of the show files in the app data folder.
pub const DIR_NAME: &str = "live-shows";
/// Holds the id of the show opened last (reopened on start).
const LAST_FILE: &str = "last";
/// A show file at its limits is ~5 MB of compact JSON.
pub const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
/// At most this many show files are listed.
const MAX_LISTED: usize = 500;

fn err(msg: impl Into<String>) -> LiveError {
    LiveError::Show(msg.into())
}

// ---------------------------------------------------------------------------------------------
// Validation and repair (port of `checkShow`).

/// Ids of shows, sources, scenes, items, media and decks: 1–64 of a–z, 0–9 and dash.
pub fn valid_id(v: &str) -> bool {
    !v.is_empty() && v.len() <= 64 && v.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn valid_format_id(v: &str) -> bool {
    valid_id(v) && v.len() <= 32
}

fn valid_colour(v: &str) -> bool {
    let b = v.as_bytes();
    (b.len() == 7 || b.len() == 9) && b[0] == b'#' && b[1..].iter().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c))
}

/// `Math.round` of JavaScript (halves round up, also below zero).
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    v.max(lo).min(hi)
}

fn str_of(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str)
}

fn text(v: Option<&Value>, max: usize) -> String {
    str_of(v).map(|s| s.chars().take(max).collect()).unwrap_or_default()
}

fn num(v: Option<&Value>, lo: f64, hi: f64, fallback: f64) -> f64 {
    match v.and_then(Value::as_f64) {
        Some(x) if x.is_finite() => clamp(x, lo, hi),
        _ => fallback,
    }
}

fn boolean(v: Option<&Value>, fallback: bool) -> bool {
    v.and_then(Value::as_bool).unwrap_or(fallback)
}

fn one_of(v: Option<&Value>, all: &[&'static str], fallback: &'static str) -> &'static str {
    str_of(v).and_then(|s| all.iter().find(|a| **a == s).copied()).unwrap_or(fallback)
}

fn colour(v: Option<&Value>, fallback: &str) -> String {
    match str_of(v).map(str::to_lowercase) {
        Some(c) if valid_colour(&c) => c,
        _ => fallback.to_string(),
    }
}

/// `v == null` of JavaScript: missing or `null`.
fn is_nullish(v: Option<&Value>) -> bool {
    matches!(v, None | Some(Value::Null))
}

fn id_or_null(v: Option<&Value>) -> Value {
    match str_of(v) {
        Some(s) if valid_id(s) => Value::String(s.to_string()),
        _ => Value::Null,
    }
}

/// `transform.ts::normaliseRotation`: [0, 360), no negative zero.
fn normalise_rotation(deg: f64) -> f64 {
    if !deg.is_finite() {
        return 0.0;
    }
    let r = ((deg % 360.0) + 360.0) % 360.0;
    if r == 0.0 || r == 360.0 {
        0.0
    } else {
        r
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Size {
    w: u32,
    h: u32,
}

fn even(v: f64) -> u32 {
    clamp(2.0 * js_round(v / 2.0), MIN_SIDE as f64, MAX_SIDE as f64) as u32
}

fn even_size(w: f64, h: f64) -> Size {
    Size { w: even(if w.is_finite() { w } else { MIN_SIDE as f64 }), h: even(if h.is_finite() { h } else { MIN_SIDE as f64 }) }
}

fn scaled_output(base: Size, short_side: u32) -> Size {
    let (w, h, s) = (base.w as f64, base.h as f64, short_side as f64);
    if base.w >= base.h {
        even_size((s * w) / h, s)
    } else {
        even_size(s, (s * h) / w)
    }
}

fn size_json(s: Size) -> Value {
    json!({ "w": s.w, "h": s.h })
}

fn clean_size(v: Option<&Value>) -> Option<Size> {
    let o = v?.as_object()?;
    let (w, h) = (o.get("w")?.as_f64()?, o.get("h")?.as_f64()?);
    // JSON numbers are finite; zero and negative sizes are no sizes.
    if w <= 0.0 || h <= 0.0 {
        return None;
    }
    Some(even_size(w, h))
}

fn clean_format(v: &Value) -> Option<Value> {
    let o = v.as_object()?;
    let id = str_of(o.get("id")).filter(|id| valid_format_id(id))?;
    let base = clean_size(o.get("base"))?;
    let out = clean_size(o.get("output")).unwrap_or(base);
    Some(json!({
        "id": id,
        "name": text(o.get("name"), MAX_NAME),
        "base": size_json(base),
        // Same aspect as the base: the shorter side counts.
        "output": size_json(scaled_output(base, out.w.min(out.h))),
        "fps": js_round(num(o.get("fps"), 1.0, 60.0, 30.0)) as u32,
        "videoKbps": js_round(num(o.get("videoKbps"), 300.0, 51_000.0, 4500.0)) as u32,
        "active": boolean(o.get("active"), false),
    }))
}

fn clean_source(v: &Value) -> Option<Value> {
    let o = v.as_object()?;
    let id = str_of(o.get("id")).filter(|id| valid_id(id))?;
    let kind = str_of(o.get("kind")).filter(|k| SOURCE_KINDS.contains(k))?;
    let mut s = json!({ "id": id, "name": text(o.get("name"), MAX_NAME), "kind": kind });
    let extra = match kind {
        "camera" => {
            let mut c = json!({ "deviceId": text(o.get("deviceId"), 256), "mirror": boolean(o.get("mirror"), true) });
            // Mirrored on air too: written only when set (mirror alone is for the operator's views).
            if o.get("mirrorOutput") == Some(&Value::Bool(true)) {
                c["mirrorOutput"] = Value::Bool(true);
            }
            c
        }
        "screen" => json!({
            "cursor": boolean(o.get("cursor"), true),
            "surface": one_of(o.get("surface"), SCREEN_SURFACES, "any"),
            "fps": js_round(num(o.get("fps"), 1.0, 60.0, 30.0)) as u32,
            "maxHeight": o.get("maxHeight").and_then(Value::as_f64).and_then(|h| SCREEN_MAX_HEIGHTS.iter().copied().find(|m| *m as f64 == h)).unwrap_or(1080),
        }),
        "image" => json!({ "mediaId": id_or_null(o.get("mediaId")) }),
        "slideshow" => {
            let ids: Vec<&str> = match o.get("mediaIds") {
                Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).filter(|id| valid_id(id)).take(MAX_MEDIA_IDS).collect(),
                _ => Vec::new(),
            };
            json!({
                "mediaIds": ids,
                "intervalS": num(o.get("intervalS"), 1.0, 3600.0, 8.0),
                "loop": boolean(o.get("loop"), true),
                "order": one_of(o.get("order"), &["sequence", "shuffle"], "sequence"),
                "transition": one_of(o.get("transition"), &["fade", "cut"], "fade"),
                "transitionMs": js_round(num(o.get("transitionMs"), 100.0, 5000.0, 700.0)),
            })
        }
        "video" => {
            let in_s = num(o.get("inS"), 0.0, MAX_VIDEO_S, 0.0);
            // An out point at or before the in point plays to the end.
            let out_s = if is_nullish(o.get("outS")) { None } else { Some(num(o.get("outS"), 0.0, MAX_VIDEO_S, 0.0)) };
            json!({
                "mediaId": id_or_null(o.get("mediaId")),
                "loop": boolean(o.get("loop"), true),
                "restart": boolean(o.get("restart"), true),
                "inS": in_s,
                "outS": out_s.filter(|out| *out > in_s),
                "end": one_of(o.get("end"), &["hold", "hide"], "hold"),
                "muted": boolean(o.get("muted"), false),
                "volume": num(o.get("volume"), 0.0, 1.0, 1.0),
            })
        }
        "colour" => json!({
            "colour": colour(o.get("colour"), "#000000"),
            "colour2": if is_nullish(o.get("colour2")) { Value::Null } else { Value::String(colour(o.get("colour2"), "#000000")) },
            "angle": normalise_rotation(num(o.get("angle"), -360.0, 360.0, 0.0)),
            "shape": one_of(o.get("shape"), &["linear", "radial"], "linear"),
            "stops": match o.get("stops") {
                Some(Value::Array(a)) => a
                    .iter()
                    .filter_map(Value::as_object)
                    .take(MAX_COLOUR_STOPS)
                    .map(|c| json!({ "colour": colour(c.get("colour"), "#000000"), "at": num(c.get("at"), 0.0, 1.0, 0.5) }))
                    .collect(),
                _ => Vec::new(),
            },
        }),
        "text" => {
            let mut v = json!({
            "text": text(o.get("text"), MAX_TEXT),
            "font": one_of(o.get("font"), &["text", "small", "display", "hebrew", "mono"], "text"),
            "colour": colour(o.get("colour"), "#ffffff"),
            "background": if is_nullish(o.get("background")) { Value::Null } else { Value::String(colour(o.get("background"), "#000000")) },
            "align": one_of(o.get("align"), &["start", "centre", "end"], "start"),
            "size": num(o.get("size"), 8.0, 400.0, 64.0),
            "bold": boolean(o.get("bold"), false),
            "outline": if is_nullish(o.get("outline")) { Value::Null } else { Value::String(colour(o.get("outline"), "#000000")) },
            "outlineWidth": num(o.get("outlineWidth"), 0.0, 40.0, 4.0),
            "shadow": if is_nullish(o.get("shadow")) { Value::Null } else { Value::String(colour(o.get("shadow"), "#000000")) },
            "wrap": boolean(o.get("wrap"), true),
            "ticker": boolean(o.get("ticker"), false),
            "tickerSpeed": num(o.get("tickerSpeed"), 10.0, 2000.0, 150.0),
            });
            if let Some(Value::Object(c)) = o.get("countdown") {
                v["countdown"] = clean_countdown(c);
            }
            v
        }
        "verse" => json!({ "layout": one_of(o.get("layout"), &["lowerThird", "fullScreen"], "lowerThird"), "style": one_of(o.get("style"), VERSE_STYLES, "ink") }),
        "quiz" => json!({ "style": one_of(o.get("style"), VERSE_STYLES, "ink") }),
        "slide" => {
            let mut v = json!({ "deckId": id_or_null(o.get("deckId")), "follow": boolean(o.get("follow"), true) });
            // Written only when set (package S5), like the camera's `mirrorOutput`.
            if o.get("design").and_then(Value::as_str) == Some("theme") {
                v["design"] = json!("theme");
            }
            if o.get("portrait").and_then(Value::as_str) == Some("letterbox") {
                v["portrait"] = json!("letterbox");
            }
            v
        }
        "card" => json!({ "placement": one_of(o.get("placement"), CARD_PLACEMENTS, "lowerThird"), "style": one_of(o.get("style"), VERSE_STYLES, "ink") }),
        _ => json!({}),
    };
    let (Some(s_obj), Value::Object(extra)) = (s.as_object_mut(), extra) else { return None };
    s_obj.extend(extra);
    Some(s)
}

/// `filters/model.ts::MAX_VIDEO_FILTERS`: video filters per source (package O).
pub const MAX_VIDEO_FILTERS: usize = 16;
/// `filters/model.ts::VIDEO_FILTER_PARAMS`: per video filter kind its numbers.
const VIDEO_FILTER_PARAMS: &[(&str, &[FilterParam])] = &[
    ("correction", &[("gamma", -3.0, 3.0, 0.0), ("contrast", -4.0, 4.0, 0.0), ("brightness", -1.0, 1.0, 0.0), ("saturation", -1.0, 5.0, 0.0), ("hue", -180.0, 180.0, 0.0), ("opacity", 0.0, 1.0, 1.0)]),
    ("chromaKey", &[("similarity", 1.0, 1000.0, 400.0), ("smoothness", 1.0, 1000.0, 80.0), ("spill", 1.0, 1000.0, 100.0)]),
    ("colourKey", &[("similarity", 1.0, 1000.0, 80.0), ("smoothness", 1.0, 1000.0, 50.0)]),
    ("lut", &[("amount", 0.0, 1.0, 1.0)]),
    ("sharpen", &[("amount", 0.0, 1.0, 0.08)]),
    ("blur", &[("radius", 0.0, 64.0, 8.0)]),
    ("mask", &[("opacity", 0.0, 1.0, 1.0)]),
    ("scroll", &[("speedX", -500.0, 500.0, 100.0), ("speedY", -500.0, 500.0, 0.0)]),
];
/// `filters/model.ts::MASK_MODES`: how an image mask/blend filter's picture acts.
const MASK_MODES: &[&str] = &["alpha", "luma", "multiply", "add", "subtract"];
/// `filters/model.ts::DEFAULT_KEY_COLOUR`.
const DEFAULT_KEY_COLOUR: &str = "#00ff00";

/// One video filter (`filters/model.ts::cleanVideoFilter`): numbers clamped, kind fields defaulted.
fn clean_video_filter(v: &Value) -> Option<Value> {
    let o = v.as_object()?;
    let id = str_of(o.get("id")).filter(|id| valid_id(id))?;
    let kind = str_of(o.get("kind"))?;
    let (kind, params) = VIDEO_FILTER_PARAMS.iter().find(|(k, _)| *k == kind)?;
    let mut f = json!({ "id": id, "kind": kind, "on": boolean(o.get("on"), true) });
    for (name, lo, hi, def) in params.iter() {
        f[*name] = json!(num(o.get(*name), *lo, *hi, *def));
    }
    match *kind {
        "chromaKey" | "colourKey" => f["keyColour"] = json!(colour(o.get("keyColour"), DEFAULT_KEY_COLOUR)),
        "lut" => f["mediaId"] = id_or_null(o.get("mediaId")),
        "mask" => {
            f["mediaId"] = id_or_null(o.get("mediaId"));
            f["mode"] = json!(one_of(o.get("mode"), MASK_MODES, "alpha"));
            f["stretch"] = json!(boolean(o.get("stretch"), false));
        }
        "scroll" => f["loop"] = json!(boolean(o.get("loop"), true)),
        _ => {}
    }
    Some(f)
}

/// A cleaned source with its cleaned video filters (`model.ts::withFilters`), kept only when there are any.
fn with_filters(source: Option<Value>, raw: &Value, at: &str, repairs: &mut Vec<String>) -> Option<Value> {
    let mut source = source?;
    let Some(list) = raw.get("filters") else { return Some(source) };
    let filters = unique_list(Some(list), MAX_VIDEO_FILTERS, repairs, &format!("{at}.filters"), |f, _, _| clean_video_filter(f));
    if !filters.is_empty() {
        source["filters"] = Value::Array(filters);
    }
    Some(source)
}

/// A text source's countdown (`model.ts::cleanCountdown`, package N).
fn clean_countdown(c: &Map<String, Value>) -> Value {
    let at = c.get("at").and_then(Value::as_str).filter(|a| time_of_day(a)).unwrap_or("10:00");
    json!({
        "mode": one_of(c.get("mode"), &["duration", "until"], "duration"),
        "seconds": js_round(num(c.get("seconds"), 1.0, MAX_COUNTDOWN_S, 300.0)),
        "at": at,
    })
}

/// "HH:MM", 00:00–23:59 (`model.ts::TIME_OF_DAY`).
fn time_of_day(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 5 && b[2] == b':' && b[0..2].iter().chain(&b[3..5]).all(u8::is_ascii_digit) && (b[0] - b'0') * 10 + (b[1] - b'0') < 24 && b[3] < b'6'
}

/// `transform.ts::clampCrop`.
fn clamp_crop(l: f64, t: f64, r: f64, b: f64) -> Value {
    let (mut l, mut r, mut t, mut b) = (clamp(l, 0.0, 1.0), clamp(r, 0.0, 1.0), clamp(t, 0.0, 1.0), clamp(b, 0.0, 1.0));
    let max = 1.0 - MIN_VISIBLE;
    if l + r > max {
        let k = max / (l + r);
        l *= k;
        r *= k;
    }
    if t + b > max {
        let k = max / (t + b);
        t *= k;
        b *= k;
    }
    json!({ "l": l, "t": t, "r": r, "b": b })
}

fn clean_layout(v: &Value) -> Option<Value> {
    let o = v.as_object()?;
    let w = num(o.get("w"), MIN_FRACTION, MAX_EXTENT, f64::NAN);
    let h = num(o.get("h"), MIN_FRACTION, MAX_EXTENT, f64::NAN);
    if w.is_nan() || h.is_nan() {
        return None;
    }
    let empty = Map::new();
    let c = o.get("crop").and_then(Value::as_object).unwrap_or(&empty);
    Some(json!({
        "x": num(o.get("x"), -MAX_EXTENT, MAX_EXTENT, 0.0),
        "y": num(o.get("y"), -MAX_EXTENT, MAX_EXTENT, 0.0),
        "w": w,
        "h": h,
        "rotation": normalise_rotation(num(o.get("rotation"), -1e6, 1e6, 0.0)),
        "crop": clamp_crop(num(c.get("l"), 0.0, 1.0, 0.0), num(c.get("t"), 0.0, 1.0, 0.0), num(c.get("r"), 0.0, 1.0, 0.0), num(c.get("b"), 0.0, 1.0, 0.0)),
        "fit": one_of(o.get("fit"), FIT_MODES, "fit"),
        "hidden": boolean(o.get("hidden"), false),
    }))
}

fn clean_item(v: &Value, sources: &HashSet<String>, formats: &HashSet<String>, repairs: &mut Vec<String>, at: &str) -> Option<Value> {
    let o = v.as_object()?;
    let id = str_of(o.get("id")).filter(|id| valid_id(id))?;
    let source_id = str_of(o.get("sourceId")).filter(|id| valid_id(id) && sources.contains(*id))?;
    let mut layouts = Map::new();
    if let Some(raw) = o.get("layouts").and_then(Value::as_object) {
        for (key, l) in raw {
            match formats.contains(key).then(|| clean_layout(l)).flatten() {
                Some(layout) => {
                    layouts.insert(key.clone(), layout);
                }
                None => repairs.push(format!("{at}.layouts.{key}: dropped")),
            }
        }
    }
    Some(json!({
        "id": id,
        "sourceId": source_id,
        "name": text(o.get("name"), MAX_NAME),
        "visible": boolean(o.get("visible"), true),
        "locked": boolean(o.get("locked"), false),
        "opacity": num(o.get("opacity"), 0.0, 1.0, 1.0),
        "layouts": layouts,
    }))
}

/// Edition codes of run-sheet verses (`EDITION_CODE` of `model.ts`): 1–40 of A–Z, a–z, 0–9, `_`, `-`.
fn valid_edition_code(v: &str) -> bool {
    !v.is_empty() && v.len() <= 40 && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A canon id as JavaScript sees it: an integer number within the canon (`1.0` counts, `1.5` not).
fn canon(v: &Value) -> Option<i64> {
    let x = v.as_f64()?;
    (x.fract() == 0.0 && x >= MIN_CANON as f64 && x <= MAX_CANON as f64).then_some(x as i64)
}

/// An integer within [lo, hi] as JavaScript sees it (`intIn` of `model.ts`): `1.0` counts, `1.5` not.
fn int_in(v: Option<&Value>, lo: i64, hi: i64) -> Option<i64> {
    let x = v?.as_f64()?;
    (x.fract() == 0.0 && x >= lo as f64 && x <= hi as f64).then_some(x as i64)
}

/// Ids of the documents and cues an entry was built from (`GROUP_ID` of `model.ts`): 1–64 of
/// A–Z, a–z, 0–9, `_`, `.`, `:`, `-`.
fn group_id(v: &str) -> bool {
    !v.is_empty() && v.len() <= 64 && v.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'))
}

/// Canon ranges of verse, compare and plan entries (`cleanRanges`): one book per range, in order.
fn clean_ranges(v: Option<&Value>) -> Vec<Value> {
    let mut ranges: Vec<Value> = Vec::new();
    if let Some(Value::Array(list)) = v {
        for r in list {
            if ranges.len() >= MAX_RUN_RANGES {
                break;
            }
            let Some([a, b]) = r.as_array().map(Vec::as_slice).and_then(|x| <&[Value; 2]>::try_from(x).ok()) else { continue };
            let (Some(from), Some(to)) = (canon(a), canon(b)) else { continue };
            if to < from || from / 1_000_000 != to / 1_000_000 {
                continue;
            }
            ranges.push(json!([from, to]));
        }
    }
    ranges
}

/// Strings of a list (`strings`): at most `max` of them, each cut to `chars`.
fn strings(v: Option<&Value>, max: usize, chars: usize) -> Vec<String> {
    match v {
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).take(max).map(|s| s.chars().take(chars).collect()).collect(),
        _ => Vec::new(),
    }
}

/// The payload of a run-sheet entry (`RUN_KINDS` in `model.ts`, one arm per kind); `None` when it
/// cannot be repaired or the kind is unknown. Unknown fields are dropped: a quote keeps its
/// reference and two labels, never a text.
fn clean_run_payload(o: &Map<String, Value>, id: &str) -> Option<Value> {
    match str_of(o.get("kind"))? {
        "verse" => {
            let edition = str_of(o.get("edition")).filter(|e| valid_edition_code(e))?;
            let ranges = clean_ranges(o.get("ranges"));
            (!ranges.is_empty()).then(|| json!({ "id": id, "kind": "verse", "ranges": ranges, "edition": edition }))
        }
        "quiz" => {
            let options = strings(o.get("options"), MAX_QUIZ_OPTIONS, MAX_QUIZ_OPTION);
            if options.len() < 2 {
                return None;
            }
            let answer = js_round(num(o.get("answer"), 0.0, (options.len() - 1) as f64, 0.0)) as u64;
            Some(json!({ "id": id, "kind": "quiz", "question": text(o.get("question"), MAX_QUIZ_QUESTION), "options": options, "answer": answer }))
        }
        "point" => {
            let (number, title, sub) = (text(o.get("number"), MAX_RUN_TAG), text(o.get("title"), MAX_RUN_TITLE), text(o.get("sub"), MAX_RUN_LINE));
            (!(number.is_empty() && title.is_empty() && sub.is_empty())).then(|| json!({ "id": id, "kind": "point", "number": number, "title": title, "sub": sub }))
        }
        "outline" => {
            let points = strings(o.get("points"), MAX_OUTLINE_POINTS, MAX_RUN_TITLE);
            if points.is_empty() {
                return None;
            }
            let active = int_in(o.get("active"), 0, points.len() as i64 - 1);
            Some(json!({ "id": id, "kind": "outline", "title": text(o.get("title"), MAX_RUN_TITLE), "points": points, "active": active }))
        }
        "text" => {
            let (title, body) = (text(o.get("title"), MAX_RUN_TITLE), text(o.get("text"), MAX_TEXT));
            (!(title.is_empty() && body.is_empty())).then(|| json!({ "id": id, "kind": "text", "title": title, "text": body, "source": text(o.get("source"), MAX_RUN_TITLE) }))
        }
        "quote" => {
            let work_id = int_in(o.get("workId"), 1, MAX_REF_NUMBER)?;
            let block_id = int_in(o.get("blockId"), 0, MAX_REF_NUMBER)?;
            let start = int_in(o.get("start"), 0, MAX_REF_NUMBER);
            // An end at or before the start: to the end of the block.
            let end = int_in(o.get("end"), 0, MAX_REF_NUMBER).filter(|e| start.is_none_or(|s| *e > s));
            Some(json!({ "id": id, "kind": "quote", "workId": work_id, "blockId": block_id, "start": start, "end": end, "author": text(o.get("author"), MAX_RUN_LABEL), "work": text(o.get("work"), MAX_RUN_TITLE) }))
        }
        "word" => {
            let lemma = text(o.get("lemma"), MAX_RUN_LABEL);
            if lemma.is_empty() {
                return None;
            }
            Some(json!({
                "id": id,
                "kind": "word",
                "lemma": lemma,
                "hebrew": boolean(o.get("hebrew"), false),
                "translit": text(o.get("translit"), MAX_RUN_LABEL),
                "strong": text(o.get("strong"), MAX_RUN_TAG),
                "gloss": text(o.get("gloss"), MAX_RUN_LABEL),
                "meaning": text(o.get("meaning"), MAX_WORD_MEANING),
                "licence": text(o.get("licence"), MAX_RUN_TITLE),
            }))
        }
        "compare" => {
            let ranges = clean_ranges(o.get("ranges"));
            let mut editions: Vec<&str> = Vec::new();
            if let Some(Value::Array(a)) = o.get("editions") {
                for e in a.iter().filter_map(Value::as_str).filter(|e| valid_edition_code(e)) {
                    if editions.len() >= MAX_COMPARE_EDITIONS {
                        break;
                    }
                    if !editions.contains(&e) {
                        editions.push(e);
                    }
                }
            }
            (!ranges.is_empty() && editions.len() >= 2).then(|| json!({ "id": id, "kind": "compare", "ranges": ranges, "editions": editions }))
        }
        "person" => {
            let name = text(o.get("name"), MAX_RUN_LABEL);
            if name.is_empty() {
                return None;
            }
            Some(json!({ "id": id, "kind": "person", "name": name, "dates": text(o.get("dates"), MAX_RUN_LABEL), "role": text(o.get("role"), MAX_RUN_TITLE), "portrait": id_or_null(o.get("portrait")) }))
        }
        "timeline" => {
            let events: Vec<Value> = match o.get("events") {
                Some(Value::Array(a)) => a
                    .iter()
                    .filter_map(Value::as_object)
                    .filter_map(|e| int_in(e.get("year"), MIN_YEAR, MAX_YEAR).map(|year| (year, e)))
                    .take(MAX_TIMELINE_EVENTS)
                    .map(|(year, e)| json!({ "year": year, "label": text(e.get("label"), MAX_RUN_LABEL) }))
                    .collect(),
                _ => Vec::new(),
            };
            if events.is_empty() {
                return None;
            }
            let focus = js_round(num(o.get("focus"), 0.0, (events.len() - 1) as f64, 0.0)) as u64;
            Some(json!({ "id": id, "kind": "timeline", "title": text(o.get("title"), MAX_RUN_TITLE), "events": events, "focus": focus }))
        }
        "picture" => {
            let media_id = str_of(o.get("mediaId")).filter(|m| valid_id(m))?;
            Some(json!({ "id": id, "kind": "picture", "mediaId": media_id, "caption": text(o.get("caption"), MAX_RUN_TITLE), "credit": text(o.get("credit"), MAX_RUN_TITLE) }))
        }
        "dossier" => {
            let dossier_id = str_of(o.get("dossierId")).filter(|d| valid_id(d))?;
            Some(json!({
                "id": id,
                "kind": "dossier",
                "dossierId": dossier_id,
                "title": text(o.get("title"), MAX_RUN_TITLE),
                "question": text(o.get("question"), MAX_RUN_LINE),
                "reference": text(o.get("reference"), MAX_RUN_LABEL),
            }))
        }
        "plan" => {
            let readings = clean_ranges(o.get("readings"));
            (!readings.is_empty()).then(|| json!({ "id": id, "kind": "plan", "plan": text(o.get("plan"), MAX_RUN_LABEL), "day": js_round(num(o.get("day"), 1.0, MAX_PLAN_DAY, 1.0)) as u64, "readings": readings }))
        }
        "slide" => {
            let deck_id = str_of(o.get("deckId")).filter(|d| valid_id(d))?;
            Some(json!({ "id": id, "kind": "slide", "deckId": deck_id, "index": js_round(num(o.get("index"), 0.0, MAX_SLIDE_INDEX as f64, 0.0)) as u64 }))
        }
        _ => None,
    }
}

/// `group` of an entry (`cleanGroup`): a document id is needed; the rest gets defaults.
fn clean_group(v: Option<&Value>) -> Option<Value> {
    let o = v?.as_object()?;
    let doc_id = str_of(o.get("docId")).filter(|d| group_id(d))?;
    let planned = if is_nullish(o.get("plannedS")) { Value::Null } else { json!(js_round(num(o.get("plannedS"), 0.0, MAX_VIDEO_S, 0.0)) as u64) };
    Some(json!({ "docId": doc_id, "cueId": str_of(o.get("cueId")).filter(|c| group_id(c)).unwrap_or_default(), "title": text(o.get("title"), MAX_RUN_LABEL), "plannedS": planned }))
}

/// A run-sheet entry (`cleanRunItem`): a valid id, a known kind and its payload with the
/// envelope's `group` and `notes` (left out when missing or empty); `None` when it cannot be
/// repaired or the kind is unknown.
fn clean_run_item(v: &Value) -> Option<Value> {
    let o = v.as_object()?;
    let id = str_of(o.get("id")).filter(|id| valid_id(id))?;
    let mut item = clean_run_payload(o, id)?;
    if let Some(group) = clean_group(o.get("group")) {
        item["group"] = group;
    }
    let notes = text(o.get("notes"), MAX_RUN_NOTES);
    if !notes.is_empty() {
        item["notes"] = Value::String(notes);
    }
    Some(item)
}

/// The show's look (`cleanLook`): defaults for what is missing or broken.
fn clean_look(v: &Value) -> Value {
    let empty = Map::new();
    let o = v.as_object().unwrap_or(&empty);
    json!({ "style": one_of(o.get("style"), VERSE_STYLES, "ink"), "lowerThirdS": js_round(num(o.get("lowerThirdS"), 0.0, MAX_LOWER_THIRD_S as f64, 0.0)) as u64 })
}

/// Keeps the first entry per id, at most `max` entries; logs what was dropped (`uniqueList`).
fn unique_list(raw: Option<&Value>, max: usize, repairs: &mut Vec<String>, at: &str, mut clean: impl FnMut(&Value, &str, &mut Vec<String>) -> Option<Value>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let mut seen = HashSet::new();
    let list: &[Value] = match raw {
        Some(Value::Array(a)) => a,
        None => &[],
        Some(_) => {
            repairs.push(format!("{at}: not a list"));
            &[]
        }
    };
    for (i, v) in list.iter().enumerate() {
        let here = format!("{at}[{i}]");
        let Some(item) = clean(v, &here, repairs) else {
            repairs.push(format!("{here}: dropped"));
            continue;
        };
        let id = item["id"].as_str().unwrap_or_default().to_string();
        if seen.contains(&id) {
            repairs.push(format!("{here}: duplicate id dropped"));
            continue;
        }
        if out.len() >= max {
            repairs.push(format!("{here}: over the limit of {max}"));
            continue;
        }
        seen.insert(id);
        out.push(item);
    }
    out
}

/// What [`check_show`] found.
#[derive(Debug, Clone, PartialEq)]
pub enum ShowCheck {
    /// A show of the current schema, repaired; `repairs` lists what changed (English, for the log).
    Ok { show: Value, repairs: Vec<String> },
    NotAShow,
    /// Written by a newer app: never overwrite it.
    NewerSchema,
}

/// The schema of a show, if it has a valid one (an integer ≥ 1).
fn schema_of(raw: &Value) -> Option<f64> {
    let s = raw.as_object()?.get("schema")?.as_f64()?;
    (s.fract() == 0.0 && s >= 1.0).then_some(s)
}

/// Validates a show and repairs what it can, like `checkShow`: unknown or broken entries are
/// dropped, numbers clamped, sizes made even, references checked, limits enforced.
pub fn check_show(raw: &Value) -> ShowCheck {
    let Some(schema) = schema_of(raw) else { return ShowCheck::NotAShow };
    if schema > SHOW_SCHEMA as f64 {
        return ShowCheck::NewerSchema;
    }
    // Schema 1 is the first: nothing to migrate yet.
    let v = raw.as_object().expect("checked by schema_of");
    let mut repairs = Vec::new();

    let mut formats = unique_list(v.get("formats"), MAX_FORMATS, &mut repairs, "formats", |f, _, _| clean_format(f));
    if formats.is_empty() {
        formats.push(json!({ "id": "landscape", "name": "", "base": { "w": 1280, "h": 720 }, "output": { "w": 1280, "h": 720 }, "fps": 30, "videoKbps": 4500, "active": true }));
        repairs.push("formats: none, 16:9 added".into());
    }
    let mut active = 0;
    for f in &mut formats {
        if f["active"] == Value::Bool(true) {
            active += 1;
            if active > MAX_ACTIVE_FORMATS {
                f["active"] = Value::Bool(false);
                repairs.push(format!("formats.{}: over {MAX_ACTIVE_FORMATS} active, turned off", f["id"].as_str().unwrap_or_default()));
            }
        }
    }
    if active == 0 {
        formats[0]["active"] = Value::Bool(true);
        repairs.push(format!("formats.{}: none active, turned on", formats[0]["id"].as_str().unwrap_or_default()));
    }

    let sources = unique_list(v.get("sources"), MAX_SOURCES, &mut repairs, "sources", |s, at, repairs| with_filters(clean_source(s), s, at, repairs));
    let source_ids: HashSet<String> = sources.iter().filter_map(|s| s["id"].as_str().map(str::to_string)).collect();
    let format_ids: HashSet<String> = formats.iter().filter_map(|f| f["id"].as_str().map(str::to_string)).collect();
    let mut scenes = unique_list(v.get("scenes"), MAX_SCENES, &mut repairs, "scenes", |s, at, repairs| {
        let o = s.as_object()?;
        let id = str_of(o.get("id")).filter(|id| valid_id(id))?;
        let items = unique_list(o.get("items"), MAX_ITEMS, repairs, &format!("{at}.items"), |item, item_at, repairs| clean_item(item, &source_ids, &format_ids, repairs, item_at));
        Some(json!({ "id": id, "name": text(o.get("name"), MAX_NAME), "items": items }))
    });
    if scenes.is_empty() {
        scenes.push(json!({ "id": "scene-1", "name": "", "items": [] }));
        repairs.push("scenes: none, an empty scene added".into());
    }
    let mut program = str_of(v.get("programSceneId")).unwrap_or_default().to_string();
    if !scenes.iter().any(|s| s["id"].as_str() == Some(program.as_str())) {
        program = scenes[0]["id"].as_str().unwrap_or_default().to_string();
        repairs.push("programSceneId: unknown, first scene used".into());
    }
    let run_sheet = unique_list(v.get("runSheet"), MAX_RUN_ITEMS, &mut repairs, "runSheet", |r, _, _| clean_run_item(r));
    let mut show = json!({ "schema": SHOW_SCHEMA, "formats": formats, "sources": sources, "scenes": scenes, "programSceneId": program });
    // Only written when it has entries, like `checkShow`.
    if !run_sheet.is_empty() {
        show["runSheet"] = Value::Array(run_sheet);
    }
    // The audio mixer's settings: only kept when the show has them (absent = the default mix).
    if let Some(audio) = v.get("audio").and_then(|a| clean_audio(a, &source_ids, &mut repairs)) {
        show["audio"] = audio;
    }
    // Only written when the show has studio settings, so older shows keep their shape.
    if let Some(raw) = v.get("studio") {
        let scene_ids: HashSet<&str> = scenes.iter().filter_map(|s| s["id"].as_str()).collect();
        show["studio"] = clean_studio(raw, &scene_ids, &program, &mut repairs);
    }
    // The look (package S3): only written when the show has one, like `checkShow`.
    if let Some(raw) = v.get("look") {
        show["look"] = clean_look(raw);
    }
    // Recording settings (package K, `model.ts::ShowRecording`): kept only when the show has them.
    if let Some(Value::Object(r)) = v.get("recording") {
        show["recording"] = json!({ "formats": one_of(r.get("formats"), RECORD_FORMATS, "primary") });
    }
    ShowCheck::Ok { show, repairs }
}

// ---------------------------------------------------------------------------------------------
// Studio mode (port of `src/live/scene/model.ts::cleanStudio`, package I).

/// `model.ts::TRANSITION_KINDS`, `SLIDE_DIRECTIONS` and the length of a transition.
const TRANSITION_KINDS: &[&str] = &["cut", "fade", "slide"];
const SLIDE_DIRECTIONS: &[&str] = &["left", "right", "up", "down"];
pub const MIN_TRANSITION_MS: f64 = 50.0;
pub const MAX_TRANSITION_MS: f64 = 5000.0;
pub const DEFAULT_TRANSITION_MS: f64 = 300.0;

/// `model.ts::cleanStudio`: studio mode, transition and panic scene with their defaults; an
/// unknown preview scene becomes the program scene, an unknown panic scene none.
fn clean_studio(v: &Value, scene_ids: &HashSet<&str>, program: &str, repairs: &mut Vec<String>) -> Value {
    let empty = Map::new();
    let o = v.as_object().unwrap_or_else(|| {
        repairs.push("studio: not an object, defaults used".into());
        &empty
    });
    let t = o.get("transition").and_then(Value::as_object).unwrap_or(&empty);
    let preview = match str_of(o.get("previewSceneId")) {
        Some(id) if scene_ids.contains(id) => id.to_string(),
        _ => {
            if o.contains_key("previewSceneId") {
                repairs.push("studio.previewSceneId: unknown, program scene used".into());
            }
            program.to_string()
        }
    };
    let panic = match o.get("panicSceneId") {
        Some(Value::String(id)) if scene_ids.contains(id.as_str()) => Value::String(id.clone()),
        None | Some(Value::Null) => Value::Null,
        Some(_) => {
            repairs.push("studio.panicSceneId: unknown, none".into());
            Value::Null
        }
    };
    json!({
        "on": boolean(o.get("on"), false),
        "previewSceneId": preview,
        "transition": {
            "kind": one_of(t.get("kind"), TRANSITION_KINDS, "cut"),
            "ms": js_round(num(t.get("ms"), MIN_TRANSITION_MS, MAX_TRANSITION_MS, DEFAULT_TRANSITION_MS)) as u32,
            "direction": one_of(t.get("direction"), SLIDE_DIRECTIONS, "left"),
        },
        "panicSceneId": panic,
    })
}

// ---------------------------------------------------------------------------------------------
// Audio mixer (port of `src/live/audio/model.ts::cleanAudioMix`, package H).

pub const MAX_AUDIO_CHANNELS: usize = 16;
pub const MAX_AUDIO_FILTERS: usize = 12;
const MAX_SYNC_MS: f64 = 2000.0;
const SILENT_DB: f64 = -100.0;
const MAX_FADER_DB: f64 = 10.0;
const MAX_DEVICE_ID: usize = 256;
const CHANNEL_KINDS: &[&str] = &["device", "source", "media", "tone"];
const MONITOR_MODES: &[&str] = &["off", "monitor", "both"];

/// A filter parameter: `(name, min, max, default)`.
type FilterParam = (&'static str, f64, f64, f64);

/// `model.ts::FILTER_PARAMS`: per filter kind its parameters.
const FILTER_PARAMS: &[(&str, &[FilterParam])] = &[
    ("suppress", &[]),
    ("gate", &[("openDb", -96.0, 0.0, -26.0), ("closeDb", -96.0, 0.0, -32.0), ("attackMs", 0.0, 500.0, 25.0), ("holdMs", 0.0, 1000.0, 200.0), ("releaseMs", 0.0, 2000.0, 150.0)]),
    ("compressor", &[("ratio", 1.0, 32.0, 10.0), ("thresholdDb", -60.0, 0.0, -18.0), ("attackMs", 0.0, 500.0, 6.0), ("releaseMs", 1.0, 1000.0, 60.0), ("outputDb", -32.0, 32.0, 0.0)]),
    ("limiter", &[("thresholdDb", -60.0, 0.0, -6.0), ("releaseMs", 1.0, 1000.0, 60.0)]),
    ("gain", &[("gainDb", -30.0, 30.0, 0.0)]),
    ("eq", &[("lowDb", -20.0, 20.0, 0.0), ("midDb", -20.0, 20.0, 0.0), ("highDb", -20.0, 20.0, 0.0)]),
];

fn clean_filter(v: &Value) -> Option<Value> {
    let o = v.as_object()?;
    let id = str_of(o.get("id")).filter(|id| valid_id(id))?;
    let kind = str_of(o.get("kind"))?;
    let (kind, params) = FILTER_PARAMS.iter().find(|(k, _)| *k == kind)?;
    let mut f = json!({ "id": id, "kind": kind, "on": boolean(o.get("on"), true) });
    for (name, lo, hi, def) in params.iter() {
        f[*name] = json!(num(o.get(*name), *lo, *hi, *def));
    }
    // A gate closes at or below the level it opens at.
    if *kind == "gate" && f["closeDb"].as_f64() > f["openDb"].as_f64() {
        f["closeDb"] = f["openDb"].clone();
    }
    Some(f)
}

fn clean_channel(v: &Value, source_ids: &HashSet<String>, repairs: &mut Vec<String>, at: &str) -> Option<Value> {
    let o = v.as_object()?;
    let id = str_of(o.get("id")).filter(|id| valid_id(id))?;
    let kind = str_of(o.get("kind")).and_then(|k| CHANNEL_KINDS.iter().find(|c| **c == k))?;
    let filters = unique_list(o.get("filters"), MAX_AUDIO_FILTERS, repairs, &format!("{at}.filters"), |f, _, _| clean_filter(f));
    let mut c = json!({
        "id": id,
        "kind": kind,
        "name": text(o.get("name"), MAX_NAME),
        "volumeDb": num(o.get("volumeDb"), SILENT_DB, MAX_FADER_DB, 0.0),
        "gainDb": num(o.get("gainDb"), -20.0, 30.0, 0.0),
        "muted": boolean(o.get("muted"), false),
        "monitor": one_of(o.get("monitor"), MONITOR_MODES, "off"),
        "pan": num(o.get("pan"), -1.0, 1.0, 0.0),
        "mono": boolean(o.get("mono"), false),
        "syncMs": js_round(num(o.get("syncMs"), 0.0, MAX_SYNC_MS, 0.0)),
        "filters": filters,
    });
    match *kind {
        "device" => {
            c["deviceId"] = json!(text(o.get("deviceId"), MAX_DEVICE_ID));
            c["processing"] = json!(boolean(o.get("processing"), true));
        }
        // The sound of a source that is no longer in the show goes with it.
        "source" => {
            let source = str_of(o.get("sourceId")).filter(|s| valid_id(s) && source_ids.contains(*s))?;
            c["sourceId"] = json!(source);
        }
        "media" => {
            c["mediaId"] = id_or_null(o.get("mediaId"));
            c["loop"] = json!(boolean(o.get("loop"), true));
        }
        _ => {
            c["frequency"] = json!(js_round(num(o.get("frequency"), 20.0, 20_000.0, 1000.0)));
            c["levelDb"] = json!(num(o.get("levelDb"), -60.0, 0.0, -18.0));
        }
    }
    Some(c)
}

/// `show.audio`: not an object → dropped (the default mix applies); channels cleaned, at most one
/// per source, limits enforced.
fn clean_audio(raw: &Value, source_ids: &HashSet<String>, repairs: &mut Vec<String>) -> Option<Value> {
    let Some(o) = raw.as_object() else {
        repairs.push("audio: not an object, dropped".into());
        return None;
    };
    let listed = unique_list(o.get("channels"), MAX_AUDIO_CHANNELS, repairs, "audio.channels", |c, at, repairs| clean_channel(c, source_ids, repairs, at));
    let mut channels = Vec::new();
    let mut by_source = HashSet::new();
    for c in listed {
        if let Some(source) = c.get("sourceId").and_then(Value::as_str) {
            if !by_source.insert(source.to_string()) {
                repairs.push(format!("audio.channels.{}: second channel of source {source} dropped", c["id"].as_str().unwrap_or_default()));
                continue;
            }
        }
        channels.push(c);
    }
    let m = o.get("master").and_then(Value::as_object);
    let get = |k: &str| m.and_then(|m| m.get(k));
    let master = json!({
        "volumeDb": num(get("volumeDb"), SILENT_DB, MAX_FADER_DB, 0.0),
        "limiter": boolean(get("limiter"), true),
        "limitDb": num(get("limitDb"), -20.0, 0.0, -1.0),
        "monitorDb": num(get("monitorDb"), SILENT_DB, MAX_FADER_DB, 0.0),
    });
    Some(json!({ "channels": channels, "master": master }))
}

// ---------------------------------------------------------------------------------------------
// Show files.

/// A show file: the show and what the show list needs. The show is checked when written; a file
/// of a newer app keeps whatever its show holds (read-only here).
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShowFile {
    #[serde(default)]
    name: String,
    #[serde(default)]
    updated_at: i64,
    show: Value,
}

/// An entry of the show list.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowMeta {
    pub id: String,
    pub name: String,
    /// Milliseconds since 1970.
    pub updated_at: i64,
    pub scenes: usize,
    /// Written by a newer app: listed, but neither loaded, saved nor renamed here.
    pub read_only: bool,
}

/// A loaded show. `show` is `None` when the file is read-only.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedShow {
    #[serde(flatten)]
    pub meta: ShowMeta,
    pub show: Option<Value>,
    /// What loading repaired (English, for the log).
    pub repairs: Vec<String>,
}

/// A show that uses a media item (`media_users`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowRef {
    pub id: String,
    pub name: String,
}

fn clean_name(name: &str) -> String {
    name.chars().filter(|c| !c.is_control()).take(MAX_NAME).collect::<String>().trim().to_string()
}

fn show_path(dir: &Path, id: &str) -> Result<PathBuf, LiveError> {
    if !valid_id(id) {
        return Err(err("invalid show id"));
    }
    Ok(dir.join(format!("{id}.json")))
}

fn read_file(path: &Path) -> Result<ShowFile, LiveError> {
    let bytes = crate::fileio::read_capped(path, MAX_FILE_BYTES).map_err(|e| if crate::fileio::is_too_large(&e) { err("file too large") } else { LiveError::Io(e) })?;
    serde_json::from_slice(&bytes).map_err(|e| err(format!("damaged file: {e}")))
}

fn meta_of(id: &str, file: &ShowFile) -> ShowMeta {
    let read_only = schema_of(&file.show).is_some_and(|s| s > SHOW_SCHEMA as f64);
    let scenes = file.show.get("scenes").and_then(Value::as_array).map_or(0, Vec::len);
    ShowMeta { id: id.to_string(), name: clean_name(&file.name), updated_at: file.updated_at, scenes, read_only }
}

/// The shows of `dir`, newest first (unreadable files are left out).
pub fn list(dir: &Path) -> Vec<ShowMeta> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<ShowMeta> = entries
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            let id = path.file_stem()?.to_str()?.to_string();
            (path.extension()? == "json" && valid_id(&id)).then_some((id, path))
        })
        .take(MAX_LISTED * 2)
        .filter_map(|(id, path)| read_file(&path).ok().map(|f| meta_of(&id, &f)))
        .collect();
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));
    out.truncate(MAX_LISTED);
    out
}

/// Loads a show: checked and repaired, or without content when a newer app wrote it.
pub fn load(dir: &Path, id: &str) -> Result<LoadedShow, LiveError> {
    let file = read_file(&show_path(dir, id)?)?;
    let meta = meta_of(id, &file);
    if meta.read_only {
        return Ok(LoadedShow { meta, show: None, repairs: Vec::new() });
    }
    match check_show(&file.show) {
        ShowCheck::Ok { show, repairs } => Ok(LoadedShow { meta, show: Some(show), repairs }),
        ShowCheck::NewerSchema => Ok(LoadedShow { meta: ShowMeta { read_only: true, ..meta }, show: None, repairs: Vec::new() }),
        ShowCheck::NotAShow => Err(err("damaged file: not a show")),
    }
}

/// The show opened last; when that file is gone, the newest show; `None` without shows.
pub fn last_id(dir: &Path) -> Option<String> {
    let last = fs::read_to_string(dir.join(LAST_FILE)).ok().map(|s| s.trim().to_string());
    if let Some(id) = last.filter(|id| valid_id(id) && dir.join(format!("{id}.json")).is_file()) {
        return Some(id);
    }
    list(dir).into_iter().next().map(|m| m.id)
}

/// Remembers the show opened last (best effort: a lost note only reopens the newest show).
pub fn set_last(dir: &Path, id: &str) {
    if valid_id(id) {
        if let Err(e) = crate::fileio::write_atomic(&dir.join(LAST_FILE), id.as_bytes()) {
            log::warn!("live: last show not remembered: {e}");
        }
    }
}

/// The file of `id` if one exists that may be replaced: a file of a newer app may not.
fn existing_writable(path: &Path) -> Result<Option<ShowFile>, LiveError> {
    if !path.exists() {
        return Ok(None);
    }
    match read_file(path) {
        Ok(f) if schema_of(&f.show).is_some_and(|s| s > SHOW_SCHEMA as f64) => Err(err("written by a newer version of Socinus Studio; not overwritten")),
        Ok(f) => Ok(Some(f)),
        // A damaged file cannot be loaded anyway; saving replaces it.
        Err(_) => Ok(None),
    }
}

fn write(dir: &Path, path: &Path, file: &ShowFile) -> Result<(), LiveError> {
    let bytes = serde_json::to_vec(file).map_err(|e| err(e.to_string()))?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(err("show too large"));
    }
    fs::create_dir_all(dir)?;
    crate::fileio::write_durable(path, &bytes)?;
    Ok(())
}

/// Saves a show (checked and repaired first) under `id`; `name` `None` keeps the saved name.
/// Refuses a show or a file of a newer schema. Also remembers it as the show opened last.
pub fn save(dir: &Path, id: &str, name: Option<&str>, show: &Value, now_ms: i64) -> Result<ShowMeta, LiveError> {
    let path = show_path(dir, id)?;
    let show = match check_show(show) {
        ShowCheck::Ok { show, .. } => show,
        ShowCheck::NotAShow => return Err(err("not a show")),
        ShowCheck::NewerSchema => return Err(err("written by a newer version of Socinus Studio; not saved")),
    };
    let previous = existing_writable(&path)?;
    let name = match name {
        Some(n) => clean_name(n),
        None => previous.map(|p| clean_name(&p.name)).unwrap_or_default(),
    };
    let file = ShowFile { name, updated_at: now_ms, show };
    write(dir, &path, &file)?;
    set_last(dir, id);
    Ok(meta_of(id, &file))
}

/// Renames a saved show (not one of a newer app).
pub fn rename(dir: &Path, id: &str, name: &str, now_ms: i64) -> Result<ShowMeta, LiveError> {
    let path = show_path(dir, id)?;
    let mut file = existing_writable(&path)?.ok_or_else(|| err("no such show"))?;
    file.name = clean_name(name);
    file.updated_at = now_ms;
    write(dir, &path, &file)?;
    Ok(meta_of(id, &file))
}

/// Deletes a saved show (also one of a newer app: deleting is the user's explicit choice).
pub fn delete(dir: &Path, id: &str) -> Result<(), LiveError> {
    let path = show_path(dir, id)?;
    match fs::remove_file(&path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    if fs::read_to_string(dir.join(LAST_FILE)).is_ok_and(|s| s.trim() == id) {
        let _ = fs::remove_file(dir.join(LAST_FILE));
    }
    Ok(())
}

fn mentions(v: &Value, needle: &str) -> bool {
    match v {
        Value::String(s) => s == needle,
        Value::Array(a) => a.iter().any(|x| mentions(x, needle)),
        Value::Object(o) => o.values().any(|x| mentions(x, needle)),
        _ => false,
    }
}

/// Saved shows that use the media item `media_id` anywhere (also shows of newer apps, whose
/// fields are unknown here: any string equal to the id counts; ids are 64 hex digits).
pub fn media_users(dir: &Path, media_id: &str) -> Vec<ShowRef> {
    list(dir)
        .into_iter()
        .filter(|m| show_path(dir, &m.id).ok().and_then(|p| read_file(&p).ok()).is_some_and(|f| mentions(&f.show, media_id)))
        .map(|m| ShowRef { id: m.id, name: m.name })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// A show as a file of its own (package N): export and import through the system dialogs.

/// A show read from a file the user chose.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedShow {
    pub name: String,
    pub show: Value,
    /// What the check repaired (English, for the log).
    pub repairs: Vec<String>,
}

/// Writes `show` (checked first) with its name to `path`, in the format of the show library.
pub fn export_file(path: &Path, name: &str, show: &Value, now_ms: i64) -> Result<(), LiveError> {
    let show = match check_show(show) {
        ShowCheck::Ok { show, .. } => show,
        ShowCheck::NotAShow => return Err(err("not a show")),
        ShowCheck::NewerSchema => return Err(err("written by a newer version of Socinus Studio; not saved")),
    };
    let bytes = serde_json::to_vec_pretty(&ShowFile { name: clean_name(name), updated_at: now_ms, show }).map_err(|e| err(e.to_string()))?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(err("show too large"));
    }
    crate::fileio::write_durable(path, &bytes)?;
    Ok(())
}

/// Reads a show file (an exported one, a file of the show library, or a bare show), checked and
/// repaired; refused when it is no show or a newer app wrote it.
pub fn import_file(path: &Path) -> Result<ImportedShow, LiveError> {
    let bytes = crate::fileio::read_capped(path, MAX_FILE_BYTES).map_err(|e| if crate::fileio::is_too_large(&e) { err("file too large") } else { LiveError::Io(e) })?;
    let raw: Value = serde_json::from_slice(&bytes).map_err(|_| err("damaged file: not a show"))?;
    let (name, show) = match raw.get("show") {
        Some(show) if show.is_object() => (raw.get("name").and_then(Value::as_str).map(clean_name).unwrap_or_default(), show.clone()),
        _ => (String::new(), raw),
    };
    match check_show(&show) {
        ShowCheck::Ok { show, repairs } => Ok(ImportedShow { name, show, repairs }),
        ShowCheck::NotAShow => Err(err("damaged file: not a show")),
        ShowCheck::NewerSchema => Err(err("written by a newer version of Socinus Studio")),
    }
}

/// Debug builds with the QA hook: `$SOZZINI_QA_DIR/live-show-file.txt` names the file "Export
/// show …" writes or "Import show …" reads instead of a system dialog (read once, then removed).
#[cfg(debug_assertions)]
pub fn qa_file_override() -> Option<PathBuf> {
    let file = Path::new(&std::env::var_os("SOZZINI_QA_DIR")?).join("live-show-file.txt");
    let text = fs::read_to_string(&file).ok()?;
    let _ = fs::remove_file(&file);
    Some(PathBuf::from(text.trim())).filter(|p| p.is_absolute())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Numbers as f64, so `1` and `1.0` compare equal (TS writes both as numbers).
    fn norm(v: &Value) -> Value {
        match v {
            Value::Number(n) => json!(n.as_f64().unwrap()),
            Value::Array(a) => Value::Array(a.iter().map(norm).collect()),
            Value::Object(o) => Value::Object(o.iter().map(|(k, v)| (k.clone(), norm(v))).collect()),
            other => other.clone(),
        }
    }

    /// Equal JSON, numbers within a relative 1e-12 (float parsing may differ in the last bit).
    fn same(a: &Value, b: &Value) -> bool {
        match (a, b) {
            (Value::Number(x), Value::Number(y)) => {
                let (x, y) = (x.as_f64().unwrap(), y.as_f64().unwrap());
                (x - y).abs() <= 1e-12 * x.abs().max(1.0)
            }
            (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y)),
            (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
            _ => a == b,
        }
    }

    fn ok(raw: Value) -> (Value, Vec<String>) {
        match check_show(&raw) {
            ShowCheck::Ok { show, repairs } => (show, repairs),
            other => panic!("expected a show, got {other:?}"),
        }
    }

    fn default_show() -> Value {
        let full = |fit: &str| json!({ "x": 0, "y": 0, "w": 1, "h": 1, "rotation": 0, "crop": { "l": 0, "t": 0, "r": 0, "b": 0 }, "fit": fit, "hidden": false });
        json!({
            "schema": 1,
            "formats": [
                { "id": "landscape", "name": "", "base": { "w": 1280, "h": 720 }, "output": { "w": 1280, "h": 720 }, "fps": 30, "videoKbps": 4500, "active": true },
                { "id": "portrait", "name": "", "base": { "w": 720, "h": 1280 }, "output": { "w": 720, "h": 1280 }, "fps": 30, "videoKbps": 4500, "active": false },
            ],
            "sources": [
                { "id": "camera-1", "kind": "camera", "name": "", "deviceId": "", "mirror": true },
                { "id": "verse-1", "kind": "verse", "name": "", "layout": "lowerThird", "style": "ink" },
            ],
            "scenes": [{ "id": "scene-1", "name": "", "items": [
                { "id": "item-camera", "sourceId": "camera-1", "name": "", "visible": true, "locked": false, "opacity": 1, "layouts": { "landscape": full("fill") } },
                { "id": "item-verse", "sourceId": "verse-1", "name": "", "visible": true, "locked": false, "opacity": 1, "layouts": { "landscape": full("stretch") } },
            ] }],
            "programSceneId": "scene-1",
        })
    }

    /// The cases `src/live/scene/model.test.ts` and `showParity.test.ts` check: both sides agree.
    #[test]
    fn agrees_with_the_typescript_check_on_the_shared_cases() {
        let cases: Value = serde_json::from_str(include_str!("../../../src/live/scene/check-show.cases.json")).unwrap();
        let cases = cases.as_array().unwrap();
        assert!(cases.len() >= 8, "the case file lost its cases");
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let got = check_show(&case["input"]);
            match case["expect"].as_str() {
                Some("notAShow") => assert_eq!(got, ShowCheck::NotAShow, "{name}"),
                Some("newerSchema") => assert_eq!(got, ShowCheck::NewerSchema, "{name}"),
                _ => {
                    let ShowCheck::Ok { show, mut repairs } = got else { panic!("{name}: expected a show, got {got:?}") };
                    assert!(same(&show, &case["expect"]["show"]), "{name}:\n{show}\n!=\n{}", case["expect"]["show"]);
                    let mut want: Vec<String> = case["expect"]["repairs"].as_array().unwrap().iter().map(|r| r.as_str().unwrap().to_string()).collect();
                    repairs.sort();
                    want.sort();
                    assert_eq!(repairs, want, "{name}");
                }
            }
        }
    }

    /// The limits here are the limits of `model.ts` (a change there must reach this file).
    #[test]
    fn limits_match_the_typescript_model() {
        let ts = include_str!("../../../src/live/scene/model.ts");
        let constant = |name: &str| -> u64 {
            let line = ts.lines().find(|l| l.starts_with(&format!("export const {name} = "))).unwrap_or_else(|| panic!("{name} missing in model.ts"));
            line.split('=').nth(1).unwrap().trim().trim_end_matches(';').replace('_', "").parse().unwrap()
        };
        assert_eq!(constant("SHOW_SCHEMA"), SHOW_SCHEMA as u64);
        for (name, v) in [("MAX_FORMATS", MAX_FORMATS), ("MAX_ACTIVE_FORMATS", MAX_ACTIVE_FORMATS), ("MAX_SOURCES", MAX_SOURCES), ("MAX_SCENES", MAX_SCENES), ("MAX_ITEMS", MAX_ITEMS), ("MAX_NAME", MAX_NAME), ("MAX_TEXT", MAX_TEXT), ("MAX_MEDIA_IDS", MAX_MEDIA_IDS), ("MAX_COLOUR_STOPS", MAX_COLOUR_STOPS), ("MAX_RUN_ITEMS", MAX_RUN_ITEMS), ("MAX_RUN_RANGES", MAX_RUN_RANGES), ("MAX_QUIZ_OPTIONS", MAX_QUIZ_OPTIONS), ("MAX_QUIZ_QUESTION", MAX_QUIZ_QUESTION), ("MAX_QUIZ_OPTION", MAX_QUIZ_OPTION), ("MAX_RUN_NOTES", MAX_RUN_NOTES), ("MAX_RUN_TITLE", MAX_RUN_TITLE), ("MAX_RUN_LINE", MAX_RUN_LINE), ("MAX_RUN_LABEL", MAX_RUN_LABEL), ("MAX_RUN_TAG", MAX_RUN_TAG), ("MAX_WORD_MEANING", MAX_WORD_MEANING), ("MAX_OUTLINE_POINTS", MAX_OUTLINE_POINTS), ("MAX_TIMELINE_EVENTS", MAX_TIMELINE_EVENTS), ("MAX_COMPARE_EDITIONS", MAX_COMPARE_EDITIONS), ("MAX_SLIDE_INDEX", MAX_SLIDE_INDEX), ("MAX_LOWER_THIRD_S", MAX_LOWER_THIRD_S)] {
            assert_eq!(constant(name), v as u64, "{name}");
        }
        assert_eq!(constant("MIN_SIDE"), MIN_SIDE as u64);
        assert_eq!(constant("MAX_SIDE"), MAX_SIDE as u64);
        assert_eq!(constant("MAX_VIDEO_S"), MAX_VIDEO_S as u64);
        assert_eq!(constant("MAX_REF_NUMBER"), MAX_REF_NUMBER as u64);
        assert!(ts.contains("const MAX_PLAN_DAY = 9999;") && ts.contains("const MIN_YEAR = -9999;") && ts.contains("const MAX_YEAR = 9999;"));
        assert!(ts.contains("const GROUP_ID = /^[A-Za-z0-9_.:-]{1,64}$/;"));
        assert!(ts.contains("export const CARD_PLACEMENTS: readonly CardPlacement[] = ['lowerThird', 'side', 'full'];"));
        assert!(ts.contains("const MAX_EXTENT = 10;") && ts.contains("const MIN_FRACTION = 1e-4;"));
        assert!(include_str!("../../../src/live/scene/transform.ts").contains("export const MIN_VISIBLE = 0.02;"));
        assert!(ts.contains("export const SCREEN_SURFACES: readonly ScreenSurface[] = ['any', 'monitor', 'window'];"));
        assert!(ts.contains("export const RECORD_FORMATS: readonly RecordFormats[] = ['primary', 'both'];"));
        assert!(ts.contains("export const SCREEN_MAX_HEIGHTS: readonly number[] = [0, 720, 1080, 1440, 2160];"));
        assert_eq!(constant("MIN_TRANSITION_MS"), MIN_TRANSITION_MS as u64);
        assert_eq!(constant("MAX_TRANSITION_MS"), MAX_TRANSITION_MS as u64);
        assert_eq!(constant("DEFAULT_TRANSITION_MS"), DEFAULT_TRANSITION_MS as u64);
        assert!(ts.contains("export const TRANSITION_KINDS: readonly TransitionKind[] = ['cut', 'fade', 'slide'];"));
        assert!(ts.contains("export const SLIDE_DIRECTIONS: readonly SlideDirection[] = ['left', 'right', 'up', 'down'];"));
        assert!(ts.contains("export const DEFAULT_TRANSITION: Transition = { kind: 'cut', ms: DEFAULT_TRANSITION_MS, direction: 'left' };"));
    }

    /// The audio limits and filter table here are those of `src/live/audio/model.ts`.
    #[test]
    fn audio_limits_match_the_typescript_model() {
        let ts = include_str!("../../../src/live/audio/model.ts");
        let constant = |name: &str| -> f64 {
            let line = ts.lines().find(|l| l.starts_with(&format!("export const {name} = "))).unwrap_or_else(|| panic!("{name} missing in audio/model.ts"));
            line.split('=').nth(1).unwrap().trim().trim_end_matches(';').replace('_', "").parse().unwrap()
        };
        assert_eq!(constant("MAX_CHANNELS"), MAX_AUDIO_CHANNELS as f64);
        assert_eq!(constant("MAX_FILTERS"), MAX_AUDIO_FILTERS as f64);
        assert_eq!(constant("MAX_SYNC_MS"), MAX_SYNC_MS);
        assert_eq!(constant("SILENT_DB"), SILENT_DB);
        assert_eq!(constant("MAX_FADER_DB"), MAX_FADER_DB);
        assert!(ts.contains("const MAX_DEVICE_ID = 256;"));
        let fmt = |v: f64| if v.fract() == 0.0 { format!("{}", v as i64) } else { format!("{v}") };
        for (kind, params) in FILTER_PARAMS {
            let table = params.iter().map(|(n, lo, hi, def)| format!("{n}: [{}, {}, {}]", fmt(*lo), fmt(*hi), fmt(*def))).collect::<Vec<_>>().join(", ");
            let line = if table.is_empty() { format!("  {kind}: {{}},") } else { format!("  {kind}: {{ {table} }},") };
            assert!(ts.contains(&line), "filter table of {kind} differs: {line}");
        }
    }

    /// The video filter limits and table here are those of `src/live/filters/model.ts` (package O).
    #[test]
    fn video_filter_limits_match_the_typescript_model() {
        let ts = include_str!("../../../src/live/filters/model.ts");
        assert!(ts.contains(&format!("export const MAX_VIDEO_FILTERS = {MAX_VIDEO_FILTERS};")));
        assert!(ts.contains(&format!("export const DEFAULT_KEY_COLOUR = '{DEFAULT_KEY_COLOUR}';")));
        let modes = MASK_MODES.iter().map(|m| format!("'{m}'")).collect::<Vec<_>>().join(", ");
        assert!(ts.contains(&format!("export const MASK_MODES: readonly MaskMode[] = [{modes}];")));
        let fmt = |v: f64| if v.fract() == 0.0 { format!("{}", v as i64) } else { format!("{v}") };
        for (kind, params) in VIDEO_FILTER_PARAMS {
            let table = params.iter().map(|(n, lo, hi, def)| format!("{n}: [{}, {}, {}]", fmt(*lo), fmt(*hi), fmt(*def))).collect::<Vec<_>>().join(", ");
            assert!(ts.contains(&format!("  {kind}: {{ {table} }},")), "video filter table of {kind} differs: {table}");
        }
        let kinds = ts.split("export const VIDEO_FILTER_PARAMS = {").nth(1).unwrap().split("} as const").next().unwrap();
        assert_eq!(kinds.lines().filter(|l| l.starts_with("  ") && l.contains(": {")).count(), VIDEO_FILTER_PARAMS.len());
    }

    #[test]
    fn video_filters_are_cleaned_and_left_out_when_none() {
        let mut show = default_show();
        show["sources"] = json!([
            { "id": "c1", "kind": "colour", "colour": "#112233", "filters": [
                { "id": "k", "kind": "chromaKey", "similarity": 5000, "keyColour": "#00FF00", "smoothness": "x" },
                { "id": "k", "kind": "blur" },
                { "id": "m", "kind": "mask", "mediaId": "Bad Id", "mode": "screen", "stretch": 1 },
                { "id": "w", "kind": "wobble" },
            ] },
            { "id": "c2", "kind": "colour", "colour": "#112233", "filters": [] },
            { "id": "c3", "kind": "colour", "colour": "#112233", "filters": "blur" },
        ]);
        let (show, repairs) = ok(show);
        let f = &show["sources"][0]["filters"];
        assert_eq!(f.as_array().map(Vec::len), Some(2));
        assert_eq!(f[0]["similarity"].as_f64(), Some(1000.0));
        assert_eq!(f[0]["smoothness"].as_f64(), Some(80.0));
        assert_eq!(f[0]["spill"].as_f64(), Some(100.0));
        assert_eq!(f[0]["keyColour"], "#00ff00");
        assert_eq!(f[1]["mediaId"], Value::Null);
        assert_eq!(f[1]["mode"], "alpha");
        assert_eq!(f[1]["stretch"], false);
        assert!(show["sources"][1].get("filters").is_none());
        assert!(show["sources"][2].get("filters").is_none());
        for r in ["sources[0].filters[1]: duplicate id dropped", "sources[0].filters[3]: dropped", "sources[2].filters: not a list"] {
            assert!(repairs.iter().any(|x| x == r), "{r} missing in {repairs:?}");
        }
    }

    #[test]
    fn the_default_show_passes_unchanged() {
        let (show, repairs) = ok(default_show());
        assert_eq!(norm(&show), norm(&default_show()));
        assert!(repairs.is_empty(), "{repairs:?}");
    }

    #[test]
    fn refuses_what_is_not_a_show_and_newer_schemas() {
        for raw in [json!(null), json!([]), json!({ "schema": "1" }), json!({ "schema": 0 }), json!({ "schema": 1.5 }), json!({})] {
            assert_eq!(check_show(&raw), ShowCheck::NotAShow, "{raw}");
        }
        assert_eq!(check_show(&json!({ "schema": SHOW_SCHEMA + 1 })), ShowCheck::NewerSchema);
        // 1.0 is the integer 1.
        assert!(matches!(check_show(&json!({ "schema": 1.0 })), ShowCheck::Ok { .. }));
    }

    #[test]
    fn repairs_an_empty_show_into_a_usable_one() {
        let (show, repairs) = ok(json!({ "schema": 1 }));
        assert_eq!(show["formats"].as_array().unwrap().len(), 1);
        assert_eq!(show["formats"][0]["active"], json!(true));
        assert_eq!(show["scenes"].as_array().unwrap().len(), 1);
        assert_eq!(show["programSceneId"], show["scenes"][0]["id"]);
        assert!(!repairs.is_empty());
    }

    #[test]
    fn drops_broken_entries_dangling_references_and_layouts_of_unknown_formats() {
        let (show, _) = ok(json!({
            "schema": 1,
            "formats": [
                { "id": "landscape", "base": { "w": 1921, "h": 1080 }, "output": { "w": 1000, "h": 700 }, "fps": 90, "videoKbps": 10, "active": true },
                { "id": "landscape", "base": { "w": 1280, "h": 720 }, "active": true },
                { "id": "BAD ID", "base": { "w": 1280, "h": 720 } },
            ],
            "sources": [
                { "id": "cam", "kind": "camera", "deviceId": "abc", "mirror": "yes" },
                { "id": "cam", "kind": "image" },
                { "id": "x", "kind": "hologram" },
                { "id": "txt", "kind": "text", "text": "Hallo", "colour": "#ABCDEF", "font": "comic" },
            ],
            "scenes": [{ "id": "s1", "name": "Main", "items": [
                { "id": "i1", "sourceId": "cam", "opacity": 3, "layouts": { "landscape": { "x": 0, "y": 0, "w": 1, "h": 1, "rotation": -90, "fit": "zoom", "crop": { "l": 0.7, "r": 0.7 } }, "portrait": { "x": 0, "y": 0, "w": 1, "h": 1 } } },
                { "id": "i2", "sourceId": "gone", "layouts": {} },
                { "id": "i3", "sourceId": "txt", "layouts": { "landscape": { "x": 0, "y": 0, "w": 0 } } },
            ] }],
            "programSceneId": "nope",
        }));
        let f = show["formats"].as_array().unwrap();
        assert_eq!(f.len(), 1);
        assert_eq!(norm(&f[0]), norm(&json!({ "id": "landscape", "name": "", "base": { "w": 1922, "h": 1080 }, "output": { "w": 1246, "h": 700 }, "fps": 60, "videoKbps": 300, "active": true })));
        assert_eq!(
            norm(&show["sources"]),
            norm(&json!([
                { "id": "cam", "kind": "camera", "name": "", "deviceId": "abc", "mirror": true },
                {
                    "id": "txt", "kind": "text", "name": "", "text": "Hallo", "font": "text", "colour": "#abcdef", "background": null, "align": "start",
                    "size": 64, "bold": false, "outline": null, "outlineWidth": 4, "shadow": null, "wrap": true, "ticker": false, "tickerSpeed": 150
                },
            ]))
        );
        let items = show["scenes"][0]["items"].as_array().unwrap();
        assert_eq!(items.iter().map(|i| i["id"].as_str().unwrap()).collect::<Vec<_>>(), ["i1", "i3"]);
        assert_eq!(items[0]["opacity"], json!(1.0));
        let l = &items[0]["layouts"]["landscape"];
        assert_eq!(items[0]["layouts"].as_object().unwrap().len(), 1);
        assert_eq!((l["rotation"].as_f64(), l["fit"].as_str()), (Some(270.0), Some("fit")));
        assert!((l["crop"]["l"].as_f64().unwrap() - 0.49).abs() < 1e-12 && (l["crop"]["r"].as_f64().unwrap() - 0.49).abs() < 1e-12);
        assert_eq!(items[1]["layouts"], json!({}));
        assert_eq!(show["programSceneId"], json!("s1"));
    }

    #[test]
    fn keeps_at_most_two_formats_on_air_and_turns_one_on_when_none_is() {
        let fmt = |id: &str, active: bool| json!({ "id": id, "base": { "w": 1080, "h": 1080 }, "active": active });
        let (many, _) = ok(json!({ "schema": 1, "formats": [fmt("a", true), fmt("b", true), fmt("c", true)] }));
        let (none, _) = ok(json!({ "schema": 1, "formats": [fmt("a", false), fmt("b", false)] }));
        let active = |s: &Value| s["formats"].as_array().unwrap().iter().map(|f| f["active"].as_bool().unwrap()).collect::<Vec<_>>();
        assert_eq!(active(&many), [true, true, false]);
        assert_eq!(active(&none), [true, false]);
    }

    #[test]
    fn accepts_only_lowercase_ids_of_1_to_64_letters_digits_and_dashes() {
        assert!(valid_id("scene-1") && valid_id("123e4567-e89b-12d3-a456-426614174000"));
        for bad in ["Scene", &"a".repeat(65), "../x", "", "a b", "ä"] {
            assert!(!valid_id(bad), "{bad}");
        }
    }

    #[test]
    fn enforces_every_limit_and_drops_unknown_fields() {
        let sources: Vec<Value> = (0..MAX_SOURCES + 5).map(|i| json!({ "id": format!("s{i}"), "kind": "text", "text": "x".repeat(MAX_TEXT + 10), "name": "n".repeat(200), "secret": "dropped" })).collect();
        let items: Vec<Value> = (0..MAX_ITEMS + 3).map(|i| json!({ "id": format!("i{i}"), "sourceId": "s0", "layouts": {} })).collect();
        let scenes: Vec<Value> = (0..MAX_SCENES + 2).map(|i| json!({ "id": format!("c{i}"), "items": items })).collect();
        let formats: Vec<Value> = (0..MAX_FORMATS + 2).map(|i| json!({ "id": format!("f{i}"), "base": { "w": 99_999, "h": 1 }, "output": { "w": 3, "h": 3 } })).collect();
        let slideshow = json!({ "id": "show", "kind": "slideshow", "mediaIds": (0..MAX_MEDIA_IDS + 9).map(|i| format!("m{i}")).chain(["BAD".to_string()]).collect::<Vec<_>>() });
        let all_sources: Vec<Value> = std::iter::once(slideshow).chain(sources).collect();
        let (show, repairs) = ok(json!({ "schema": 1, "formats": formats, "sources": all_sources, "scenes": scenes, "extra": { "path": "/Users/x" } }));
        assert_eq!(show["formats"].as_array().unwrap().len(), MAX_FORMATS);
        assert_eq!(show["formats"][0]["base"], json!({ "w": 3840, "h": 160 }));
        assert_eq!(show["sources"].as_array().unwrap().len(), MAX_SOURCES);
        assert_eq!(show["sources"][0]["mediaIds"].as_array().unwrap().len(), MAX_MEDIA_IDS);
        assert_eq!(show["sources"][1]["text"].as_str().unwrap().chars().count(), MAX_TEXT);
        assert_eq!(show["sources"][1]["name"].as_str().unwrap().chars().count(), MAX_NAME);
        assert!(show["sources"][1].get("secret").is_none() && show.get("extra").is_none());
        assert_eq!(show["scenes"].as_array().unwrap().len(), MAX_SCENES);
        assert_eq!(show["scenes"][0]["items"].as_array().unwrap().len(), MAX_ITEMS);
        assert!(repairs.iter().any(|r| r == "sources[201]: over the limit of 200"), "{:?}", &repairs[..5]);
    }

    #[test]
    fn rounds_like_javascript() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(0.499_999_999_999_999_94), 0.0);
        assert_eq!(even(1921.0), 1922);
        assert_eq!(normalise_rotation(-0.0).to_bits(), 0.0f64.to_bits());
        assert_eq!(normalise_rotation(-90.0), 270.0);
        assert_eq!(normalise_rotation(720.0), 0.0);
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sstudio-live-show-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn save_and_load_round_trip_with_names_and_the_last_show() {
        let dir = temp_dir("rt");
        assert!(list(&dir).is_empty() && last_id(&dir).is_none());
        let meta = save(&dir, "first", Some("  Sunday\u{7} service  "), &default_show(), 1000).unwrap();
        assert_eq!(meta, ShowMeta { id: "first".into(), name: "Sunday service".into(), updated_at: 1000, scenes: 1, read_only: false });
        let loaded = load(&dir, "first").unwrap();
        assert_eq!(norm(loaded.show.as_ref().unwrap()), norm(&default_show()));
        assert!(loaded.repairs.is_empty());
        // Autosave (no name) keeps the name; the newest comes first; the last saved reopens.
        save(&dir, "second", Some("Other"), &default_show(), 3000).unwrap();
        save(&dir, "first", None, &json!({ "schema": 1 }), 2000).unwrap();
        assert_eq!(list(&dir).iter().map(|m| (m.id.as_str(), m.name.as_str())).collect::<Vec<_>>(), [("second", "Other"), ("first", "Sunday service")]);
        assert_eq!(last_id(&dir).as_deref(), Some("first"));
        rename(&dir, "first", "Renamed", 4000).unwrap();
        assert_eq!(load(&dir, "first").unwrap().meta.name, "Renamed");
        delete(&dir, "first").unwrap();
        // The remembered show is gone: the newest one opens.
        assert_eq!(last_id(&dir).as_deref(), Some("second"));
        assert!(load(&dir, "first").is_err());
        assert!(save(&dir, "../x", None, &default_show(), 1).is_err() && load(&dir, "A").is_err());
        assert!(save(&dir, "x", None, &json!({ "formats": [] }), 1).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn writes_only_the_checked_show() {
        let dir = temp_dir("clean");
        let mut raw = default_show();
        raw["sources"][1]["text"] = json!("In the beginning …");
        raw["sources"][0]["path"] = json!("/Users/someone/secret.mov");
        raw["formats"][0]["base"] = json!({ "w": 1281, "h": 721 });
        save(&dir, "s", Some("x"), &raw, 1).unwrap();
        let text = fs::read_to_string(dir.join("s.json")).unwrap();
        assert!(!text.contains("beginning") && !text.contains("/Users"), "{text}");
        assert!(text.contains("\"w\":1282"), "{text}");
        // No temporary file is left behind.
        assert_eq!(fs::read_dir(&dir).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count(), 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_show_of_a_newer_app_is_read_only() {
        let dir = temp_dir("newer");
        fs::create_dir_all(&dir).unwrap();
        let newer = json!({ "name": "Future", "updatedAt": 5, "show": { "schema": SHOW_SCHEMA + 1, "scenes": [{}, {}], "wormholes": true } });
        fs::write(dir.join("future.json"), serde_json::to_vec(&newer).unwrap()).unwrap();
        let loaded = load(&dir, "future").unwrap();
        assert!(loaded.meta.read_only && loaded.show.is_none());
        assert_eq!((loaded.meta.name.as_str(), loaded.meta.scenes), ("Future", 2));
        assert!(save(&dir, "future", None, &default_show(), 9).is_err());
        assert!(rename(&dir, "future", "Past", 9).is_err());
        assert!(save(&dir, "now", None, &json!({ "schema": SHOW_SCHEMA + 1 }), 9).is_err());
        // Untouched.
        assert_eq!(serde_json::from_slice::<Value>(&fs::read(dir.join("future.json")).unwrap()).unwrap(), newer);
        assert!(list(&dir)[0].read_only);
        delete(&dir, "future").unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn damaged_or_oversized_files_do_not_load_but_can_be_replaced() {
        let dir = temp_dir("broken");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("bad.json"), b"{ not json").unwrap();
        assert!(load(&dir, "bad").is_err());
        assert!(list(&dir).is_empty());
        save(&dir, "bad", None, &default_show(), 1).unwrap();
        assert!(load(&dir, "bad").is_ok());
        let big = vec![b' '; MAX_FILE_BYTES as usize + 1];
        fs::write(dir.join("big.json"), big).unwrap();
        assert!(load(&dir, "big").unwrap_err().to_string().contains("too large"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn finds_the_shows_that_use_a_media_item() {
        let dir = temp_dir("users");
        let media = "a".repeat(64);
        let mut with = default_show();
        with["sources"].as_array_mut().unwrap().push(json!({ "id": "img", "kind": "slideshow", "mediaIds": [media] }));
        save(&dir, "with", Some("Uses it"), &with, 2).unwrap();
        save(&dir, "without", Some("Does not"), &default_show(), 1).unwrap();
        assert_eq!(media_users(&dir, &media), vec![ShowRef { id: "with".into(), name: "Uses it".into() }]);
        assert!(media_users(&dir, &"b".repeat(64)).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
    #[test]
    fn a_show_goes_out_to_a_file_and_comes_back_checked() {
        let dir = temp_dir("export");
        fs::create_dir_all(&dir).unwrap();
        let raw = json!({ "schema": 1, "formats": [], "sources": [{ "id": "t", "kind": "text", "text": "Hi", "countdown": { "mode": "until", "at": "09:30" } }], "scenes": [{ "id": "s", "items": [] }], "programSceneId": "s" });
        let path = dir.join("Sunday.json");
        export_file(&path, "Sunday\u{7}", &raw, 5).unwrap();
        let back = import_file(&path).unwrap();
        assert_eq!(back.name, "Sunday");
        assert_eq!(back.repairs, Vec::<String>::new());
        assert_eq!(back.show["sources"][0]["countdown"], json!({ "mode": "until", "seconds": 300.0, "at": "09:30" }));
        // A bare show, a file of the library and broken files.
        fs::write(dir.join("bare.json"), serde_json::to_vec(&raw).unwrap()).unwrap();
        assert_eq!(import_file(&dir.join("bare.json")).unwrap().name, "");
        fs::write(dir.join("newer.json"), br#"{"name":"x","show":{"schema":99}}"#).unwrap();
        assert!(import_file(&dir.join("newer.json")).unwrap_err().to_string().contains("newer version"));
        fs::write(dir.join("junk.json"), b"{nope").unwrap();
        assert!(import_file(&dir.join("junk.json")).unwrap_err().to_string().contains("not a show"));
        fs::write(dir.join("list.json"), b"[1,2]").unwrap();
        assert!(import_file(&dir.join("list.json")).unwrap_err().to_string().contains("not a show"));
        assert!(export_file(&dir.join("no.json"), "x", &json!({ "schema": 99 }), 1).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
