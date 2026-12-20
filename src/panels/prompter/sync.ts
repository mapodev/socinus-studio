/**
 * Events between a workspace window and the teleprompter window (label `prompter`, FEATURES A5).
 * Like the presentation window it calls no app commands: it receives frames (the text blocks, the
 * current cue, settings and the run clock, already resolved by the workspace window) and reports
 * keys and the cue under its reading line back to the window that opened it.
 */
import type { UiLang } from '../../app/i18n';
import type { LiveLine } from '../../live/content/from/ids';
import type { PrompterBlock, PrompterSettings, RunClock } from './model';

export const PROMPTER_WINDOW = 'prompter';
export const EV_P_FRAME = 'prompter:frame';
export const EV_P_READY = 'prompter:ready';
export const EV_P_KEY = 'prompter:key';
export const EV_P_CUE = 'prompter:cue';
export const EV_P_CLOSED = 'prompter:closed';

/** Everything the prompter window shows. */
export interface PrompterFrame {
  lang: UiLang;
  title: string;
  blocks: PrompterBlock[];
  current: number;
  jump: number;
  playing: boolean;
  settings: PrompterSettings;
  clock: RunClock;
  /** The Live Studio's on air and next (package S8), null while it is closed. */
  live: LiveLine | null;
}
