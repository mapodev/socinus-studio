/**
 * Live Studio side of the screenshot mode (development builds only): `scripts/shots.mjs` loads this
 * module into the window through the QA hook (`src-tauri/src/qahook.rs`), and it runs the `live`
 * steps of the script (`link.ts`). `call` steps reach the functions of `stage` below, which put a demo
 * show, its sound and destinations into the window's store: no camera, no microphone, no stream key.
 */
import { liveApi, type LiveDestination } from '../../ipc/api';
import { DEFAULT_MASTER, newFilter, newToneChannel, type AudioFilter, type FilterKind } from '../../live/audio/model';
import { platformOf } from '../../live/platforms';
import { initialEditor } from '../../live/scene/edit';
import { newId, studioOf, type ImageSource, type LiveShow } from '../../live/scene/model';
import type { LiveStore } from '../../live/store';
import { sceneTemplate } from '../../live/templates/scenes';
import { buildShowTemplate, showTemplate } from '../../live/templates/shows';
import { translate } from '../i18n';
import { useSettings } from '../store';
import { runDomStep, settle, sleep, waitFor } from './dom';
import { serveLive } from './link';
import { stepKind } from './script';

const t = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);

interface Fiber {
  return: Fiber | null;
  memoizedProps: { value?: unknown } | null;
}

/** The studio's store: the context value above the window's root element. */
function storeOf(root: Element): LiveStore {
  const key = Object.keys(root).find((k) => k.startsWith('__reactFiber$'));
  for (let f = key ? (root as unknown as Record<string, Fiber | null>)[key]! : null; f; f = f.return) {
    const value = f.memoizedProps?.value as Partial<LiveStore> | undefined;
    if (typeof value?.getState === 'function' && 'showFile' in value.getState()) return value as LiveStore;
  }
  throw new Error('no store');
}

/** The store once the last show is loaded (a show set earlier would be replaced by it). */
async function readyStore(): Promise<LiveStore> {
  const store = storeOf(await waitFor('.live-studio'));
  await waitFor('.live-editor');
  for (let i = 0; i < 100 && !store.getState().showFile; i++) await sleep(100);
  return store;
}

interface DemoShow {
  /** A ready set-up ("New from template"). */
  template: string;
  /** The scene on air: a scene template of that set-up. */
  scene: string;
  /** Picture of the media library in place of every camera, and its name in the layer list. */
  picture: string;
  pictureName: string;
  /** Texts of the scene templates (`live.templates.text.<key>`) and what they say in the picture. */
  texts?: Record<string, string>;
}

interface DemoChannel {
  name: string;
  /** Pitch and level of the test tone behind the channel, and its fader. */
  hz: number;
  levelDb: number;
  volumeDb: number;
  filters?: FilterKind[];
}

const stage = {
  /** A new show from a ready set-up, with `scene` on air. */
  show(store: LiveStore, demo: DemoShow) {
    const template = showTemplate(demo.template);
    const scene = sceneTemplate(demo.scene);
    if (!template || !scene) throw new Error(`no template ${demo.template}/${demo.scene}`);
    const built = buildShowTemplate(template, t);
    const said = new Map(Object.entries(demo.texts ?? {}).map(([k, text]) => [t(`live.templates.text.${k}`), text]));
    const sources = built.sources.map((s) => {
      if (s.kind === 'camera') return { id: s.id, kind: 'image', name: demo.pictureName, mediaId: demo.picture } satisfies ImageSource;
      return s.kind === 'text' && said.has(s.text) ? { ...s, text: said.get(s.text)! } : s;
    });
    const onAir = built.scenes.find((s) => s.name === t(`live.templates.scene.${scene.id}`))!.id;
    const show: LiveShow = { ...built, sources, programSceneId: onAir, studio: { ...studioOf(built), previewSceneId: onAir }, audio: { channels: [], master: DEFAULT_MASTER } };
    store.setState({ show, editor: initialEditor() });
  },

  /** Mixer channels, each a test tone. */
  sound(store: LiveStore, channels: DemoChannel[]) {
    const made = channels.map((c) => ({ ...newToneChannel(newId(), c.hz, c.levelDb), name: c.name, volumeDb: c.volumeDb, filters: (c.filters ?? []).map((k) => newFilter(k, newId()) as AudioFilter) }));
    store.setState((s) => ({ show: { ...s.show, audio: { channels: made, master: DEFAULT_MASTER } } }));
  },

  /**
   * Destinations as the window lists them (`server` '' = the platform's own). `withKey`: ids shown
   * with a stored key; nothing is written to a keychain or to the settings.
   */
  destinations(store: LiveStore, list: LiveDestination[], withKey: string[]) {
    const destinations = list.map((d) => ({ ...d, server: d.server || platformOf(d.preset).server }));
    store.setState((s) => ({ settings: { ...s.settings, config: { ...s.settings.config, destinations }, keys: withKey } }));
  },

  /** Selects the item of the scene on air that shows a source of this kind. */
  select(store: LiveStore, kind: string) {
    store.setState((s) => {
      const items = s.show.scenes.find((x) => x.id === s.show.programSceneId)!.items;
      const item = items.find((i) => s.show.sources.find((x) => x.id === i.sourceId)?.kind === kind);
      if (!item) throw new Error(`no ${kind} layer`);
      return { editor: { ...s.editor, selected: item.id } };
    });
  },

  /** Closes the window, once the main window has its answer. */
  close() {
    window.setTimeout(() => void liveApi.close(), 2500);
  },
};

serveLive(async (steps, log) => {
  const store = await readyStore();
  for (const step of steps) {
    if ('call' in step) {
      const run = stage[step.call.replace(/^stage\./, '') as keyof typeof stage] as ((store: LiveStore, ...args: never[]) => void) | undefined;
      if (!run) throw new Error(`no function ${step.call}`);
      run(store, ...((step.args ?? []) as never[]));
    } else if (!(await runDomStep(step, (m) => void log.push(m)))) throw new Error(`step ${stepKind(step)} does not work in the Live Studio`);
    // Meters and frame counters never rest: wait a little, not until the page is quiet.
    if (!('sleep' in step) && !('wait' in step)) await settle(1200, 400);
  }
});
