/**
 * Show templates of the Live Studio (1.0.0 package N): platform setups in one click — canvas
 * formats with the platforms' recommended encoder settings (`platforms.ts`), the destinations to
 * stream to (without stream keys: those are entered in "Destinations") and a set of scene templates
 * laid out for every format. A new show from a template is an editable copy like any other show.
 */
import { addTexts } from '../../app/i18n';
import type { LiveConfig, LiveDestination, LivePreset } from '../../ipc/api';
import { MAX_DESTINATIONS, newDestination } from '../destinations';
import { applySetting, platformOf } from '../platforms';
import { canvasFormat, newId, SHOW_SCHEMA, studioOf, type CanvasFormat, type LiveShow, type Transition } from '../scene/model';
import { addSceneTemplate, sceneTemplate, type SceneTemplateId } from './scenes';

addTexts({
  de: {
    'live.templates.show.youtube': 'YouTube in 1080p',
    'live.templates.show.youtube.desc': 'Querformat 16:9 in 1080p30 für YouTube.',
    'live.templates.show.youtube-tiktok': 'YouTube und TikTok zugleich',
    'live.templates.show.youtube-tiktok.desc': '16:9 für YouTube und 9:16 für TikTok in einer Sendung.',
    'live.templates.show.twitch': 'Twitch in 1080p60',
    'live.templates.show.twitch.desc': '16:9 mit 60 Bildern/s und 6 Mbit/s, wie Twitch es empfiehlt.',
    'live.templates.show.portrait': 'TikTok, Shorts und Reels (9:16)',
    'live.templates.show.portrait.desc': 'Hochkant für TikTok, YouTube Shorts und Instagram.',
    'live.templates.show.service': 'Gottesdienst',
    'live.templates.show.service.desc': 'YouTube 16:9: Countdown bis 10:00, Predigt, Bibelarbeit, Folien.',
    'live.templates.show.study': 'Bibelstunde (16:9 und 9:16)',
    'live.templates.show.study.desc': 'YouTube und YouTube Shorts zugleich: Vers, Folien, Gespräch.',
  },
  en: {
    'live.templates.show.youtube': 'YouTube 1080p',
    'live.templates.show.youtube.desc': 'Landscape 16:9 at 1080p30 for YouTube.',
    'live.templates.show.youtube-tiktok': 'YouTube and TikTok at once',
    'live.templates.show.youtube-tiktok.desc': '16:9 for YouTube and 9:16 for TikTok in one broadcast.',
    'live.templates.show.twitch': 'Twitch 1080p60',
    'live.templates.show.twitch.desc': '16:9 at 60 frames/s and 6 Mbit/s, as Twitch recommends.',
    'live.templates.show.portrait': 'TikTok, Shorts and Reels (9:16)',
    'live.templates.show.portrait.desc': 'Portrait for TikTok, YouTube Shorts and Instagram.',
    'live.templates.show.service': 'Church service',
    'live.templates.show.service.desc': 'YouTube 16:9: countdown to 10:00, sermon, Bible study, slides.',
    'live.templates.show.study': 'Bible study (16:9 and 9:16)',
    'live.templates.show.study.desc': 'YouTube and YouTube Shorts at once: verse, slides, interview.',
  },
  pl: {
    'live.templates.show.youtube': 'YouTube w 1080p',
    'live.templates.show.youtube.desc': 'Poziomo 16:9 w 1080p30 dla YouTube.',
    'live.templates.show.youtube-tiktok': 'YouTube i TikTok jednocześnie',
    'live.templates.show.youtube-tiktok.desc': '16:9 dla YouTube i 9:16 dla TikToka w jednej transmisji.',
    'live.templates.show.twitch': 'Twitch w 1080p60',
    'live.templates.show.twitch.desc': '16:9 z 60 klatkami/s i 6 Mbit/s, jak zaleca Twitch.',
    'live.templates.show.portrait': 'TikTok, Shorts i Reels (9:16)',
    'live.templates.show.portrait.desc': 'Pionowo dla TikToka, YouTube Shorts i Instagrama.',
    'live.templates.show.service': 'Nabożeństwo',
    'live.templates.show.service.desc': 'YouTube 16:9: odliczanie do 10:00, kazanie, studium biblijne, slajdy.',
    'live.templates.show.study': 'Studium biblijne (16:9 i 9:16)',
    'live.templates.show.study.desc': 'YouTube i YouTube Shorts jednocześnie: werset, slajdy, rozmowa.',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;

export type ShowTemplateId = 'youtube' | 'youtube-tiktok' | 'twitch' | 'portrait' | 'service' | 'study';
export type FormatId = 'landscape' | 'portrait';

export interface ShowTemplate {
  id: ShowTemplateId;
  /** The formats on air. */
  formats: readonly FormatId[];
  /** Destinations it streams to and the format each takes. */
  destinations: readonly { preset: LivePreset; output: FormatId }[];
  scenes: readonly SceneTemplateId[];
  /** The scene on air when the show opens. */
  program: SceneTemplateId;
  transition: Transition;
  /** A countdown to a time of day instead of five minutes. */
  countdownAt?: string;
}

const FADE: Transition = { kind: 'fade', ms: 400, direction: 'left' };

export const SHOW_TEMPLATES: readonly ShowTemplate[] = [
  {
    id: 'youtube',
    formats: ['landscape'],
    destinations: [{ preset: 'youtube', output: 'landscape' }],
    scenes: ['starting-soon', 'just-talking', 'bible-study', 'screen-camera', 'brb', 'ending'],
    program: 'starting-soon',
    transition: FADE,
  },
  {
    id: 'youtube-tiktok',
    formats: ['landscape', 'portrait'],
    destinations: [
      { preset: 'youtube', output: 'landscape' },
      { preset: 'tiktok', output: 'portrait' },
    ],
    scenes: ['starting-soon', 'just-talking', 'sermon', 'bible-study', 'brb', 'ending'],
    program: 'starting-soon',
    transition: FADE,
  },
  {
    id: 'twitch',
    formats: ['landscape'],
    destinations: [{ preset: 'twitch', output: 'landscape' }],
    scenes: ['starting-soon', 'just-chatting', 'screen-camera', 'interview', 'brb', 'ending'],
    program: 'starting-soon',
    transition: { kind: 'cut', ms: 300, direction: 'left' },
  },
  {
    id: 'portrait',
    formats: ['portrait'],
    destinations: [
      { preset: 'tiktok', output: 'portrait' },
      { preset: 'youtubeShorts', output: 'portrait' },
      { preset: 'instagram', output: 'portrait' },
    ],
    scenes: ['starting-soon', 'portrait-talk', 'just-talking', 'interview', 'brb', 'ending'],
    program: 'starting-soon',
    transition: FADE,
  },
  {
    id: 'service',
    formats: ['landscape'],
    destinations: [{ preset: 'youtube', output: 'landscape' }],
    scenes: ['starting-soon', 'sermon', 'bible-study', 'slides-camera', 'brb', 'ending'],
    program: 'starting-soon',
    transition: { kind: 'fade', ms: 600, direction: 'left' },
    countdownAt: '10:00',
  },
  {
    id: 'study',
    formats: ['landscape', 'portrait'],
    destinations: [
      { preset: 'youtube', output: 'landscape' },
      { preset: 'youtubeShorts', output: 'portrait' },
    ],
    scenes: ['starting-soon', 'bible-study', 'slides-camera', 'interview', 'brb', 'ending'],
    program: 'starting-soon',
    transition: FADE,
  },
];

export function showTemplate(id: string): ShowTemplate | null {
  return SHOW_TEMPLATES.find((s) => s.id === id) ?? null;
}

/** "16:9", "9:16", "16:9 + 9:16". */
export function formatsLabel(tpl: Pick<ShowTemplate, 'formats'>): string {
  return tpl.formats.map((f) => (f === 'landscape' ? '16:9' : '9:16')).join(' + ');
}

/**
 * The canvas formats of a template: 1920×1080 and 1080×1920 (both kept, the unused one off), each
 * with the first recommended setting of its first platform, fitted to every platform routed to it.
 */
export function templateFormats(tpl: ShowTemplate): CanvasFormat[] {
  return (['landscape', 'portrait'] as const).map((id) => {
    const base = id === 'landscape' ? { w: 1920, h: 1080 } : { w: 1080, h: 1920 };
    const f = canvasFormat(id, base, { fps: 30, kbps: 6000 }, tpl.formats.includes(id));
    const platforms = tpl.destinations.filter((d) => d.output === id).map((d) => platformOf(d.preset));
    const setting = platforms[0]?.settings[0];
    return setting ? applySetting(f, setting, platforms) : f;
  });
}

/** A new show from a template: its formats, its scenes (editable copies), the opening scene on air. */
export function buildShowTemplate(tpl: ShowTemplate, t: T, makeId: () => string = newId): LiveShow {
  const destinations = tpl.destinations.map((d) => ({ preset: d.preset, output: d.output }));
  let show: LiveShow = { schema: SHOW_SCHEMA, formats: templateFormats(tpl), sources: [], scenes: [], programSceneId: '' };
  const ids = new Map<SceneTemplateId, string>();
  for (const id of tpl.scenes) {
    const scene = sceneTemplate(id);
    const added = scene ? addSceneTemplate(show, scene, t, { destinations, makeId }) : null;
    if (!added) continue;
    show = added.show;
    ids.set(id, added.sceneId);
  }
  if (tpl.countdownAt) {
    const at = tpl.countdownAt;
    show = { ...show, sources: show.sources.map((s) => (s.kind === 'text' && s.countdown ? { ...s, countdown: { ...s.countdown, mode: 'until', at } } : s)) };
  }
  const program = ids.get(tpl.program) ?? show.scenes[0]!.id;
  const main = show.scenes.find((s) => s.id !== program)?.id ?? program;
  show = { ...show, programSceneId: program };
  return { ...show, studio: { ...studioOf(show), previewSceneId: main, transition: tpl.transition } };
}

/** What creating the show changes in the destinations. */
export interface DestinationPlan {
  config: LiveConfig;
  /** Presets added (they still need their stream key). */
  added: LivePreset[];
  /** Destinations routed to another format. */
  rerouted: string[];
}

/**
 * The destinations after creating a show from `tpl`: one destination per platform of the
 * template (an existing one of that platform is used and routed to the template's format, a
 * missing one is added, switched on, without a key). Other destinations stay as they are.
 */
export function planDestinations(tpl: ShowTemplate, config: LiveConfig, formats: readonly CanvasFormat[]): DestinationPlan {
  let destinations: LiveDestination[] = config.destinations.slice();
  const added: LivePreset[] = [];
  const rerouted: string[] = [];
  const used = new Set<string>();
  for (const want of tpl.destinations) {
    const have = destinations.find((d) => d.preset === want.preset && !used.has(d.id));
    if (have) {
      used.add(have.id);
      if (have.output !== want.output) {
        destinations = destinations.map((d) => (d.id === have.id ? { ...d, output: want.output } : d));
        rerouted.push(have.id);
      }
      continue;
    }
    if (destinations.length >= MAX_DESTINATIONS) continue;
    const d = { ...newDestination(want.preset, '', { ...config, destinations }, formats), output: want.output };
    destinations = [...destinations, d];
    used.add(d.id);
    added.push(want.preset);
  }
  return { config: { ...config, destinations }, added, rerouted };
}
