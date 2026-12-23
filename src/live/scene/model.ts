/**
 * Scene model of the Live Studio (docs/livestream/PLAN.md §2.1–2.4 and "1.0.0 plan"), OBS-style:
 *
 * - **Sources** produce a picture (camera, screen, image, slideshow, video, colour, text, verse,
 *   slide, quiz). They belong to the show, not to a scene: one source can appear in several
 *   scenes, and changing it (another camera, a new image) changes every scene that shows it.
 * - **Scenes** hold **scene items**. An item places one source: name, visibility, lock, opacity,
 *   z-order (its position in `Scene.items`, bottom first) and one layout per canvas format.
 * - **Canvas formats** are the composed outputs: each has a base resolution (the editor's
 *   coordinate system), an output resolution (encoded), frame rate, bitrate and its own encoder
 *   track (`assignTracks`). Several formats can be on air at once (16:9 to YouTube and 9:16 to
 *   TikTok in one session); inactive formats keep their layouts for later.
 * - **Layouts** are keyed by format id; their geometry is in fractions of that format's canvas
 *   (`transform.ts`). A format without its own layout for an item derives one from the format with
 *   the nearest aspect that has one (`layoutFor`): linked until edited. Editing it stores an
 *   explicit layout for that format (`withLayout`).
 *
 * Shows are JSON with a schema version (`SHOW_SCHEMA`); `checkShow` validates and repairs what
 * comes from disk or IPC (the Rust side checks the same limits on save, package C). Pure: no DOM,
 * no IPC.
 */
import { TRACK_VIDEO_LANDSCAPE, TRACK_VIDEO_PORTRAIT } from '../batch';
import { cleanAudioMix, type AudioMix } from '../audio/model';
import type { VideoSettings } from '../encode';
import type { WorkerLayer } from '../engine/protocol';
import { cleanVideoFilters, type VideoFilter } from '../filters/model';
import { clampCrop, deriveTransform, FIT_MODES, fullCanvas, normaliseRotation, type FitMode, type Size, type Transform } from './transform';

export const SHOW_SCHEMA = 1;

export type SourceKind = 'camera' | 'screen' | 'image' | 'slideshow' | 'video' | 'colour' | 'text' | 'verse' | 'slide' | 'quiz' | 'card';
export const SOURCE_KINDS: readonly SourceKind[] = ['camera', 'screen', 'image', 'slideshow', 'video', 'colour', 'text', 'verse', 'slide', 'quiz', 'card'];

interface SourceBase<K extends SourceKind> {
  id: string;
  kind: K;
  /** Shown in the source and layer lists; '' = a translated default for the kind. */
  name: string;
  /** Video filters in the order they apply (package O, `filters/model.ts`); missing = none. */
  filters?: VideoFilter[];
}

/**
 * `deviceId` '' = the system default camera. `mirror` mirrors the camera in the operator's views
 * only (preview, program view, editor), as video-call apps show the self-view; what is encoded
 * (stream and recording) stays the right way round, so viewers can read text held up to the
 * camera. `mirrorOutput` (written only when set) mirrors the encoded picture too.
 */
export interface CameraSource extends SourceBase<'camera'> {
  deviceId: string;
  mirror: boolean;
  mirrorOutput?: true;
}
/** Which kind of surface the system picker offers first (a hint: macOS always offers both). */
export type ScreenSurface = 'any' | 'monitor' | 'window';
export const SCREEN_SURFACES: readonly ScreenSurface[] = ['any', 'monitor', 'window'];
/** Capture height caps (`ScreenSource.maxHeight`); 0 = the surface's own size. */
export const SCREEN_MAX_HEIGHTS: readonly number[] = [0, 720, 1080, 1440, 2160];
/**
 * Screen or window (`sources/screen.ts`); the surface is picked through the system picker each
 * session (not saved). Frame rate and size caps keep big screens cheap for the compositor.
 */
export interface ScreenSource extends SourceBase<'screen'> {
  /** Show the mouse pointer (where the webview honours the `cursor` constraint). */
  cursor: boolean;
  surface: ScreenSurface;
  /** Frame rate cap of the capture, 1..60. */
  fps: number;
  /** Capture scaled down to at most this height (one of `SCREEN_MAX_HEIGHTS`; 0 = no cap). */
  maxHeight: number;
}
/** Media ids come from the show's media library (Rust reads the files; the webview never sees paths). */
export interface ImageSource extends SourceBase<'image'> {
  mediaId: string | null;
}
export type SlideOrder = 'sequence' | 'shuffle';
export type SlideTransition = 'fade' | 'cut';
export interface SlideshowSource extends SourceBase<'slideshow'> {
  mediaIds: string[];
  intervalS: number;
  loop: boolean;
  /** `shuffle`: a new random order every round. */
  order: SlideOrder;
  transition: SlideTransition;
  /** Length of a `fade` transition. */
  transitionMs: number;
}
/** What a video that does not loop shows after its last frame: that frame, or nothing. */
export type VideoEnd = 'hold' | 'hide';
export const VIDEO_ENDS: readonly VideoEnd[] = ['hold', 'hide'];
/**
 * A video file (MP4, MOV, WebM) or an animated GIF of the media library (`sources/video.ts`),
 * played while its scene is on air.
 */
export interface VideoSource extends SourceBase<'video'> {
  mediaId: string | null;
  loop: boolean;
  /** Starts again at `inS` whenever its scene goes on air (else it continues where it stopped). */
  restart: boolean;
  /** Part played, in seconds of the file: from `inS` to `outS` (null = to the end). */
  inS: number;
  outS: number | null;
  /** After the last frame of a part that does not loop. */
  end: VideoEnd;
  /** Sound of the video in the program audio (the audio mixer of package H); volume 0..1. */
  muted: boolean;
  volume: number;
}
export type GradientShape = 'linear' | 'radial';
/** A colour between the two ends of a gradient, `at` 0..1 along it. */
export interface ColourStop {
  colour: string;
  at: number;
}
/**
 * Solid colour (`colour2` null), or a gradient from `colour` to `colour2`: linear at `angle`
 * degrees (CSS convention) or radial from the centre, with optional `stops` in between. Colours
 * `#rrggbb[aa]`.
 */
export interface ColourSource extends SourceBase<'colour'> {
  colour: string;
  colour2: string | null;
  angle: number;
  shape: GradientShape;
  stops: ColourStop[];
}
/** App font families (`--font-*`). */
export type TextFont = 'text' | 'small' | 'display' | 'hebrew' | 'mono';
export type TextAlign = 'start' | 'centre' | 'end';
/** Text painted into the item's box (wrapped at its width), or scrolled through it as a ticker. */
export interface TextSource extends SourceBase<'text'> {
  text: string;
  font: TextFont;
  colour: string;
  /** Fills the item's box behind the text. */
  background: string | null;
  align: TextAlign;
  /** Font size in base pixels of the canvas format (the editor's pixels). */
  size: number;
  bold: boolean;
  /** Outline colour, `outlineWidth` base pixels wide. */
  outline: string | null;
  outlineWidth: number;
  /** Drop shadow colour; offset and blur follow the font size. */
  shadow: string | null;
  /** Lines wrap at the box width; off: one line per paragraph. */
  wrap: boolean;
  /** Runs the text as one line from right to left through the box, `tickerSpeed` base pixels per second. */
  ticker: boolean;
  tickerSpeed: number;
  /** A countdown shown where the text says `{time}` (package N); absent = none. */
  countdown?: TextCountdown;
}
/**
 * A countdown of a text source (package N, "Starting soon"): `duration` counts `seconds` down from
 * the moment its scene comes into the program (again from the start each time, and when the
 * broadcast or a recording starts); `until` counts down to the
 * time of day `at` ("HH:MM", the computer's local time). Both stop at 0:00.
 */
export interface TextCountdown {
  mode: CountdownMode;
  seconds: number;
  at: string;
}
export type CountdownMode = 'duration' | 'until';
export const COUNTDOWN_MODES: readonly CountdownMode[] = ['duration', 'until'];
/** Where a text shows its countdown. */
export const COUNTDOWN_MARK = '{time}';
export const MAX_COUNTDOWN_S = 86_400;
/** A time of day "HH:MM" (24 h). */
export const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Colourways of the Bible layers, the four styles of the share card (`src/share/cardTheme.ts`). */
export type VerseStyle = 'paper' | 'ink' | 'ultramarine' | 'carmine';
export const VERSE_STYLES: readonly VerseStyle[] = ['paper', 'ink', 'ultramarine', 'carmine'];

/**
 * What the verse box puts on air (package E, `sources/verse.ts`): every verse source shows the
 * verse box's current page, as a lower third or a full-screen card. The verse text itself is never
 * saved with the show. `style` is optional in the type so older literals stay valid; `checkShow`
 * always sets it (default `ink`).
 */
export interface VerseSource extends SourceBase<'verse'> {
  layout: 'lowerThird' | 'fullScreen';
  style?: VerseStyle;
}
/**
 * A deck of the slides panel; `follow` = the presentation's current slide, else its own cursor
 * (package S5). `design: 'theme'` paints the Socinus theme in the look's colourway instead of the
 * deck's design; `portrait: 'letterbox'` shows the deck's own format whole in portrait formats
 * instead of the slides' portrait layout. Both are written only when set.
 */
export interface SlideSource extends SourceBase<'slide'> {
  deckId: string | null;
  follow: boolean;
  design?: 'theme';
  portrait?: 'letterbox';
}
/**
 * A quiz card: the card of a running Bible quiz ("Show on stream" in its presenter), or a question
 * with answer options prepared in the Live Studio (verse box, run sheet). `style` as for verses.
 */
export interface QuizSource extends SourceBase<'quiz'> {
  style?: VerseStyle;
}

/** Where a card slot sits: a band at the bottom, a card at the side, or the whole frame. */
export type CardPlacement = 'lowerThird' | 'side' | 'full';
export const CARD_PLACEMENTS: readonly CardPlacement[] = ['lowerThird', 'side', 'full'];
/**
 * A slot for studio content on air (PLAN §13.3, package S3, `src/live/content/`): it shows the card
 * of the run-sheet entry taken into it (points, texts, quotes, word studies …). Nothing it shows is
 * saved: only where it sits and its colourway. Created on the first take that needs it.
 */
export interface CardSource extends SourceBase<'card'> {
  placement: CardPlacement;
  style: VerseStyle;
}

export type Source = CameraSource | ScreenSource | ImageSource | SlideshowSource | VideoSource | ColourSource | TextSource | VerseSource | SlideSource | QuizSource | CardSource;

/** Placement of an item in one canvas format; `hidden` hides it in this format only. */
export interface ItemLayout extends Transform {
  hidden: boolean;
}

export interface SceneItem {
  id: string;
  sourceId: string;
  /** '' = the source's name. */
  name: string;
  visible: boolean;
  /** Locked items cannot be selected or moved on the canvas (still in the layer list). */
  locked: boolean;
  /** 0..1 */
  opacity: number;
  /** Layout per canvas format id; missing formats derive theirs (`layoutFor`). */
  layouts: Record<string, ItemLayout>;
}

export interface Scene {
  id: string;
  name: string;
  /** Bottom first: the index is the z-order. */
  items: SceneItem[];
}

/** One composed output: canvas, encoder settings and whether it goes on air. */
export interface CanvasFormat {
  /**
   * Layout key and destination route (`LiveDestination.output`). Well-known ids: `landscape`,
   * `portrait`, `square`; the Rust session currently streams `landscape` and `portrait`.
   */
  id: string;
  name: string;
  /** Composition size: the editor's pixels, text sizes, snapping. */
  base: Size;
  /** Encoded size, same aspect as `base`. */
  output: Size;
  fps: number;
  videoKbps: number;
  /** Encoded and streamed (at most `MAX_ACTIVE_FORMATS`; at least one). */
  active: boolean;
}

/**
 * An entry of the run sheet (package E): an envelope (`id`, `kind`) and the payload of its kind.
 * Only references and what the user typed are saved, never protected text: a verse entry holds
 * canon id ranges `[from, to]` (one book per range, `to` may end in verse 999 = end of chapter)
 * and its edition code, and its text is loaded when it goes on air. New kinds (studio content on
 * air, PLAN §13) add an interface here and a cleaner to `RUN_KINDS` (and `show.rs`); see
 * `docs/livestream/SHOWS.md`.
 */
export type RunItem = RunVerse | RunQuiz | RunPoint | RunOutline | RunText | RunQuote | RunWord | RunCompare | RunPerson | RunTimeline | RunPicture | RunDossier | RunPlan | RunSlide;
export type RunKind = RunItem['kind'];
/** The run entry of one kind. */
export type RunItemOf<K extends RunKind> = Extract<RunItem, { kind: K }>;
/**
 * The document and cue an entry was built from (studio content on air, PLAN §13.3): a sermon and
 * its cue, a note document, a book-builder project. Entries of one document are replaced together
 * when it is sent again; `plannedS` is the cue's planned length for the presenter's run clock.
 */
export interface RunGroup {
  docId: string;
  /** '' when the document has no cues. */
  cueId: string;
  title: string;
  plannedS: number | null;
}
interface RunBase<K extends string> {
  id: string;
  kind: K;
  /** Only on entries built from a document (missing otherwise). */
  group?: RunGroup;
  /** The speaker's own notes (missing when empty): run sheet, presenter and prompter only, never painted. */
  notes?: string;
}
export interface RunVerse extends RunBase<'verse'> {
  ranges: [number, number][];
  edition: string;
}
export interface RunQuiz extends RunBase<'quiz'> {
  question: string;
  options: string[];
  /** Index of the right option. */
  answer: number;
}
/** A point of a sermon or a heading: "1." and its title, a line below (own text). */
export interface RunPoint extends RunBase<'point'> {
  number: string;
  title: string;
  sub: string;
}
/** A sermon outline with the point being preached (`active`, null = none yet). */
export interface RunOutline extends RunBase<'outline'> {
  title: string;
  points: string[];
  active: number | null;
}
/**
 * Text on a card: own text (an illustration, a paragraph), or a passage of a personal book with its
 * attribution in `source` (owner decision O10; '' for own text).
 */
export interface RunText extends RunBase<'text'> {
  title: string;
  text: string;
  source: string;
}
/**
 * A work quote, as a reference only (PLAN §13.4): its text comes through the guard
 * (`live_quote`) when it is taken. `start`/`end` are character offsets in the block (null: the
 * whole block, clamped by the guard). `author` and `work` are labels for the run sheet; the card
 * prints the guard's attribution.
 */
export interface RunQuote extends RunBase<'quote'> {
  workId: number;
  blockId: number;
  start: number | null;
  end: number | null;
  author: string;
  work: string;
}
/** A word study (free lexicon fields, resolved in the workspace) with its licence line. */
export interface RunWord extends RunBase<'word'> {
  lemma: string;
  hebrew: boolean;
  translit: string;
  strong: string;
  gloss: string;
  meaning: string;
  licence: string;
}
/** One passage in two or three free editions side by side. */
export interface RunCompare extends RunBase<'compare'> {
  ranges: [number, number][];
  editions: string[];
}
/** A person (own summaries; `portrait`: id of a portrait shipped with the app, or null). */
export interface RunPerson extends RunBase<'person'> {
  name: string;
  dates: string;
  role: string;
  portrait: string | null;
}
export interface RunTimelineEvent {
  year: number;
  label: string;
}
/** A segment of a timeline around `focus` (an index into `events`). */
export interface RunTimeline extends RunBase<'timeline'> {
  title: string;
  events: RunTimelineEvent[];
  focus: number;
}
/** A picture of the media library (a map snapshot) with its caption and data credit. */
export interface RunPicture extends RunBase<'picture'> {
  mediaId: string;
  caption: string;
  credit: string;
}
/** A dispute dossier by its free index fields (the excerpt comes through the guard when taken, O9). */
export interface RunDossier extends RunBase<'dossier'> {
  dossierId: string;
  title: string;
  question: string;
  reference: string;
}
/** A reading plan's day with its readings (canon ranges). */
export interface RunPlan extends RunBase<'plan'> {
  plan: string;
  day: number;
  readings: [number, number][];
}
/** A slide of a saved deck. */
export interface RunSlide extends RunBase<'slide'> {
  deckId: string;
  index: number;
}

/**
 * One look per show (PLAN §13.3 "Cards and look"): the colourway new verse, quiz and card sources
 * start with ("Apply to all layers" sets it on every one), and whether card lower thirds hide
 * themselves after `lowerThirdS` seconds (0 = they stay).
 */
export interface ShowLook {
  style: VerseStyle;
  lowerThirdS: number;
}

/** How the program changes to another scene (package I): a cut, a cross-fade or a slide. */
export type TransitionKind = 'cut' | 'fade' | 'slide';
export const TRANSITION_KINDS: readonly TransitionKind[] = ['cut', 'fade', 'slide'];
/** Where both scenes move in a slide (`left`: the new one comes in from the right). */
export type SlideDirection = 'left' | 'right' | 'up' | 'down';
export const SLIDE_DIRECTIONS: readonly SlideDirection[] = ['left', 'right', 'up', 'down'];

export interface Transition {
  kind: TransitionKind;
  /** Length of a fade or slide (a cut has none). */
  ms: number;
  direction: SlideDirection;
}

/**
 * Studio mode like OBS (package I, `src/live/studio.ts`): with `on`, the canvas editor edits the
 * preview scene while the program stays on air, and "Transition" takes the preview to program
 * (then the scene that was on air is in the preview). Off (quick mode): clicking a scene puts it
 * on program at once. Both use `transition`. The panic button cuts to `panicSceneId` at once.
 */
export interface StudioMode {
  on: boolean;
  /** The scene in the preview (kept while off, so turning studio mode on shows it again). */
  previewSceneId: string;
  transition: Transition;
  /** The safe scene ("be right back") of the panic button; null = none chosen. */
  panicSceneId: string | null;
}

export interface LiveShow {
  schema: number;
  formats: CanvasFormat[];
  sources: Source[];
  scenes: Scene[];
  /** The scene on air. */
  programSceneId: string;
  /** Prepared verses, quiz cards and studio content for the service (packages E, S3); missing = empty. */
  runSheet?: RunItem[];
  /** Audio mixer (package H, `src/live/audio/model.ts`); absent = the default mix. */
  audio?: AudioMix;
  /** Studio mode and transitions (package I); missing = quick mode with cuts (`studioOf`). */
  studio?: StudioMode;
  /** The show's look (package S3); missing = the default look (`lookOf`). */
  look?: ShowLook;
  /** Recording settings (package K, `src/live/record.ts`); absent = `DEFAULT_RECORDING`. */
  recording?: ShowRecording;
}

/**
 * What a recording takes (package K): the primary format (the first encoded one), or both encoded
 * formats as two files side by side (16:9 and 9:16).
 */
export type RecordFormats = 'primary' | 'both';
export const RECORD_FORMATS: readonly RecordFormats[] = ['primary', 'both'];

export interface ShowRecording {
  formats: RecordFormats;
}

export const DEFAULT_RECORDING: ShowRecording = { formats: 'primary' };

export const MAX_FORMATS = 4;
/** Rust `check_start` takes one or two outputs; raise both together. */
export const MAX_ACTIVE_FORMATS = 2;
export const MAX_SOURCES = 200;
export const MAX_SCENES = 100;
export const MAX_ITEMS = 64;
export const MAX_NAME = 80;
export const MAX_TEXT = 2000;
export const MAX_MEDIA_IDS = 500;
export const MAX_COLOUR_STOPS = 8;
/** In and out points of a video source lie within this many seconds (24 hours). */
export const MAX_VIDEO_S = 86_400;
export const MAX_RUN_ITEMS = 200;
export const MAX_RUN_RANGES = 16;
export const MAX_QUIZ_OPTIONS = 6;
export const MAX_QUIZ_QUESTION = 300;
export const MAX_QUIZ_OPTION = 120;
/** Length of a fade or slide transition, in milliseconds. */
export const MIN_TRANSITION_MS = 50;
export const MAX_TRANSITION_MS = 5000;
export const DEFAULT_TRANSITION_MS = 300;

/** Studio content on air (package S3): limits of the run entries and their envelope. */
export const MAX_RUN_NOTES = 4000;
/** Titles, captions, work titles, outline points. */
export const MAX_RUN_TITLE = 200;
/** Lines under a title, questions. */
export const MAX_RUN_LINE = 300;
/** Short fields: author, name, dates, role, reference, plan name, group title, event labels, gloss, lemma. */
export const MAX_RUN_LABEL = 120;
/** Point numbers ("1.", "II"), Strong numbers. */
export const MAX_RUN_TAG = 16;
export const MAX_WORD_MEANING = 600;
export const MAX_OUTLINE_POINTS = 40;
export const MAX_TIMELINE_EVENTS = 12;
export const MAX_COMPARE_EDITIONS = 3;
/** Largest slide index of a slide entry. */
export const MAX_SLIDE_INDEX = 999;
/** Largest work, block and plan-day number; largest character offset of a quote. */
export const MAX_REF_NUMBER = 2147483647;
/** At most this many quote references in one message (PLAN §13.4 no. 3, Rust `MAX_QUOTE_REFS`). */
export const MAX_QUOTE_REFS = 40;
/** Card lower thirds hide themselves after at most this many seconds. */
export const MAX_LOWER_THIRD_S = 600;
/** Frame sizes Rust accepts (`commands/live.rs::check_start`): even, 160..3840. */
export const MIN_SIDE = 160;
export const MAX_SIDE = 3840;
/** Boxes may lie partly off the canvas, but not further than this many canvas sizes. */
const MAX_EXTENT = 10;
const MIN_FRACTION = 1e-4;

export type Orientation = 'landscape' | 'portrait' | 'square';

export interface CanvasPreset {
  id: string;
  size: Size;
  orientation: Orientation;
}

export const CANVAS_PRESETS: readonly CanvasPreset[] = [
  { id: '1920x1080', size: { w: 1920, h: 1080 }, orientation: 'landscape' },
  { id: '1280x720', size: { w: 1280, h: 720 }, orientation: 'landscape' },
  { id: '1080x1920', size: { w: 1080, h: 1920 }, orientation: 'portrait' },
  { id: '720x1280', size: { w: 720, h: 1280 }, orientation: 'portrait' },
  { id: '1080x1080', size: { w: 1080, h: 1080 }, orientation: 'square' },
];

export function orientationOf(size: Size): Orientation {
  return size.w > size.h ? 'landscape' : size.w < size.h ? 'portrait' : 'square';
}

/** The preset of this size, or null for a custom size. */
export function presetOf(size: Size): CanvasPreset | null {
  return CANVAS_PRESETS.find((p) => p.size.w === size.w && p.size.h === size.h) ?? null;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const even = (v: number) => clamp(2 * Math.round(v / 2), MIN_SIDE, MAX_SIDE);

/** A frame size the encoders and Rust accept: even sides in [MIN_SIDE, MAX_SIDE]. */
export function evenSize(size: Size): Size {
  return { w: even(Number.isFinite(size.w) ? size.w : MIN_SIDE), h: even(Number.isFinite(size.h) ? size.h : MIN_SIDE) };
}

/** `base` scaled so its shorter side is `shortSide` (even sizes, same aspect within rounding). */
export function scaledOutput(base: Size, shortSide: number): Size {
  if (base.w >= base.h) return evenSize({ w: (shortSide * base.w) / base.h, h: shortSide });
  return evenSize({ w: shortSide, h: (shortSide * base.h) / base.w });
}

/** A new random id (lowercase letters, digits and dashes, valid for `validId`). */
export function newId(): string {
  return crypto.randomUUID();
}

const ID = /^[a-z0-9-]{1,64}$/;
/** Ids of sources, scenes, items, media and decks: 1–64 of a–z, 0–9 and dash (like deck ids in Rust). */
export function validId(v: unknown): v is string {
  return typeof v === 'string' && ID.test(v);
}
const FORMAT_ID = /^[a-z0-9-]{1,32}$/;
export function validFormatId(v: unknown): v is string {
  return typeof v === 'string' && FORMAT_ID.test(v);
}
const COLOUR = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/;
export function validColour(v: unknown): v is string {
  return typeof v === 'string' && COLOUR.test(v);
}

/** Video tracks of the batch format for the active formats: `landscape` 0, `portrait` 2, others from 3 on. */
export function assignTracks(formats: readonly CanvasFormat[]): Map<string, number> {
  const tracks = new Map<string, number>();
  let next = 3;
  for (const f of formats) {
    if (!f.active) continue;
    tracks.set(f.id, f.id === 'landscape' ? TRACK_VIDEO_LANDSCAPE : f.id === 'portrait' ? TRACK_VIDEO_PORTRAIT : next++);
  }
  return tracks;
}

const aspectDistance = (a: Size, b: Size) => Math.abs(Math.log(a.w / a.h) - Math.log(b.w / b.h));

/**
 * The layout of `item` in `format`: its own, else derived from the format with the nearest aspect
 * that has one (earlier formats win ties; derived layouts are never hidden), else the whole canvas.
 */
export function layoutFor(item: SceneItem, format: CanvasFormat, formats: readonly CanvasFormat[]): ItemLayout {
  const own = item.layouts[format.id];
  if (own) return own;
  let from: CanvasFormat | null = null;
  for (const f of formats) {
    if (f.id === format.id || !item.layouts[f.id]) continue;
    if (!from || aspectDistance(f.base, format.base) < aspectDistance(from.base, format.base)) from = f;
  }
  if (!from) return { ...fullCanvas('fit'), hidden: false };
  return { ...deriveTransform(item.layouts[from.id]!, from.base, format.base), hidden: false };
}

/** Whether `layoutFor(item, format)` is the item's own layout (not derived). */
export function hasOwnLayout(item: SceneItem, formatId: string): boolean {
  return item.layouts[formatId] !== undefined;
}

/** `item` with an explicit layout for `formatId`. */
export function withLayout(item: SceneItem, formatId: string, layout: ItemLayout): SceneItem {
  return { ...item, layouts: { ...item.layouts, [formatId]: layout } };
}

/** `item` without its own layout for `formatId` (it derives one again). */
export function withoutLayout(item: SceneItem, formatId: string): SceneItem {
  const layouts = { ...item.layouts };
  delete layouts[formatId];
  return { ...item, layouts };
}

/** Whether the item is drawn in a format with this layout. */
export function isDrawn(item: SceneItem, layout: ItemLayout): boolean {
  return item.visible && !layout.hidden && item.opacity > 0;
}

/**
 * Layers of a scene for the compositor (`scene` message of protocol v2): per active format, the
 * drawn items bottom first with their resolved (own or derived) layout.
 */
export function workerLayers(show: LiveShow, scene: Scene): Record<string, WorkerLayer[]> {
  const out: Record<string, WorkerLayer[]> = {};
  for (const format of show.formats) {
    if (!format.active) continue;
    out[format.id] = scene.items.flatMap((item) => {
      const l = layoutFor(item, format, show.formats);
      if (!isDrawn(item, l)) return [];
      return [{ id: item.id, source: item.sourceId, x: l.x, y: l.y, w: l.w, h: l.h, rotation: l.rotation, crop: { ...l.crop }, fit: l.fit, opacity: item.opacity }];
    });
  }
  return out;
}

/** A cut: what a show without studio settings does when the program changes (the 0.x behaviour). */
export const DEFAULT_TRANSITION: Transition = { kind: 'cut', ms: DEFAULT_TRANSITION_MS, direction: 'left' };

/**
 * The show's studio settings with their defaults, and its scene references made valid: a preview
 * scene that is gone shows the program scene, a panic scene that is gone counts as none.
 */
export function studioOf(show: LiveShow): StudioMode {
  const s = show.studio;
  const has = (id: string | null | undefined): id is string => typeof id === 'string' && show.scenes.some((x) => x.id === id);
  return {
    on: s?.on ?? false,
    previewSceneId: has(s?.previewSceneId) ? s.previewSceneId : show.programSceneId,
    transition: s?.transition ?? DEFAULT_TRANSITION,
    panicSceneId: has(s?.panicSceneId) ? s.panicSceneId : null,
  };
}

/** The look of a show without one: ink, card lower thirds stay. */
export const DEFAULT_LOOK: ShowLook = { style: 'ink', lowerThirdS: 0 };

/** The show's look, or the default. */
export function lookOf(show: LiveShow): ShowLook {
  return show.look ?? DEFAULT_LOOK;
}

export function activeFormats(show: LiveShow): CanvasFormat[] {
  return show.formats.filter((f) => f.active);
}

/** A format with `output` = `base` scaled to `outputShortSide` (default: the base itself). */
export function canvasFormat(id: string, base: Size, video: Pick<VideoSettings, 'fps' | 'kbps'>, active: boolean, outputShortSide?: number): CanvasFormat {
  const b = evenSize(base);
  return { id, name: '', base: b, output: scaledOutput(b, outputShortSide ?? Math.min(b.w, b.h)), fps: video.fps, videoKbps: video.kbps, active };
}

/**
 * The show of a fresh Live Studio, the scene of 0.4.x: camera full frame (cover) with the verse
 * lower third on top, streamed in 16:9 at the chosen quality. A 9:16 format is prepared but off;
 * its layouts derive from 16:9 until edited.
 */
export function defaultShow(landscape: VideoSettings, portrait: VideoSettings): LiveShow {
  const full = (fit: FitMode): ItemLayout => ({ ...fullCanvas(fit), hidden: false });
  return {
    schema: SHOW_SCHEMA,
    formats: [
      canvasFormat('landscape', { w: landscape.width, h: landscape.height }, landscape, true),
      canvasFormat('portrait', { w: portrait.width, h: portrait.height }, portrait, false),
    ],
    sources: [
      { id: 'camera-1', kind: 'camera', name: '', deviceId: '', mirror: true },
      { id: 'verse-1', kind: 'verse', name: '', layout: 'lowerThird', style: 'ink' },
    ],
    scenes: [
      {
        id: 'scene-1',
        name: '',
        items: [
          { id: 'item-camera', sourceId: 'camera-1', name: '', visible: true, locked: false, opacity: 1, layouts: { landscape: full('fill') } },
          { id: 'item-verse', sourceId: 'verse-1', name: '', visible: true, locked: false, opacity: 1, layouts: { landscape: full('stretch') } },
        ],
      },
    ],
    programSceneId: 'scene-1',
  };
}

// ---------------------------------------------------------------------------------------------
// Validation and repair of shows from disk or IPC.

export type ShowCheck =
  | { ok: true; show: LiveShow; repairs: string[] }
  /** `newerSchema`: written by a newer app; do not overwrite it. */
  | { ok: false; reason: 'notAShow' | 'newerSchema' };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number, fallback = ''): string => (typeof v === 'string' ? Array.from(v).slice(0, max).join('') : fallback);
const num = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
const oneOf = <T extends string>(v: unknown, all: readonly T[], fallback: T): T => (all.includes(v as T) ? (v as T) : fallback);
const colour = (v: unknown, fallback: string): string => (typeof v === 'string' && validColour(v.toLowerCase()) ? v.toLowerCase() : fallback);
const idOrNull = (v: unknown): string | null => (validId(v) ? v : null);
/** `show.rs::clean_countdown`. */
function cleanCountdown(v: Obj): TextCountdown {
  return {
    mode: oneOf(v.mode, COUNTDOWN_MODES, 'duration'),
    seconds: Math.round(num(v.seconds, 1, MAX_COUNTDOWN_S, 300)),
    at: typeof v.at === 'string' && TIME_OF_DAY.test(v.at) ? v.at : '10:00',
  };
}

function cleanSize(v: unknown): Size | null {
  if (!isObj(v) || typeof v.w !== 'number' || typeof v.h !== 'number' || !(v.w > 0) || !(v.h > 0)) return null;
  return evenSize({ w: v.w, h: v.h });
}

function cleanFormat(v: unknown): CanvasFormat | null {
  if (!isObj(v) || !validFormatId(v.id)) return null;
  const base = cleanSize(v.base);
  if (!base) return null;
  const out = cleanSize(v.output) ?? base;
  return {
    id: v.id,
    name: text(v.name, MAX_NAME),
    base,
    // Same aspect as the base: the shorter side counts.
    output: scaledOutput(base, Math.min(out.w, out.h)),
    fps: Math.round(num(v.fps, 1, 60, 30)),
    videoKbps: Math.round(num(v.videoKbps, 300, 51_000, 4500)),
    active: bool(v.active, false),
  };
}

/** A cleaned source with its cleaned video filters (package O), kept only when there are any. */
function withFilters(source: Source | null, raw: unknown, repairs: string[], at: string): Source | null {
  if (!source || !isObj(raw) || raw.filters === undefined) return source;
  const filters = cleanVideoFilters(raw.filters, repairs, `${at}.filters`);
  return filters.length > 0 ? { ...source, filters } : source;
}

function cleanSource(v: unknown): Source | null {
  if (!isObj(v) || !validId(v.id) || !SOURCE_KINDS.includes(v.kind as SourceKind)) return null;
  const id = v.id;
  const name = text(v.name, MAX_NAME);
  switch (v.kind as SourceKind) {
    case 'camera':
      return { id, name, kind: 'camera', deviceId: text(v.deviceId, 256), mirror: bool(v.mirror, true), ...(v.mirrorOutput === true ? { mirrorOutput: true as const } : {}) };
    case 'screen':
      return {
        id,
        name,
        kind: 'screen',
        cursor: bool(v.cursor, true),
        surface: oneOf(v.surface, SCREEN_SURFACES, 'any'),
        fps: Math.round(num(v.fps, 1, 60, 30)),
        maxHeight: SCREEN_MAX_HEIGHTS.find((h) => h === v.maxHeight) ?? 1080,
      };
    case 'image':
      return { id, name, kind: 'image', mediaId: idOrNull(v.mediaId) };
    case 'slideshow': {
      const ids = Array.isArray(v.mediaIds) ? v.mediaIds.filter(validId).slice(0, MAX_MEDIA_IDS) : [];
      return {
        id,
        name,
        kind: 'slideshow',
        mediaIds: ids,
        intervalS: num(v.intervalS, 1, 3600, 8),
        loop: bool(v.loop, true),
        order: oneOf(v.order, ['sequence', 'shuffle'] as const, 'sequence'),
        transition: oneOf(v.transition, ['fade', 'cut'] as const, 'fade'),
        transitionMs: Math.round(num(v.transitionMs, 100, 5000, 700)),
      };
    }
    case 'video': {
      const inS = num(v.inS, 0, MAX_VIDEO_S, 0);
      // An out point at or before the in point plays to the end.
      const outS = v.outS == null ? null : num(v.outS, 0, MAX_VIDEO_S, 0);
      return {
        id,
        name,
        kind: 'video',
        mediaId: idOrNull(v.mediaId),
        loop: bool(v.loop, true),
        restart: bool(v.restart, true),
        inS,
        outS: outS !== null && outS > inS ? outS : null,
        end: oneOf(v.end, VIDEO_ENDS, 'hold'),
        muted: bool(v.muted, false),
        volume: num(v.volume, 0, 1, 1),
      };
    }
    case 'colour':
      return {
        id,
        name,
        kind: 'colour',
        colour: colour(v.colour, '#000000'),
        colour2: v.colour2 == null ? null : colour(v.colour2, '#000000'),
        angle: normaliseRotation(num(v.angle, -360, 360, 0)),
        shape: oneOf(v.shape, ['linear', 'radial'] as const, 'linear'),
        stops: (Array.isArray(v.stops) ? v.stops.filter(isObj) : []).slice(0, MAX_COLOUR_STOPS).map((c) => ({ colour: colour(c.colour, '#000000'), at: num(c.at, 0, 1, 0.5) })),
      };
    case 'text':
      return {
        id,
        name,
        kind: 'text',
        text: text(v.text, MAX_TEXT),
        font: oneOf(v.font, ['text', 'small', 'display', 'hebrew', 'mono'] as const, 'text'),
        colour: colour(v.colour, '#ffffff'),
        background: v.background == null ? null : colour(v.background, '#000000'),
        align: oneOf(v.align, ['start', 'centre', 'end'] as const, 'start'),
        size: num(v.size, 8, 400, 64),
        bold: bool(v.bold, false),
        outline: v.outline == null ? null : colour(v.outline, '#000000'),
        outlineWidth: num(v.outlineWidth, 0, 40, 4),
        shadow: v.shadow == null ? null : colour(v.shadow, '#000000'),
        wrap: bool(v.wrap, true),
        ticker: bool(v.ticker, false),
        tickerSpeed: num(v.tickerSpeed, 10, 2000, 150),
        ...(isObj(v.countdown) ? { countdown: cleanCountdown(v.countdown) } : {}),
      };
    case 'verse':
      return { id, name, kind: 'verse', layout: oneOf(v.layout, ['lowerThird', 'fullScreen'] as const, 'lowerThird'), style: oneOf(v.style, VERSE_STYLES, 'ink') };
    case 'slide':
      return { id, name, kind: 'slide', deckId: idOrNull(v.deckId), follow: bool(v.follow, true), ...(v.design === 'theme' ? { design: 'theme' as const } : {}), ...(v.portrait === 'letterbox' ? { portrait: 'letterbox' as const } : {}) };
    case 'quiz':
      return { id, name, kind: 'quiz', style: oneOf(v.style, VERSE_STYLES, 'ink') };
    case 'card':
      return { id, name, kind: 'card', placement: oneOf(v.placement, CARD_PLACEMENTS, 'lowerThird'), style: oneOf(v.style, VERSE_STYLES, 'ink') };
  }
}

function cleanLayout(v: unknown): ItemLayout | null {
  if (!isObj(v)) return null;
  const w = num(v.w, MIN_FRACTION, MAX_EXTENT, NaN);
  const h = num(v.h, MIN_FRACTION, MAX_EXTENT, NaN);
  if (Number.isNaN(w) || Number.isNaN(h)) return null;
  const c = isObj(v.crop) ? v.crop : {};
  return {
    x: num(v.x, -MAX_EXTENT, MAX_EXTENT, 0),
    y: num(v.y, -MAX_EXTENT, MAX_EXTENT, 0),
    w,
    h,
    rotation: normaliseRotation(num(v.rotation, -1e6, 1e6, 0)),
    crop: clampCrop({ l: num(c.l, 0, 1, 0), t: num(c.t, 0, 1, 0), r: num(c.r, 0, 1, 0), b: num(c.b, 0, 1, 0) }),
    fit: oneOf(v.fit, FIT_MODES, 'fit'),
    hidden: bool(v.hidden, false),
  };
}

function cleanItem(v: unknown, sources: ReadonlySet<string>, formats: ReadonlySet<string>, repairs: string[], at: string): SceneItem | null {
  if (!isObj(v) || !validId(v.id) || !validId(v.sourceId) || !sources.has(v.sourceId)) return null;
  const layouts: Record<string, ItemLayout> = {};
  if (isObj(v.layouts)) {
    for (const [key, raw] of Object.entries(v.layouts)) {
      const layout = formats.has(key) ? cleanLayout(raw) : null;
      if (layout) layouts[key] = layout;
      else repairs.push(`${at}.layouts.${key}: dropped`);
    }
  }
  return {
    id: v.id,
    sourceId: v.sourceId,
    name: text(v.name, MAX_NAME),
    visible: bool(v.visible, true),
    locked: bool(v.locked, false),
    opacity: num(v.opacity, 0, 1, 1),
    layouts,
  };
}

/** Keeps the first entry per id, at most `max` entries; logs what was dropped. */
function uniqueList<T extends { id: string }>(raw: unknown, clean: (v: unknown, at: string) => T | null, max: number, repairs: string[], at: string): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  const list = Array.isArray(raw) ? raw : [];
  if (!Array.isArray(raw) && raw !== undefined) repairs.push(`${at}: not a list`);
  list.forEach((v, i) => {
    const item = clean(v, `${at}[${i}]`);
    if (!item) return void repairs.push(`${at}[${i}]: dropped`);
    if (seen.has(item.id)) return void repairs.push(`${at}[${i}]: duplicate id dropped`);
    if (out.length >= max) return void repairs.push(`${at}[${i}]: over the limit of ${max}`);
    seen.add(item.id);
    out.push(item);
  });
  return out;
}

/** Edition codes of verse entries (`bible.szdb` codes, `M_LXXG`, module codes). */
const EDITION_CODE = /^[A-Za-z0-9_-]{1,40}$/;
/** Lowest and highest canon id (`core/bibleref/canon.ts`: book 1–66, chapter and verse 0–999). */
const MIN_CANON = 1_000_000;
const MAX_CANON = 66_999_999;
const canon = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= MIN_CANON && v <= MAX_CANON ? v : null);
/** An integer within [lo, hi], else null. */
const intIn = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null);
/** Ids of the documents and cues an entry was built from (sermon, note and project ids). */
const GROUP_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const groupId = (v: unknown): v is string => typeof v === 'string' && GROUP_ID.test(v);
/** Highest plan day (27 years of daily readings). */
const MAX_PLAN_DAY = 9999;
/** Years of timeline events. */
const MIN_YEAR = -9999;
const MAX_YEAR = 9999;

/** Canon ranges of verse, compare and plan entries: one book per range, in order, at most `MAX_RUN_RANGES`. */
function cleanRanges(v: unknown): [number, number][] {
  const ranges: [number, number][] = [];
  for (const r of Array.isArray(v) ? v : []) {
    if (ranges.length >= MAX_RUN_RANGES) break;
    if (!Array.isArray(r) || r.length !== 2) continue;
    const from = canon(r[0]);
    const to = canon(r[1]);
    if (from === null || to === null || to < from || Math.floor(from / 1_000_000) !== Math.floor(to / 1_000_000)) continue;
    ranges.push([from, to]);
  }
  return ranges;
}

/** Strings of a list, at most `max` of them, each cut to `chars`. */
const strings = (v: unknown, max: number, chars: number): string[] =>
  (Array.isArray(v) ? v : [])
    .filter((o): o is string => typeof o === 'string')
    .slice(0, max)
    .map((o) => text(o, chars));

/**
 * Payload cleaners per run-sheet kind: every field gets its default when missing or broken; null
 * when the entry cannot be repaired (no valid range, too few options, nothing to show). Unknown
 * kinds and unknown fields are dropped: a quote keeps its reference and two labels, never a text.
 * `show.rs::clean_run_item` has the same arms (parity cases in `check-show.cases.json`).
 */
const RUN_KINDS: { [K in RunKind]: (v: Obj, id: string) => RunItemOf<K> | null } = {
  verse: (v, id) => {
    if (typeof v.edition !== 'string' || !EDITION_CODE.test(v.edition)) return null;
    const ranges = cleanRanges(v.ranges);
    return ranges.length > 0 ? { id, kind: 'verse', ranges, edition: v.edition } : null;
  },
  quiz: (v, id) => {
    const options = strings(v.options, MAX_QUIZ_OPTIONS, MAX_QUIZ_OPTION);
    if (options.length < 2) return null;
    return { id, kind: 'quiz', question: text(v.question, MAX_QUIZ_QUESTION), options, answer: Math.round(num(v.answer, 0, options.length - 1, 0)) };
  },
  point: (v, id) => {
    const p: RunPoint = { id, kind: 'point', number: text(v.number, MAX_RUN_TAG), title: text(v.title, MAX_RUN_TITLE), sub: text(v.sub, MAX_RUN_LINE) };
    return p.number === '' && p.title === '' && p.sub === '' ? null : p;
  },
  outline: (v, id) => {
    const points = strings(v.points, MAX_OUTLINE_POINTS, MAX_RUN_TITLE);
    if (points.length === 0) return null;
    return { id, kind: 'outline', title: text(v.title, MAX_RUN_TITLE), points, active: intIn(v.active, 0, points.length - 1) };
  },
  text: (v, id) => {
    const t: RunText = { id, kind: 'text', title: text(v.title, MAX_RUN_TITLE), text: text(v.text, MAX_TEXT), source: text(v.source, MAX_RUN_TITLE) };
    return t.title === '' && t.text === '' ? null : t;
  },
  quote: (v, id) => {
    const workId = intIn(v.workId, 1, MAX_REF_NUMBER);
    const blockId = intIn(v.blockId, 0, MAX_REF_NUMBER);
    if (workId === null || blockId === null) return null;
    const start = intIn(v.start, 0, MAX_REF_NUMBER);
    const end = intIn(v.end, 0, MAX_REF_NUMBER);
    // An end at or before the start: to the end of the block.
    return { id, kind: 'quote', workId, blockId, start, end: start !== null && end !== null && end <= start ? null : end, author: text(v.author, MAX_RUN_LABEL), work: text(v.work, MAX_RUN_TITLE) };
  },
  word: (v, id) => {
    const lemma = text(v.lemma, MAX_RUN_LABEL);
    if (lemma === '') return null;
    return {
      id,
      kind: 'word',
      lemma,
      hebrew: bool(v.hebrew, false),
      translit: text(v.translit, MAX_RUN_LABEL),
      strong: text(v.strong, MAX_RUN_TAG),
      gloss: text(v.gloss, MAX_RUN_LABEL),
      meaning: text(v.meaning, MAX_WORD_MEANING),
      licence: text(v.licence, MAX_RUN_TITLE),
    };
  },
  compare: (v, id) => {
    const ranges = cleanRanges(v.ranges);
    const editions = [...new Set((Array.isArray(v.editions) ? v.editions : []).filter((e): e is string => typeof e === 'string' && EDITION_CODE.test(e)))].slice(0, MAX_COMPARE_EDITIONS);
    return ranges.length > 0 && editions.length >= 2 ? { id, kind: 'compare', ranges, editions } : null;
  },
  person: (v, id) => {
    const name = text(v.name, MAX_RUN_LABEL);
    if (name === '') return null;
    return { id, kind: 'person', name, dates: text(v.dates, MAX_RUN_LABEL), role: text(v.role, MAX_RUN_TITLE), portrait: idOrNull(v.portrait) };
  },
  timeline: (v, id) => {
    const events = (Array.isArray(v.events) ? v.events : [])
      .filter((e): e is Obj => isObj(e) && intIn(e.year, MIN_YEAR, MAX_YEAR) !== null)
      .slice(0, MAX_TIMELINE_EVENTS)
      .map((e) => ({ year: e.year as number, label: text(e.label, MAX_RUN_LABEL) }));
    if (events.length === 0) return null;
    return { id, kind: 'timeline', title: text(v.title, MAX_RUN_TITLE), events, focus: Math.round(num(v.focus, 0, events.length - 1, 0)) };
  },
  picture: (v, id) => (validId(v.mediaId) ? { id, kind: 'picture', mediaId: v.mediaId, caption: text(v.caption, MAX_RUN_TITLE), credit: text(v.credit, MAX_RUN_TITLE) } : null),
  dossier: (v, id) =>
    validId(v.dossierId) ? { id, kind: 'dossier', dossierId: v.dossierId, title: text(v.title, MAX_RUN_TITLE), question: text(v.question, MAX_RUN_LINE), reference: text(v.reference, MAX_RUN_LABEL) } : null,
  plan: (v, id) => {
    const readings = cleanRanges(v.readings);
    return readings.length > 0 ? { id, kind: 'plan', plan: text(v.plan, MAX_RUN_LABEL), day: Math.round(num(v.day, 1, MAX_PLAN_DAY, 1)), readings } : null;
  },
  slide: (v, id) => (validId(v.deckId) ? { id, kind: 'slide', deckId: v.deckId, index: Math.round(num(v.index, 0, MAX_SLIDE_INDEX, 0)) } : null),
};

/** The run-sheet kinds `checkShow` keeps. */
export const RUN_KIND_LIST: readonly RunKind[] = Object.keys(RUN_KINDS) as RunKind[];

/** `group` of an entry: a document id is needed; the rest gets defaults. */
function cleanGroup(v: unknown): RunGroup | null {
  if (!isObj(v) || !groupId(v.docId)) return null;
  return {
    docId: v.docId,
    cueId: groupId(v.cueId) ? v.cueId : '',
    title: text(v.title, MAX_RUN_LABEL),
    plannedS: v.plannedS == null ? null : Math.round(num(v.plannedS, 0, MAX_VIDEO_S, 0)),
  };
}

/**
 * A run-sheet entry: a valid id, a known kind and its cleaned payload with the envelope's `group`
 * and `notes` (left out when missing or empty), or null. Also checks every entry a workspace
 * window sends (`src/live/content/`).
 */
export function cleanRunItem(v: unknown): RunItem | null {
  if (!isObj(v) || !validId(v.id) || typeof v.kind !== 'string' || !Object.hasOwn(RUN_KINDS, v.kind)) return null;
  const item = RUN_KINDS[v.kind as RunKind](v, v.id);
  if (!item) return null;
  const group = cleanGroup(v.group);
  const notes = text(v.notes, MAX_RUN_NOTES);
  return { ...item, ...(group ? { group } : {}), ...(notes !== '' ? { notes } : {}) };
}

/** The look with its defaults for what is missing or broken. */
function cleanLook(v: unknown): ShowLook {
  const o = isObj(v) ? v : {};
  return { style: oneOf(o.style, VERSE_STYLES, DEFAULT_LOOK.style), lowerThirdS: Math.round(num(o.lowerThirdS, 0, MAX_LOWER_THIRD_S, DEFAULT_LOOK.lowerThirdS)) };
}

/** Brings an older schema to the current one (schema 1 is the first). */
function migrate(raw: Obj): Obj {
  return raw;
}

/**
 * Studio settings (package I): defaults for what is missing or broken, the length clamped, scene
 * references checked (an unknown preview scene becomes the program scene, an unknown panic scene
 * none).
 */
function cleanStudio(v: unknown, sceneIds: ReadonlySet<string>, programSceneId: string, repairs: string[]): StudioMode {
  const o = isObj(v) ? v : {};
  if (!isObj(v)) repairs.push('studio: not an object, defaults used');
  const t = isObj(o.transition) ? o.transition : {};
  let previewSceneId = programSceneId;
  if (typeof o.previewSceneId === 'string' && sceneIds.has(o.previewSceneId)) previewSceneId = o.previewSceneId;
  else if (o.previewSceneId !== undefined) repairs.push('studio.previewSceneId: unknown, program scene used');
  let panicSceneId: string | null = null;
  if (typeof o.panicSceneId === 'string' && sceneIds.has(o.panicSceneId)) panicSceneId = o.panicSceneId;
  else if (o.panicSceneId !== undefined && o.panicSceneId !== null) repairs.push('studio.panicSceneId: unknown, none');
  return {
    on: bool(o.on, false),
    previewSceneId,
    transition: {
      kind: oneOf(t.kind, TRANSITION_KINDS, DEFAULT_TRANSITION.kind),
      ms: Math.round(num(t.ms, MIN_TRANSITION_MS, MAX_TRANSITION_MS, DEFAULT_TRANSITION_MS)),
      direction: oneOf(t.direction, SLIDE_DIRECTIONS, DEFAULT_TRANSITION.direction),
    },
    panicSceneId,
  };
}

/**
 * Validates a show from disk or IPC and repairs what it can: unknown or broken entries are
 * dropped, numbers clamped, sizes made even, references checked, limits enforced. `repairs` lists
 * what changed (English, for the log; never shown as UI text).
 */
export function checkShow(raw: unknown): ShowCheck {
  if (!isObj(raw) || typeof raw.schema !== 'number' || !Number.isInteger(raw.schema) || raw.schema < 1) return { ok: false, reason: 'notAShow' };
  if (raw.schema > SHOW_SCHEMA) return { ok: false, reason: 'newerSchema' };
  const v = migrate(raw);
  const repairs: string[] = [];

  const formats = uniqueList(v.formats, (f) => cleanFormat(f), MAX_FORMATS, repairs, 'formats');
  if (formats.length === 0) {
    formats.push(canvasFormat('landscape', { w: 1280, h: 720 }, { fps: 30, kbps: 4500 }, true));
    repairs.push('formats: none, 16:9 added');
  }
  let active = 0;
  for (const f of formats) {
    if (f.active && ++active > MAX_ACTIVE_FORMATS) {
      f.active = false;
      repairs.push(`formats.${f.id}: over ${MAX_ACTIVE_FORMATS} active, turned off`);
    }
  }
  if (active === 0) {
    formats[0]!.active = true;
    repairs.push(`formats.${formats[0]!.id}: none active, turned on`);
  }

  const sources = uniqueList(v.sources, (s, at) => withFilters(cleanSource(s), s, repairs, at), MAX_SOURCES, repairs, 'sources');
  const sourceIds = new Set(sources.map((s) => s.id));
  const formatIds = new Set(formats.map((f) => f.id));
  const scenes = uniqueList(
    v.scenes,
    (s, at) => {
      if (!isObj(s) || !validId(s.id)) return null;
      const items = uniqueList(s.items, (item, itemAt) => cleanItem(item, sourceIds, formatIds, repairs, itemAt), MAX_ITEMS, repairs, `${at}.items`);
      return { id: s.id, name: text(s.name, MAX_NAME), items };
    },
    MAX_SCENES,
    repairs,
    'scenes',
  );
  if (scenes.length === 0) {
    scenes.push({ id: 'scene-1', name: '', items: [] });
    repairs.push('scenes: none, an empty scene added');
  }
  let programSceneId = typeof v.programSceneId === 'string' ? v.programSceneId : '';
  if (!scenes.some((s) => s.id === programSceneId)) {
    programSceneId = scenes[0]!.id;
    repairs.push('programSceneId: unknown, first scene used');
  }
  // Only written when it has entries, so shows without a run sheet keep their shape.
  const runSheet = uniqueList(v.runSheet, (r) => cleanRunItem(r), MAX_RUN_ITEMS, repairs, 'runSheet');
  const show: LiveShow = { schema: SHOW_SCHEMA, formats, sources, scenes, programSceneId, ...(runSheet.length > 0 ? { runSheet } : {}) };
  // The audio mixer's settings: only kept when the show has them (absent = the default mix).
  const audio = v.audio === undefined ? null : cleanAudioMix(v.audio, sourceIds, repairs);
  if (audio) show.audio = audio;
  // Studio mode: only kept when the show has it (absent = quick mode with cuts).
  const studio = v.studio === undefined ? null : cleanStudio(v.studio, new Set(scenes.map((s) => s.id)), programSceneId, repairs);
  if (studio) show.studio = studio;
  // The look (package S3): only written when the show has one, so older shows keep their shape.
  if (v.look !== undefined) show.look = cleanLook(v.look);
  // Recording settings (package K): kept only when the show has them.
  if (isObj(v.recording)) show.recording = { formats: oneOf(v.recording.formats, RECORD_FORMATS, 'primary') };
  return { ok: true, show, repairs };
}
