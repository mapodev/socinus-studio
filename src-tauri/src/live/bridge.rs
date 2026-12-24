//! Bridge between the workspace windows and the Live Studio for studio content on air
//! (`docs/livestream/PLAN.md` §13.3 "Channels (S1)", ADR 0013). The commands are in
//! `commands/live_bridge.rs`; this module holds their state as module statics (no field on
//! `LiveState`, no line in `lib.rs`) and the bounds, as plain code the tests drive with their own
//! clock.
//!
//! - **Workspace → Live** ([`check_message`], [`Bridge::keep`]): a message is opaque JSON here
//!   (the Live Studio checks its shape), bounded in size, depth and quote references. Objects of
//!   kind `quote` and objects flagged `protected` lose their `text`, as `sanitize_deck` does for
//!   deck files (defence in depth: no protected text in transit, PLAN §13.4 no. 1); so do `verse`
//!   objects and `compare` columns whose edition is not free by Rust's own check
//!   (`policy::version_protection`), whatever the sender flagged. Each message
//!   gets a sequence number and is kept until the Live Studio acknowledges it: at most
//!   [`MAX_PENDING`] messages for at most [`PENDING_TTL`], the oldest dropped first; a `slide`
//!   frame replaces the one still waiting (package S5). So a message emitted while the Live Studio
//!   is closed or still loading is taken with `live_take_pending`.
//! - **Live → Workspace** ([`State`], [`Bridge::publish`]): the run-sheet state, labels only
//!   (typed: unknown fields are dropped, strings cut), at most [`MAX_STATE_BYTES`]; its `ack`
//!   acknowledges messages. Relayed as `live:state` at most once per [`STATE_INTERVAL`]
//!   ([`Coalescer`]); the last state of a burst always goes out.
//! - **Rates** ([`Rate`]): sends and picture puts per time span.

use std::collections::VecDeque;
use std::io::Write;
use std::sync::atomic::AtomicBool;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::content::{ContentError, Result};

/// Largest message (serialized JSON).
pub const MAX_MESSAGE_BYTES: usize = 1024 * 1024;
/// Deepest nesting of arrays and objects in a message (the message itself is level 1).
pub const MAX_DEPTH: usize = 8;
/// Most quote references (objects of kind `quote`) in one message (PLAN §13.4 no. 3).
pub const MAX_QUOTE_REFS: usize = 40;
/// Most unacknowledged messages kept; one more drops the oldest.
pub const MAX_PENDING: usize = 16;
/// Most bytes of unacknowledged messages kept; more drops the oldest.
pub const MAX_PENDING_BYTES: usize = 4 * 1024 * 1024;
/// How long an unacknowledged message is kept.
pub const PENDING_TTL: Duration = Duration::from_secs(60);
/// Largest published state (serialized JSON, after cutting).
pub const MAX_STATE_BYTES: usize = 64 * 1024;
/// Longest label or group title in the state (characters).
pub const MAX_LABEL_CHARS: usize = 120;
/// Longest id, cue id or document id in the state (characters).
pub const MAX_ID_CHARS: usize = 64;
/// Longest kind or phase in the state (characters).
pub const MAX_KIND_CHARS: usize = 32;
/// At most one `live:state` event per span (10 per second).
pub const STATE_INTERVAL: Duration = Duration::from_millis(100);
/// Messages a workspace may send per second.
pub const SENDS_PER_SECOND: usize = 30;
/// Pictures a workspace may put into the media library per minute and per hour (a looping
/// caller cannot fill the library: at most 60 × 16 MB an hour).
pub const PUTS_PER_MINUTE: usize = 10;
pub const PUTS_PER_HOUR: usize = 60;

fn refused(msg: impl Into<String>) -> ContentError {
    ContentError::Other(format!("[live] bridge: {}", msg.into()))
}

// ---------------------------------------------------------------------------------------------
// Messages (workspace → Live)

/// A message as the Live Studio takes it: event `live:item` or `live_take_pending`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Item {
    pub seq: u64,
    pub message: Value,
}

/// Counts written bytes and fails past the limit (sizes a message without building its JSON).
struct SizeLimit {
    bytes: usize,
    max: usize,
}

impl Write for SizeLimit {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.bytes += buf.len();
        if self.bytes > self.max {
            return Err(std::io::Error::other("too large"));
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// The size of `value` as JSON; `None` when it is larger than `max` (counted, not built).
pub fn json_size(value: &impl Serialize, max: usize) -> Option<usize> {
    let mut counter = SizeLimit { bytes: 0, max };
    serde_json::to_writer(&mut counter, value).ok().map(|()| counter.bytes)
}

/// Whether `code` names a free Bible edition (`policy::version_protection`); no code or an
/// unknown one is never free. Also used for the Live Studio's deck reads (`commands/slides.rs`).
pub(crate) fn free_edition(code: Option<&str>) -> bool {
    code.is_some_and(|c| matches!(crate::guard::policy::version_protection(c), Ok(false)))
}

/// The edition code of a verse object or compare column: `source.version` (slides), `version`
/// (compare columns) or `edition` (run entries).
pub(crate) fn edition_of(obj: &serde_json::Map<String, Value>) -> Option<&str> {
    let source = obj.get("source").and_then(|s| s.get("version"));
    source.or_else(|| obj.get("version")).or_else(|| obj.get("edition")).and_then(Value::as_str)
}

/// The Live Studio's chapter reads (`get_chapter`): what it reads goes on air, so an edition that
/// is not free (protected, or an unknown code) is refused there in Rust, whatever the page asks
/// for. Other windows read as before.
pub fn check_chapter_read(label: &str, version: &str) -> Result<()> {
    if label == crate::live::WINDOW_LABEL && !free_edition(Some(version)) {
        return Err(ContentError::Other(format!("[live] {version}: a protected edition is not read for the air")));
    }
    Ok(())
}

/// Checks the depth, counts quote references and drops `text` from quote and protected objects,
/// and from verse objects and compare columns of editions that are not free.
fn walk(value: &mut Value, depth: usize, quotes: &mut usize) -> Result<()> {
    match value {
        Value::Array(items) => {
            if depth > MAX_DEPTH {
                return Err(refused(format!("message nested deeper than {MAX_DEPTH} levels")));
            }
            items.iter_mut().try_for_each(|v| walk(v, depth + 1, quotes))
        }
        Value::Object(obj) => {
            if depth > MAX_DEPTH {
                return Err(refused(format!("message nested deeper than {MAX_DEPTH} levels")));
            }
            let quote = obj.get("kind").and_then(Value::as_str) == Some("quote");
            if quote {
                *quotes += 1;
                if *quotes > MAX_QUOTE_REFS {
                    return Err(refused(format!("more than {MAX_QUOTE_REFS} quote references in one message")));
                }
            }
            let kind = obj.get("kind").and_then(Value::as_str);
            let verse = kind == Some("verse") && !free_edition(edition_of(obj));
            let compare = kind == Some("compare");
            if quote || verse || obj.get("protected").and_then(Value::as_bool) == Some(true) {
                obj.remove("text");
            }
            if let Some(Value::Array(columns)) = obj.get_mut("columns").filter(|_| compare) {
                for c in columns.iter_mut().filter_map(Value::as_object_mut) {
                    if !free_edition(edition_of(c)) {
                        c.remove("text");
                    }
                }
            }
            obj.values_mut().try_for_each(|v| walk(v, depth + 1, quotes))
        }
        _ => Ok(()),
    }
}

/// Checks a message of a workspace window: an object with a `type` (a short ASCII word), at most
/// [`MAX_MESSAGE_BYTES`] and [`MAX_DEPTH`] levels, at most [`MAX_QUOTE_REFS`] quote references.
/// Returns it without the text of quote and protected objects, and its size in bytes.
pub fn check_message(mut message: Value) -> Result<(Value, usize)> {
    let kind_ok = message
        .get("type")
        .and_then(Value::as_str)
        .is_some_and(|t| !t.is_empty() && t.len() <= MAX_KIND_CHARS && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'));
    if !message.is_object() || !kind_ok {
        return Err(refused("a message is an object with a type"));
    }
    let Some(bytes) = json_size(&message, MAX_MESSAGE_BYTES) else {
        return Err(refused(format!("message larger than {} KB", MAX_MESSAGE_BYTES / 1024)));
    };
    walk(&mut message, 1, &mut 0)?;
    Ok((message, bytes))
}

// ---------------------------------------------------------------------------------------------
// State (Live → workspace)

/// The run-sheet state the Live Studio publishes: labels only (PLAN §13.3). Unknown fields are
/// dropped, strings cut ([`State::clean`]).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    /// Broadcast phase of the Live Studio (`off`, `starting`, `live`, `stopping`).
    pub phase: String,
    /// Last sequence number the Live Studio applied: acknowledges every message up to it.
    pub ack: u64,
    /// Id of the entry on air.
    pub on_air: Option<String>,
    /// Id of the entry next in line.
    pub next: Option<String>,
    pub entries: Vec<StateEntry>,
}

/// An entry of the run sheet in the state.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StateEntry {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub group: Option<StateGroup>,
}

/// The document and cue an entry was built from (`RunItem.group`, PLAN §13.3).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StateGroup {
    pub doc_id: String,
    pub cue_id: String,
    pub title: String,
    /// Planned speaking time of the cue (seconds).
    pub planned_s: Option<f64>,
}

fn cut(s: &mut String, max: usize) {
    if let Some((at, _)) = s.char_indices().nth(max) {
        s.truncate(at);
    }
}

impl State {
    /// Cuts labels and titles to [`MAX_LABEL_CHARS`], ids to [`MAX_ID_CHARS`], kinds and the phase
    /// to [`MAX_KIND_CHARS`]; refuses a state that is still larger than [`MAX_STATE_BYTES`].
    pub fn clean(mut self) -> Result<State> {
        cut(&mut self.phase, MAX_KIND_CHARS);
        for id in [self.on_air.as_mut(), self.next.as_mut()].into_iter().flatten() {
            cut(id, MAX_ID_CHARS);
        }
        for e in &mut self.entries {
            cut(&mut e.id, MAX_ID_CHARS);
            cut(&mut e.kind, MAX_KIND_CHARS);
            cut(&mut e.label, MAX_LABEL_CHARS);
            if let Some(g) = &mut e.group {
                cut(&mut g.doc_id, MAX_ID_CHARS);
                cut(&mut g.cue_id, MAX_ID_CHARS);
                cut(&mut g.title, MAX_LABEL_CHARS);
                g.planned_s = g.planned_s.filter(|s| s.is_finite()).map(|s| s.clamp(0.0, 1e6));
            }
        }
        if json_size(&self, MAX_STATE_BYTES).is_none() {
            return Err(refused(format!("state larger than {} KB", MAX_STATE_BYTES / 1024)));
        }
        Ok(self)
    }
}

/// What to do with a published state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Emit {
    /// Emit it now.
    Now,
    /// Emit the latest state after this wait (a timer is armed).
    Later(Duration),
    /// A timer is armed already; it emits the latest state.
    Skip,
}

/// Trailing coalescing of state events: at most one per [`STATE_INTERVAL`], and a state
/// published within the interval goes out when it ends (as the latest state then).
#[derive(Debug, Default)]
pub struct Coalescer {
    last: Option<Instant>,
    armed: bool,
}

impl Coalescer {
    pub fn on_publish(&mut self, now: Instant) -> Emit {
        if self.armed {
            return Emit::Skip;
        }
        match self.last.map(|t| now.saturating_duration_since(t)) {
            Some(since) if since < STATE_INTERVAL => {
                self.armed = true;
                Emit::Later(STATE_INTERVAL - since)
            }
            _ => {
                self.last = Some(now);
                Emit::Now
            }
        }
    }

    /// The armed timer fired: the caller emits the latest state now.
    pub fn on_timer(&mut self, now: Instant) {
        self.armed = false;
        self.last = Some(now);
    }
}

// ---------------------------------------------------------------------------------------------
// Rates

/// At most `limit` events per `span` (sliding window).
#[derive(Debug)]
pub struct Rate {
    limit: usize,
    span: Duration,
    stamps: VecDeque<Instant>,
}

impl Rate {
    pub fn new(limit: usize, span: Duration) -> Rate {
        Rate { limit, span, stamps: VecDeque::new() }
    }

    /// Whether the window is full at `now` (nothing recorded).
    pub fn full(&mut self, now: Instant) -> bool {
        while self.stamps.front().is_some_and(|&t| now.saturating_duration_since(t) >= self.span) {
            self.stamps.pop_front();
        }
        self.stamps.len() >= self.limit
    }

    /// Records an event at `now` if it fits; `false` when the window is full.
    pub fn allow(&mut self, now: Instant) -> bool {
        if self.full(now) {
            return false;
        }
        self.stamps.push_back(now);
        true
    }
}

// ---------------------------------------------------------------------------------------------
// The bridge

/// Messages waiting for the Live Studio, its last state and the rates.
#[derive(Debug)]
pub struct Bridge {
    seq: u64,
    /// Unacknowledged messages, when they were kept and their size.
    pending: VecDeque<(Item, Instant, usize)>,
    state: Option<State>,
    coalescer: Coalescer,
    sends: Rate,
    puts: Rate,
    puts_hourly: Rate,
}

impl Default for Bridge {
    fn default() -> Self {
        Bridge {
            seq: 0,
            pending: VecDeque::new(),
            state: None,
            coalescer: Coalescer::default(),
            sends: Rate::new(SENDS_PER_SECOND, Duration::from_secs(1)),
            puts: Rate::new(PUTS_PER_MINUTE, Duration::from_secs(60)),
            puts_hourly: Rate::new(PUTS_PER_HOUR, Duration::from_secs(3600)),
        }
    }
}

impl Bridge {
    fn expire(&mut self, now: Instant) {
        self.pending.retain(|(_, at, _)| now.saturating_duration_since(*at) < PENDING_TTL);
    }

    /// Counts a send against [`SENDS_PER_SECOND`].
    pub fn allow_send(&mut self, now: Instant) -> Result<()> {
        if self.sends.allow(now) {
            Ok(())
        } else {
            Err(refused(format!("more than {SENDS_PER_SECOND} messages per second")))
        }
    }

    /// Counts a picture put against [`PUTS_PER_MINUTE`] and [`PUTS_PER_HOUR`].
    pub fn allow_put(&mut self, now: Instant) -> Result<()> {
        if self.puts.full(now) {
            return Err(refused(format!("more than {PUTS_PER_MINUTE} pictures per minute")));
        }
        if self.puts_hourly.full(now) {
            return Err(refused(format!("more than {PUTS_PER_HOUR} pictures per hour")));
        }
        self.puts.allow(now);
        self.puts_hourly.allow(now);
        Ok(())
    }

    /// Numbers a checked message ([`check_message`], `bytes` its size) and keeps it until it is
    /// acknowledged; the oldest are dropped beyond [`MAX_PENDING`] messages or
    /// [`MAX_PENDING_BYTES`].
    pub fn keep(&mut self, message: Value, bytes: usize, now: Instant) -> Item {
        self.expire(now);
        // A presented slide (package S5) replaces the one still waiting: only the newest picture
        // matters, and a run of slide changes must not push run-sheet entries out.
        if message.get("type").and_then(Value::as_str) == Some("slide") {
            self.pending.retain(|(i, _, _)| i.message.get("type").and_then(Value::as_str) != Some("slide"));
        }
        self.seq += 1;
        let item = Item { seq: self.seq, message };
        self.pending.push_back((item.clone(), now, bytes));
        while self.pending.len() > MAX_PENDING || (self.pending.len() > 1 && self.pending.iter().map(|p| p.2).sum::<usize>() > MAX_PENDING_BYTES) {
            self.pending.pop_front();
        }
        item
    }

    /// The unacknowledged messages after sequence number `after`, oldest first.
    pub fn pending(&mut self, after: u64, now: Instant) -> Vec<Item> {
        self.expire(now);
        self.pending.iter().filter(|(i, _, _)| i.seq > after).map(|(i, _, _)| i.clone()).collect()
    }

    /// Drops every message up to `ack`.
    pub fn acknowledge(&mut self, ack: u64) {
        self.pending.retain(|(i, _, _)| i.seq > ack);
    }

    /// Keeps a cleaned state ([`State::clean`]), acknowledges its `ack` and says when to emit.
    pub fn publish(&mut self, state: State, now: Instant) -> Emit {
        self.acknowledge(state.ack);
        self.state = Some(state);
        self.coalescer.on_publish(now)
    }

    /// The coalescing timer fired.
    pub fn timer_fired(&mut self, now: Instant) {
        self.coalescer.on_timer(now);
    }

    /// The last published state (`None` before the first or after the Live Studio closed).
    pub fn state(&self) -> Option<State> {
        self.state.clone()
    }

    /// The Live Studio closed: its state is gone (messages stay for the next window).
    pub fn closed(&mut self) {
        self.state = None;
    }
}

// The process-wide bridge (module statics, PLAN §13.3 "State in Rust").
static BRIDGE: LazyLock<Mutex<Bridge>> = LazyLock::new(|| Mutex::new(Bridge::default()));

pub fn bridge() -> &'static Mutex<Bridge> {
    &BRIDGE
}

/// Held while a message is numbered and emitted, so `live:item` events leave in sequence order
/// (never taken on the main thread).
pub static ITEM_ORDER: Mutex<()> = Mutex::new(());
/// Held while the latest state is read and emitted, so the last `live:state` is the latest
/// (never taken on the main thread).
pub static STATE_ORDER: Mutex<()> = Mutex::new(());
/// The current Live Studio window is watched for its close (its state is dropped then).
pub static WATCHED: AtomicBool = AtomicBool::new(false);

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn items(n: usize) -> Value {
        json!({ "type": "items", "verb": "queue", "entries": (0..n).map(|i| json!({ "id": format!("e{i}"), "kind": "point", "title": "x" })).collect::<Vec<_>>() })
    }

    #[test]
    fn messages_are_bounded_in_size_depth_and_quote_references() {
        assert!(check_message(items(3)).is_ok());
        // 2 MB is refused with a reason.
        let big = json!({ "type": "items", "entries": [{ "kind": "text", "text": "a".repeat(2 * 1024 * 1024) }] });
        let err = check_message(big).unwrap_err().to_string();
        assert!(err.contains("larger than 1024 KB"), "{err}");
        // Just under the limit passes.
        let edge = json!({ "type": "items", "pad": "a".repeat(MAX_MESSAGE_BYTES - 64) });
        assert!(check_message(edge).is_ok());
        // Depth: the message is level 1; 8 levels pass, 9 do not.
        let nest = |levels: usize| {
            let mut v = json!(1);
            for _ in 1..levels {
                v = json!([v]);
            }
            json!({ "type": "items", "x": v })
        };
        // `{…, x: [[…]]}`: the object is level 1, each array one more.
        assert!(check_message(nest(MAX_DEPTH)).is_ok());
        assert!(check_message(nest(MAX_DEPTH + 1)).unwrap_err().to_string().contains("deeper"));
        // At most 40 quote references.
        let quotes = |n: usize| json!({ "type": "items", "entries": (0..n).map(|i| json!({ "kind": "quote", "workId": 1, "blockId": i })).collect::<Vec<_>>() });
        assert!(check_message(quotes(MAX_QUOTE_REFS)).is_ok());
        assert!(check_message(quotes(MAX_QUOTE_REFS + 1)).unwrap_err().to_string().contains("quote references"));
        // Not an object, no type, odd type.
        for bad in [json!([1]), json!("items"), json!({ "verb": "show" }), json!({ "type": "" }), json!({ "type": "a b" }), json!({ "type": 3 })] {
            assert!(check_message(bad.clone()).is_err(), "{bad}");
        }
    }

    /// No protected text in transit (PLAN §13.4 no. 1): a `text` field on a quote entry and the
    /// text of a quote slide, a protected verse slide and a protected compare column are dropped.
    #[test]
    fn quote_and_protected_text_is_dropped() {
        let (entry, _) = check_message(json!({ "type": "items", "verb": "show", "entries": [
            { "id": "q1", "kind": "quote", "workId": 3, "blockId": 7, "start": null, "end": null, "author": "F. Socinus", "work": "De Iesu Christo", "text": "work text" },
            { "id": "t1", "kind": "text", "title": "Own", "text": "own text" }
        ] }))
        .unwrap();
        assert!(entry["entries"][0].get("text").is_none());
        assert_eq!(entry["entries"][0]["author"], "F. Socinus");
        assert_eq!(entry["entries"][1]["text"], "own text", "own text stays");
        let (frame, _) = check_message(json!({ "type": "slide", "deckId": "deck-a", "index": 2, "count": 9, "design": { "style": "paper" },
            "slide": { "id": "s", "kind": "quote", "text": "work text", "author": "A", "work": "W", "quote": { "workId": 1, "blockId": 2, "start": null, "end": null } } }))
        .unwrap();
        assert!(frame["slide"].get("text").is_none());
        assert_eq!(frame["slide"]["quote"]["blockId"], 2);
        let (compare, _) = check_message(json!({ "type": "slide", "slide": { "kind": "compare", "columns": [
            { "version": "KJV", "text": "free", "protected": false },
            { "version": "X", "text": "protected", "protected": true }
        ] } }))
        .unwrap();
        assert_eq!(compare["slide"]["columns"][0]["text"], "free");
        assert!(compare["slide"]["columns"][1].get("text").is_none());
        let (verse, _) = check_message(json!({ "type": "slide", "slide": { "kind": "verse", "text": "t", "protected": true } })).unwrap();
        assert!(verse["slide"].get("text").is_none());
    }

    /// QA1 I6: Rust decides by the edition, not by the sender's flags. A verse slide or compare
    /// column of an edition that is not free ("NOPE": unknown codes are never free) loses its
    /// text even when flagged `protected: false` or not flagged at all; free editions keep it.
    #[test]
    fn verse_and_compare_text_of_editions_that_are_not_free_is_dropped_whatever_the_flags() {
        let verse = |version: &str| json!({ "kind": "verse", "text": "verse text", "edition": "Display name", "protected": false, "source": { "version": version, "canonIds": [43003016] } });
        let (frame, _) = check_message(json!({ "type": "items", "verb": "show", "entries": [verse("LUT1912"), verse("NOPE"), { "kind": "verse", "text": "no edition" }] })).unwrap();
        assert_eq!(frame["entries"][0]["text"], "verse text", "a free edition keeps its text");
        assert!(frame["entries"][1].get("text").is_none(), "{}", frame["entries"][1]);
        assert!(frame["entries"][2].get("text").is_none(), "no edition is never free");
        let (entry, _) = check_message(json!({ "type": "items", "verb": "add", "entries": [{ "kind": "verse", "edition": "NOPE", "text": "t" }, { "kind": "verse", "edition": "KJV", "text": "t" }] })).unwrap();
        assert!(entry["entries"][0].get("text").is_none());
        assert_eq!(entry["entries"][1]["text"], "t");
        let (compare, _) = check_message(json!({ "type": "slide", "slide": { "kind": "compare", "columns": [
            { "version": "KJV", "text": "free", "protected": false },
            { "version": "NOPE", "text": "not free", "protected": false },
            { "text": "no edition" }
        ] } }))
        .unwrap();
        assert_eq!(compare["slide"]["columns"][0]["text"], "free");
        assert!(compare["slide"]["columns"][1].get("text").is_none());
        assert!(compare["slide"]["columns"][2].get("text").is_none());
    }

    /// QA1 I6: the Live Studio reads chapters of free editions only; other windows as before.
    #[test]
    fn the_live_studio_reads_no_chapter_of_an_edition_that_is_not_free() {
        assert!(check_chapter_read("live", "LUT1912").is_ok());
        assert!(check_chapter_read("live", "U_0123456789").is_ok(), "an imported Bible is the user's own");
        let err = check_chapter_read("live", "NOPE").unwrap_err().to_string();
        assert!(err.starts_with("[live] NOPE:"), "{err}");
        assert!(check_chapter_read("main", "NOPE").is_ok());
    }

    #[test]
    fn messages_are_numbered_kept_until_acknowledged_and_bounded() {
        let mut b = Bridge::default();
        let t0 = Instant::now();
        let a = b.keep(items(1), 100, t0);
        let c = b.keep(items(2), 100, t0);
        assert_eq!((a.seq, c.seq), (1, 2));
        // Taken at start: both, oldest first; again after the last applied one: none.
        assert_eq!(b.pending(0, t0).iter().map(|i| i.seq).collect::<Vec<_>>(), vec![1, 2]);
        assert!(b.pending(2, t0).is_empty());
        // Not taken out by taking: kept until acknowledged.
        assert_eq!(b.pending(1, t0).len(), 1);
        b.acknowledge(1);
        assert_eq!(b.pending(0, t0).iter().map(|i| i.seq).collect::<Vec<_>>(), vec![2]);
        b.acknowledge(2);
        assert!(b.pending(0, t0).is_empty());
        // A 17th unacknowledged message drops the oldest.
        for _ in 0..MAX_PENDING + 1 {
            b.keep(items(1), 100, t0);
        }
        let left = b.pending(0, t0);
        assert_eq!(left.len(), MAX_PENDING);
        assert_eq!(left.first().unwrap().seq, 4, "3 (the oldest) was dropped");
        assert_eq!(left.last().unwrap().seq, 3 + MAX_PENDING as u64);
        // Expired after 60 s.
        assert!(b.pending(0, t0 + PENDING_TTL).is_empty());
        // Numbers go on after expiry and acknowledgement.
        assert_eq!(b.keep(items(1), 100, t0 + PENDING_TTL).seq, 4 + MAX_PENDING as u64);
        // At most 4 MB wait: five messages of 0.9 MB keep the last four.
        let mut b = Bridge::default();
        let (big, bytes) = check_message(json!({ "type": "items", "pad": "a".repeat(900 * 1024) })).unwrap();
        assert!(bytes > 900 * 1024 && bytes < MAX_MESSAGE_BYTES);
        for _ in 0..5 {
            b.keep(big.clone(), bytes, t0);
        }
        assert_eq!(b.pending(0, t0).iter().map(|i| i.seq).collect::<Vec<_>>(), vec![2, 3, 4, 5]);
    }

    #[test]
    fn only_the_newest_presented_slide_waits() {
        let mut b = Bridge::default();
        let t0 = Instant::now();
        let slide = |i: u64| check_message(json!({ "type": "slide", "deckId": "deck-a", "index": i, "count": 40, "design": { "style": "paper" }, "slide": null })).unwrap().0;
        b.keep(items(1), 100, t0);
        // 30 slide changes while the Live Studio is closed: the entries stay, one slide waits.
        for i in 0..30 {
            b.keep(slide(i), 100, t0);
        }
        b.keep(items(1), 100, t0);
        let left = b.pending(0, t0);
        assert_eq!(left.len(), 3);
        assert_eq!(left.iter().map(|i| i.message["type"].as_str().unwrap()).collect::<Vec<_>>(), vec!["items", "slide", "items"]);
        assert_eq!(left[1].message["index"], 29);
        assert_eq!(left[1].seq, 31);
    }

    #[test]
    fn publishing_acknowledges_and_keeps_the_state() {
        let mut b = Bridge::default();
        let t0 = Instant::now();
        for _ in 0..3 {
            b.keep(items(1), 100, t0);
        }
        assert_eq!(b.publish(State { phase: "off".into(), ack: 2, ..State::default() }, t0), Emit::Now);
        assert_eq!(b.pending(0, t0).iter().map(|i| i.seq).collect::<Vec<_>>(), vec![3]);
        assert_eq!(b.state().unwrap().ack, 2);
        b.closed();
        assert!(b.state().is_none());
        assert_eq!(b.pending(0, t0).len(), 1, "messages stay for the next window");
    }

    #[test]
    fn states_are_cut_and_bounded() {
        let long = "ä".repeat(500);
        let entry = |i: usize| StateEntry {
            id: format!("e{i}{}", "x".repeat(100)),
            kind: "point".into(),
            label: long.clone(),
            group: Some(StateGroup { doc_id: "d".repeat(80), cue_id: "c".into(), title: long.clone(), planned_s: Some(f64::INFINITY) }),
        };
        let s = State { phase: "live".into(), ack: 1, on_air: Some("o".repeat(80)), next: None, entries: vec![entry(1)] }.clean().unwrap();
        assert_eq!(s.entries[0].label.chars().count(), MAX_LABEL_CHARS);
        assert_eq!(s.entries[0].id.chars().count(), MAX_ID_CHARS);
        let g = s.entries[0].group.as_ref().unwrap();
        assert_eq!((g.title.chars().count(), g.doc_id.len(), g.planned_s), (MAX_LABEL_CHARS, MAX_ID_CHARS, None));
        assert_eq!(s.on_air.unwrap().len(), MAX_ID_CHARS);
        // Unknown fields (text of any kind) never reach the state.
        let raw: State = serde_json::from_value(json!({ "phase": "live", "ack": 3, "entries": [{ "id": "q", "kind": "quote", "label": "A, W", "text": "work text", "notes": "private" }], "notes": "x" })).unwrap();
        let out = serde_json::to_string(&raw.clean().unwrap()).unwrap();
        assert!(!out.contains("work text") && !out.contains("private"), "{out}");
        // Still over 64 KB after cutting: refused.
        let many = State { entries: (0..400).map(entry).collect(), ..State::default() };
        assert!(many.clean().unwrap_err().to_string().contains("state larger than 64 KB"));
        let fine = State { entries: (0..200).map(|i| StateEntry { id: format!("e{i}"), kind: "verse".into(), label: "Joh 3,16".into(), group: None }).collect(), ..State::default() };
        assert!(fine.clean().is_ok());
    }

    /// 100 publishes per second reach the workspace as at most 10 events per second, and the last
    /// state always arrives (a simulated clock and timer).
    #[test]
    fn bursts_are_coalesced_and_the_last_state_is_delivered() {
        let mut b = Bridge::default();
        let t0 = Instant::now();
        let mut emitted: Vec<(Instant, u64)> = Vec::new();
        let mut timer: Option<Instant> = None;
        for i in 0..100u64 {
            let now = t0 + Duration::from_millis(10 * i);
            if let Some(at) = timer.filter(|at| *at <= now) {
                b.timer_fired(at);
                emitted.push((at, b.state().unwrap().ack));
                timer = None;
            }
            match b.publish(State { ack: i + 1, ..State::default() }, now) {
                Emit::Now => emitted.push((now, i + 1)),
                Emit::Later(wait) => {
                    assert!(timer.is_none(), "one timer at a time");
                    timer = Some(now + wait);
                }
                Emit::Skip => assert!(timer.is_some()),
            }
        }
        if let Some(at) = timer {
            b.timer_fired(at);
            emitted.push((at, b.state().unwrap().ack));
        }
        assert_eq!(emitted.last().unwrap().1, 100, "the last state of the burst goes out");
        for w in emitted.windows(2) {
            assert!(w[1].0 - w[0].0 >= STATE_INTERVAL, "events {:?} apart", w[1].0 - w[0].0);
        }
        // Any one second holds at most 10 events.
        for (start, _) in &emitted {
            let inside = emitted.iter().filter(|(t, _)| *t >= *start && *t < *start + Duration::from_secs(1)).count();
            assert!(inside <= 10, "{inside} events in one second");
        }
        // A quiet publish later goes out at once.
        let later = t0 + Duration::from_secs(5);
        assert_eq!(b.publish(State::default(), later), Emit::Now);
    }

    #[test]
    fn rates_slide() {
        let mut r = Rate::new(3, Duration::from_secs(1));
        let t0 = Instant::now();
        assert!((0..3).all(|_| r.allow(t0)));
        assert!(!r.allow(t0 + Duration::from_millis(999)));
        assert!(r.allow(t0 + Duration::from_secs(1)));
        let mut b = Bridge::default();
        assert!((0..SENDS_PER_SECOND).all(|_| b.allow_send(t0).is_ok()));
        assert!(b.allow_send(t0).unwrap_err().to_string().contains("messages per second"));
        assert!((0..PUTS_PER_MINUTE).all(|_| b.allow_put(t0).is_ok()));
        assert!(b.allow_put(t0 + Duration::from_secs(59)).is_err());
        assert!(b.allow_put(t0 + Duration::from_secs(60)).is_ok());
        // Per hour: 60 in all, however they are spread over the minutes.
        let mut b = Bridge::default();
        let mut taken = 0;
        for minute in 0..30u64 {
            let at = t0 + Duration::from_secs(60 * minute);
            taken += (0..PUTS_PER_MINUTE).filter(|_| b.allow_put(at).is_ok()).count();
        }
        assert_eq!(taken, PUTS_PER_HOUR);
        assert!(b.allow_put(t0 + Duration::from_secs(3599)).unwrap_err().to_string().contains("per hour"));
        assert!(b.allow_put(t0 + Duration::from_secs(3600)).is_ok());
    }
}
