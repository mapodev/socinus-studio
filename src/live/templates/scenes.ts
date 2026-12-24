/**
 * Scene templates of the Live Studio (1.0.0 package N, PLAN §12 row N): ready-made scenes laid out
 * for every canvas format of the show (16:9 and 9:16 at once, `frame.ts`), added as editable copies
 * (new ids; nothing links back to the template). A camera, the verse layers and window captures are
 * shared with the scenes that already use them; texts and backgrounds are the scene's own.
 *
 * Window captures (chat, presentation) are screen sources whose id says their role (`chat-…`,
 * `slides-…`), so later templates find them again. The user picks the window in the source's
 * properties (the system picker opens only from a click, package G); until then it shows the test
 * picture on a dark frame. The presentation is captured as a window until the slide source
 * paints (package S5); then the slides template can use it instead.
 */
import { addTexts } from '../../app/i18n';
import { lowerThirdBox } from '../overlay';
import {
  MAX_ITEMS,
  MAX_SCENES,
  MAX_SOURCES,
  newId,
  studioOf,
  type CameraSource,
  type ColourSource,
  type LiveShow,
  type Scene,
  type SceneItem,
  type ScreenSource,
  type Source,
  type TextSource,
  type VerseSource,
} from '../scene/model';
import type { RoutedDestination } from '../content/safe';
import type { FitMode } from '../scene/transform';
import { FULL, frameOf, heightFor, inSafe, place, textBox, textHeight, type Box, type Frame } from './frame';

addTexts({
  de: {
    'live.templates.scene.starting-soon': 'Gleich geht’s los',
    'live.templates.scene.starting-soon.desc': 'Hintergrund, Titel und Countdown bis zum Beginn.',
    'live.templates.scene.just-talking': 'Nur Kamera',
    'live.templates.scene.just-talking.desc': 'Kamera über das ganze Bild mit Namenseinblendung.',
    'live.templates.scene.sermon': 'Predigt',
    'live.templates.scene.sermon.desc': 'Kamera, Bibelvers als Bauchbinde und Predigttitel.',
    'live.templates.scene.bible-study': 'Bibelarbeit',
    'live.templates.scene.bible-study.desc': 'Vers groß als Karte, Kamera daneben (9:16: darunter).',
    'live.templates.scene.slides-camera': 'Folien und Kamera',
    'live.templates.scene.slides-camera.desc': 'Präsentationsfenster groß, Kamera daneben.',
    'live.templates.scene.screen-camera': 'Bildschirm und Kamera',
    'live.templates.scene.screen-camera.desc': 'Bildschirm oder Fenster mit Kamera im Bild-im-Bild.',
    'live.templates.scene.interview': 'Gespräch (zwei Kameras)',
    'live.templates.scene.interview.desc': 'Zwei Kameras nebeneinander (9:16: übereinander) mit Namen.',
    'live.templates.scene.portrait-talk': 'Hochkant-Gespräch (TikTok)',
    'live.templates.scene.portrait-talk.desc': 'Kamera, Thema oben, Vers über den Bedienelementen der Apps.',
    'live.templates.scene.just-chatting': 'Just Chatting (Twitch)',
    'live.templates.scene.just-chatting.desc': 'Kamera, Chat-Fenster in eigener Spalte, Themenzeile.',
    'live.templates.scene.brb': 'Gleich zurück',
    'live.templates.scene.brb.desc': 'Pausenbild; wird die Notfall-Szene, wenn keine gewählt ist.',
    'live.templates.scene.ending': 'Abschluss',
    'live.templates.scene.ending.desc': 'Dankeschön und Gruß zum Schluss.',
    'live.templates.text.startingSoon': 'Gleich geht’s los',
    'live.templates.text.startingSub': 'Die Übertragung beginnt in Kürze.',
    'live.templates.text.name': 'Name · Thema',
    'live.templates.text.sermonTitle': 'Predigttitel',
    'live.templates.text.guest': 'Gast',
    'live.templates.text.host': 'Gastgeber',
    'live.templates.text.topic': 'Thema des Tages',
    'live.templates.text.brb': 'Gleich zurück',
    'live.templates.text.brbSub': 'Wir sind in einem Moment wieder da.',
    'live.templates.text.thanks': 'Danke fürs Zuschauen',
    'live.templates.text.thanksSub': 'Bis zum nächsten Mal!',
    'live.templates.source.chat': 'Chatfenster',
    'live.templates.source.slides': 'Präsentation',
    'live.templates.source.background': 'Hintergrund',
    'live.templates.source.panel': 'Rahmen',
  },
  en: {
    'live.templates.scene.starting-soon': 'Starting soon',
    'live.templates.scene.starting-soon.desc': 'Background, title and a countdown to the start.',
    'live.templates.scene.just-talking': 'Just talking',
    'live.templates.scene.just-talking.desc': 'The camera over the whole picture with a name tag.',
    'live.templates.scene.sermon': 'Sermon',
    'live.templates.scene.sermon.desc': 'Camera, the Bible verse as a lower third and the sermon title.',
    'live.templates.scene.bible-study': 'Bible study',
    'live.templates.scene.bible-study.desc': 'The verse large as a card, the camera beside it (9:16: below).',
    'live.templates.scene.slides-camera': 'Slides and camera',
    'live.templates.scene.slides-camera.desc': 'The presentation window large, the camera beside it.',
    'live.templates.scene.screen-camera': 'Screen and camera',
    'live.templates.scene.screen-camera.desc': 'A screen or window with the camera picture-in-picture.',
    'live.templates.scene.interview': 'Interview (two cameras)',
    'live.templates.scene.interview.desc': 'Two cameras side by side (9:16: one above the other) with names.',
    'live.templates.scene.portrait-talk': 'Portrait talk (TikTok)',
    'live.templates.scene.portrait-talk.desc': 'Camera, the topic at the top, the verse above the apps’ buttons.',
    'live.templates.scene.just-chatting': 'Just chatting (Twitch)',
    'live.templates.scene.just-chatting.desc': 'Camera, the chat window in a column of its own, a topic line.',
    'live.templates.scene.brb': 'Be right back',
    'live.templates.scene.brb.desc': 'A pause picture; it becomes the panic scene when none is chosen.',
    'live.templates.scene.ending': 'Ending',
    'live.templates.scene.ending.desc': 'Thanks and a goodbye at the end.',
    'live.templates.text.startingSoon': 'Starting soon',
    'live.templates.text.startingSub': 'The stream begins in a moment.',
    'live.templates.text.name': 'Name · Topic',
    'live.templates.text.sermonTitle': 'Sermon title',
    'live.templates.text.guest': 'Guest',
    'live.templates.text.host': 'Host',
    'live.templates.text.topic': 'Today’s topic',
    'live.templates.text.brb': 'Be right back',
    'live.templates.text.brbSub': 'We will be back in a moment.',
    'live.templates.text.thanks': 'Thank you for watching',
    'live.templates.text.thanksSub': 'See you next time!',
    'live.templates.source.chat': 'Chat',
    'live.templates.source.slides': 'Presentation',
    'live.templates.source.background': 'Background',
    'live.templates.source.panel': 'Frame',
  },
  pl: {
    'live.templates.scene.starting-soon': 'Zaraz zaczynamy',
    'live.templates.scene.starting-soon.desc': 'Tło, tytuł i odliczanie do początku.',
    'live.templates.scene.just-talking': 'Tylko kamera',
    'live.templates.scene.just-talking.desc': 'Kamera na cały obraz z podpisem.',
    'live.templates.scene.sermon': 'Kazanie',
    'live.templates.scene.sermon.desc': 'Kamera, werset jako pasek dolny i tytuł kazania.',
    'live.templates.scene.bible-study': 'Studium biblijne',
    'live.templates.scene.bible-study.desc': 'Werset duży jako karta, obok kamera (9:16: pod spodem).',
    'live.templates.scene.slides-camera': 'Slajdy i kamera',
    'live.templates.scene.slides-camera.desc': 'Duże okno prezentacji, obok kamera.',
    'live.templates.scene.screen-camera': 'Ekran i kamera',
    'live.templates.scene.screen-camera.desc': 'Ekran lub okno z kamerą w obrazie w obrazie.',
    'live.templates.scene.interview': 'Rozmowa (dwie kamery)',
    'live.templates.scene.interview.desc': 'Dwie kamery obok siebie (9:16: jedna nad drugą) z imionami.',
    'live.templates.scene.portrait-talk': 'Rozmowa pionowa (TikTok)',
    'live.templates.scene.portrait-talk.desc': 'Kamera, temat u góry, werset nad przyciskami aplikacji.',
    'live.templates.scene.just-chatting': 'Rozmowy z widzami (Twitch)',
    'live.templates.scene.just-chatting.desc': 'Kamera, okno czatu we własnej kolumnie, linia tematu.',
    'live.templates.scene.brb': 'Zaraz wracamy',
    'live.templates.scene.brb.desc': 'Obraz przerwy; staje się sceną awaryjną, gdy żadna nie jest wybrana.',
    'live.templates.scene.ending': 'Zakończenie',
    'live.templates.scene.ending.desc': 'Podziękowanie i pożegnanie na koniec.',
    'live.templates.text.startingSoon': 'Zaraz zaczynamy',
    'live.templates.text.startingSub': 'Transmisja rozpocznie się za chwilę.',
    'live.templates.text.name': 'Imię · Temat',
    'live.templates.text.sermonTitle': 'Tytuł kazania',
    'live.templates.text.guest': 'Gość',
    'live.templates.text.host': 'Prowadzący',
    'live.templates.text.topic': 'Temat dnia',
    'live.templates.text.brb': 'Zaraz wracamy',
    'live.templates.text.brbSub': 'Wrócimy za chwilę.',
    'live.templates.text.thanks': 'Dziękujemy za oglądanie',
    'live.templates.text.thanksSub': 'Do zobaczenia następnym razem!',
    'live.templates.source.chat': 'Czat',
    'live.templates.source.slides': 'Prezentacja',
    'live.templates.source.background': 'Tło',
    'live.templates.source.panel': 'Ramka',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;

export type SceneTemplateId =
  | 'starting-soon'
  | 'just-talking'
  | 'sermon'
  | 'bible-study'
  | 'slides-camera'
  | 'screen-camera'
  | 'interview'
  | 'portrait-talk'
  | 'just-chatting'
  | 'brb'
  | 'ending';

/** What a template item shows: a shared source (camera, verse, window) or one of its own. */
export type SourceSpec =
  | { kind: 'camera'; n: 1 | 2 }
  | { kind: 'screen'; role: 'screen' | 'chat' | 'slides' }
  | { kind: 'verse'; layout: VerseSource['layout'] }
  | { kind: 'text'; name?: string; text: string; style: Partial<TextSource> }
  | { kind: 'colour'; name: string; colour: string; colour2: string | null; angle?: number; shape?: ColourSource['shape'] };

export interface ItemSpec {
  source: SourceSpec;
  layout: (f: Frame) => Box;
  fit?: FitMode;
  name?: string;
}

/** Which format a template is made for first (both are always laid out). */
export type TemplateFormat = 'landscape' | 'portrait' | 'both';

export interface SceneTemplate {
  id: SceneTemplateId;
  best: TemplateFormat;
  /** Its items, bottom first (texts already in the user's language). */
  items: (t: T) => ItemSpec[];
  /** Becomes the show's panic scene when it has none (`studio.panicSceneId`). */
  panic?: boolean;
}

// Looks: dark backgrounds with light text, so the picture reads on phones and TVs alike.
const WHITE = '#ffffff';
const SHADOW = '#00000099';
const TAG_BG = '#000000aa';
const GOLD = '#f2d38a';
const SOFT = '#dbe4f0';

const title = (text: string, size: number, colour = WHITE): SourceSpec => ({ kind: 'text', text, style: { font: 'display', bold: true, size, colour, align: 'centre', shadow: SHADOW, wrap: true } });
const line = (text: string, size: number, colour = SOFT): SourceSpec => ({ kind: 'text', text, style: { font: 'text', bold: false, size, colour, align: 'centre', shadow: SHADOW, wrap: true } });
const tag = (text: string, size = 40, align: TextSource['align'] = 'start'): SourceSpec => ({ kind: 'text', text, style: { font: 'display', bold: true, size, colour: WHITE, background: TAG_BG, align, shadow: null, wrap: true } });
const backdrop = (t: T, colour: string, colour2: string, angle = 160): SourceSpec => ({ kind: 'colour', name: t('live.templates.source.background'), colour, colour2, angle, shape: 'linear' });
const panel = (t: T): SourceSpec => ({ kind: 'colour', name: t('live.templates.source.panel'), colour: '#0b1220', colour2: null });

const CAMERA_1: SourceSpec = { kind: 'camera', n: 1 };
const CAMERA_2: SourceSpec = { kind: 'camera', n: 2 };
const LOWER_THIRD: SourceSpec = { kind: 'verse', layout: 'lowerThird' };

/** The verse lower third's own box (`overlay.ts`), above what the apps cover in portrait. */
const lowerThird = (f: Frame): Box => lowerThirdBox(f.base, f.zones);
/** A name tag at the bottom of the safe area, `from`–`to` of its width. */
const bottomTag = (f: Frame, size: number, from = 0, to = 0.45): Box => textBox(f, size, 1, 1, from, f.portrait ? 1 : to);

export const SCENE_TEMPLATES: readonly SceneTemplate[] = [
  {
    id: 'starting-soon',
    best: 'both',
    items: (t) => [
      { source: backdrop(t, '#0d1524', '#22395a'), layout: () => FULL, fit: 'stretch' },
      { source: title(t('live.templates.text.startingSoon'), 96), layout: (f) => textBox(f, 96, f.portrait ? 2 : 1, f.portrait ? 0.3 : 0.34) },
      {
        source: { kind: 'text', text: '{time}', style: { font: 'mono', bold: true, size: 150, colour: GOLD, align: 'centre', shadow: SHADOW, wrap: false, countdown: { mode: 'duration', seconds: 300, at: '10:00' } } },
        layout: (f) => textBox(f, 150, 1, f.portrait ? 0.52 : 0.56),
      },
      { source: line(t('live.templates.text.startingSub'), 40), layout: (f) => textBox(f, 40, f.portrait ? 2 : 1, f.portrait ? 0.72 : 0.76) },
    ],
  },
  {
    id: 'just-talking',
    best: 'both',
    items: (t) => [
      { source: CAMERA_1, layout: () => FULL, fit: 'fill' },
      { source: tag(t('live.templates.text.name')), layout: (f) => bottomTag(f, 40) },
    ],
  },
  {
    id: 'sermon',
    best: 'landscape',
    items: (t) => [
      { source: CAMERA_1, layout: () => FULL, fit: 'fill' },
      { source: tag(t('live.templates.text.sermonTitle'), 36), layout: (f) => textBox(f, 36, 1, 0, 0, f.portrait ? 1 : 0.4) },
      { source: LOWER_THIRD, layout: lowerThird },
    ],
  },
  {
    id: 'bible-study',
    best: 'both',
    items: (t) => [
      { source: backdrop(t, '#1a2233', '#2b3a55'), layout: () => FULL, fit: 'stretch' },
      { source: { kind: 'verse', layout: 'fullScreen' }, layout: (f) => (f.portrait ? inSafe(f, 0, 0, 1, 0.6) : inSafe(f, 0, 0, 0.66, 1)) },
      {
        source: CAMERA_1,
        fit: 'fill',
        layout: (f) => {
          const s = f.safe;
          if (f.portrait) return { x: s.x, y: s.y + 0.63 * s.h, w: s.w, h: 0.37 * s.h };
          const w = 0.31 * s.w;
          const h = heightFor(f, w);
          return { x: s.x + s.w - w, y: s.y + (s.h - h) / 2, w, h };
        },
      },
    ],
  },
  {
    id: 'slides-camera',
    best: 'landscape',
    items: (t) => {
      const slides = (f: Frame): Box => {
        const s = f.safe;
        const w = f.portrait ? s.w : 0.72 * s.w;
        return { x: s.x, y: f.portrait ? s.y : s.y + (s.h - heightFor(f, w)) / 2, w, h: heightFor(f, w) };
      };
      return [
        { source: backdrop(t, '#1a2233', '#2b3a55'), layout: () => FULL, fit: 'stretch' },
        { source: panel(t), layout: slides, fit: 'stretch' },
        { source: { kind: 'screen', role: 'slides' }, layout: slides },
        {
          source: CAMERA_1,
          fit: 'fill',
          layout: (f) => {
            const s = f.safe;
            const top = slides(f);
            if (f.portrait) return { x: s.x, y: top.y + top.h + 0.02, w: s.w, h: s.y + s.h - (top.y + top.h + 0.02) };
            const x = top.x + top.w + 0.02;
            return { x, y: top.y, w: s.x + s.w - x, h: heightFor(f, s.x + s.w - x) };
          },
        },
      ];
    },
  },
  {
    id: 'screen-camera',
    best: 'landscape',
    items: (t) => [
      { source: panel(t), layout: () => FULL, fit: 'stretch' },
      { source: { kind: 'screen', role: 'screen' }, layout: (f) => (f.portrait ? { x: 0, y: f.safe.y, w: 1, h: heightFor(f, 1) } : FULL) },
      {
        source: CAMERA_1,
        fit: 'fill',
        layout: (f) => {
          const s = f.safe;
          if (f.portrait) {
            const y = s.y + heightFor(f, 1) + 0.02;
            return { x: s.x, y, w: s.w, h: s.y + s.h - y };
          }
          const w = 0.24;
          const h = heightFor(f, w);
          return { x: s.x + s.w - w, y: s.y + s.h - h, w, h };
        },
      },
    ],
  },
  {
    id: 'interview',
    best: 'both',
    items: (t) => [
      { source: CAMERA_1, layout: (f) => (f.portrait ? { x: 0, y: 0, w: 1, h: 0.5 } : { x: 0, y: 0, w: 0.5, h: 1 }), fit: 'fill' },
      { source: CAMERA_2, layout: (f) => (f.portrait ? { x: 0, y: 0.5, w: 1, h: 0.5 } : { x: 0.5, y: 0, w: 0.5, h: 1 }), fit: 'fill' },
      {
        source: tag(t('live.templates.text.host'), 40),
        layout: (f) => {
          if (!f.portrait) return bottomTag(f, 40, 0, 0.4);
          const h = textHeight(f, 40);
          return { x: f.safe.x, y: 0.5 - h - 0.01, w: f.safe.w, h };
        },
      },
      { source: tag(t('live.templates.text.guest'), 40), layout: (f) => (f.portrait ? bottomTag(f, 40) : bottomTag(f, 40, 0.53, 0.93)) },
    ],
  },
  {
    id: 'portrait-talk',
    best: 'portrait',
    items: (t) => [
      { source: CAMERA_1, layout: () => FULL, fit: 'fill' },
      { source: tag(t('live.templates.text.topic'), 52, 'centre'), layout: (f) => textBox(f, 52, f.portrait ? 2 : 1, 0, f.portrait ? 0 : 0.2, f.portrait ? 1 : 0.8) },
      { source: LOWER_THIRD, layout: lowerThird },
    ],
  },
  {
    id: 'just-chatting',
    best: 'landscape',
    items: (t) => {
      // The chat keeps a column of its own (landscape) or the band above the apps' buttons (portrait).
      const chat = (f: Frame): Box => (f.portrait ? inSafe(f, 0, 0.62, 1, 0.38) : inSafe(f, 0.75, 0, 0.25, 1));
      return [
        { source: backdrop(t, '#16122a', '#2d2450', 135), layout: () => FULL, fit: 'stretch' },
        { source: CAMERA_1, layout: (f) => (f.portrait ? { x: 0, y: 0, w: 1, h: f.safe.y + 0.6 * f.safe.h } : inSafe(f, 0, 0, 0.72, 0.84)), fit: 'fill' },
        { source: panel(t), layout: chat, fit: 'stretch' },
        { source: { kind: 'screen', role: 'chat' }, layout: chat },
        { source: tag(t('live.templates.text.topic'), 44), layout: (f) => (f.portrait ? textBox(f, 44, 1, 0) : textBox(f, 44, 1, 1, 0, 0.72)) },
      ];
    },
  },
  {
    id: 'brb',
    best: 'both',
    panic: true,
    items: (t) => [
      { source: backdrop(t, '#1d1a24', '#3a2f4a'), layout: () => FULL, fit: 'stretch' },
      { source: title(t('live.templates.text.brb'), 110), layout: (f) => textBox(f, 110, f.portrait ? 2 : 1, 0.42) },
      { source: line(t('live.templates.text.brbSub'), 44), layout: (f) => textBox(f, 44, f.portrait ? 2 : 1, f.portrait ? 0.66 : 0.62) },
    ],
  },
  {
    id: 'ending',
    best: 'both',
    items: (t) => [
      { source: backdrop(t, '#0f1f1a', '#24463a'), layout: () => FULL, fit: 'stretch' },
      { source: title(t('live.templates.text.thanks'), 96), layout: (f) => textBox(f, 96, 2, 0.42) },
      { source: line(t('live.templates.text.thanksSub'), 48, GOLD), layout: (f) => textBox(f, 48, 1, f.portrait ? 0.68 : 0.66) },
    ],
  },
];

export function sceneTemplate(id: string): SceneTemplate | null {
  return SCENE_TEMPLATES.find((s) => s.id === id) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Adding a template to a show.

export interface ApplyOptions {
  /** Destinations routed to the formats (portrait safe areas follow their platforms). */
  destinations?: readonly RoutedDestination[];
  /** The scene's name; default: the template's. */
  name?: string;
  makeId?: () => string;
}

/** Role of a window capture by its id (`chat-…`, `slides-…`; other ids: a screen). */
export function screenRole(id: string): 'screen' | 'chat' | 'slides' {
  return id.startsWith('chat-') ? 'chat' : id.startsWith('slides-') ? 'slides' : 'screen';
}

function newTextSource(id: string, name: string, text: string, style: Partial<TextSource>): TextSource {
  return {
    id,
    kind: 'text',
    name,
    text,
    font: 'display',
    colour: WHITE,
    background: null,
    align: 'centre',
    size: 64,
    bold: true,
    outline: null,
    outlineWidth: 4,
    shadow: SHADOW,
    wrap: true,
    ticker: false,
    tickerSpeed: 150,
    ...style,
  };
}

/** The source an item shows: a shared one already in `sources`, or a new one added to it. */
function resolveSource(spec: SourceSpec, sources: Source[], t: T, makeId: () => string): string {
  const add = (s: Source) => {
    sources.push(s);
    return s.id;
  };
  switch (spec.kind) {
    case 'camera': {
      const cameras = sources.filter((s): s is CameraSource => s.kind === 'camera');
      for (let n = cameras.length; n < spec.n; n++) add({ id: makeId(), kind: 'camera', name: n === 0 ? '' : `${t('live.kind.camera')} ${n + 1}`, deviceId: '', mirror: n === 0 });
      return sources.filter((s) => s.kind === 'camera')[spec.n - 1]!.id;
    }
    case 'screen': {
      const found = sources.find((s): s is ScreenSource => s.kind === 'screen' && screenRole(s.id) === spec.role);
      if (found) return found.id;
      const id = spec.role === 'screen' ? makeId() : `${spec.role}-${makeId()}`.slice(0, 64);
      const name = spec.role === 'screen' ? '' : t(`live.templates.source.${spec.role}`);
      return add({ id, kind: 'screen', name, cursor: spec.role === 'screen', surface: spec.role === 'screen' ? 'any' : 'window', fps: spec.role === 'chat' ? 15 : 30, maxHeight: 1080 });
    }
    case 'verse': {
      const found = sources.find((s): s is VerseSource => s.kind === 'verse' && s.layout === spec.layout);
      return found ? found.id : add({ id: makeId(), kind: 'verse', name: '', layout: spec.layout, style: spec.layout === 'fullScreen' ? 'paper' : 'ink' });
    }
    case 'text':
      return add(newTextSource(makeId(), spec.name ?? '', spec.text, spec.style));
    case 'colour':
      return add({ id: makeId(), kind: 'colour', name: spec.name, colour: spec.colour, colour2: spec.colour2, angle: spec.angle ?? 180, shape: spec.shape ?? 'linear', stops: [] });
  }
}

/**
 * `show` with a copy of `template` added as its last scene, laid out for every format of the show;
 * null when the show has no room (scenes, sources). The program stays; the new scene's id is
 * returned. A "be right back" scene becomes the panic scene when the show has none.
 */
export function addSceneTemplate(show: LiveShow, template: SceneTemplate, t: T, opts: ApplyOptions = {}): { show: LiveShow; sceneId: string } | null {
  const makeId = opts.makeId ?? newId;
  const sources = show.sources.slice();
  const frames = show.formats.map((f) => ({ id: f.id, frame: frameOf(f, opts.destinations) }));
  const items: SceneItem[] = template
    .items(t)
    .slice(0, MAX_ITEMS)
    .map((spec) => ({
      id: makeId(),
      sourceId: resolveSource(spec.source, sources, t, makeId),
      name: spec.name ?? '',
      visible: true,
      locked: false,
      opacity: 1,
      layouts: Object.fromEntries(frames.map(({ id, frame }) => [id, place(spec.layout(frame), spec.fit ?? 'fit')])),
    }));
  if (show.scenes.length >= MAX_SCENES || sources.length > MAX_SOURCES) return null;
  const scene: Scene = { id: makeId(), name: opts.name ?? t(`live.templates.scene.${template.id}`), items };
  let next: LiveShow = { ...show, sources, scenes: [...show.scenes, scene] };
  if (template.panic && !show.studio?.panicSceneId) {
    next = { ...next, studio: { ...studioOf(show), panicSceneId: scene.id } };
  }
  return { show: next, sceneId: scene.id };
}
