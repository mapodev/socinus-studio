/**
 * Actions of the audiobook player (plan 1.0.0 AB3): the Playback menu, its keys (set in the menu
 * model: F7–F9 on Windows and Linux, ⌃⌘ with P and the arrows on macOS) and the one box. They act on the book
 * loaded in the player, whichever window started it; play/pause with none resumes the book played
 * last. The system's media controls (keyboard media keys, headphones, lock screen) are wired in Rust.
 *
 * Registered by `installMenuActions`, not at load time: `actions.ts` reaches the panel registry
 * through `workspaceApi`, so a top-level call could run before its action map exists.
 */
import { registerAction } from '../../app/actions';
import { pickAudiobookFiles } from '../../app/audio/imports';
import { addBookmarkHere, openAudiobooks, player, playOrPause, useAudio } from '../../app/audio/store';
import { AUDIOBOOK_SLEEP_MINUTES } from '../../ipc/api';
import './texts';
import '../../app/audio/texts';

const KEYWORDS = 'audiobook hörbuch audiobook audiobooki player wiedergabe playback odtwarzanie';

export function installAudiobookActions(): void {
  registerAction('audiobook-play-pause', { labelKey: 'audio.action.playPause', keywords: `${KEYWORDS} play pause abspielen anhalten odtwórz wstrzymaj`, run: () => playOrPause() });
  registerAction('audiobook-skip-back', { labelKey: 'audio.action.skipBack', keywords: `${KEYWORDS} zurück back wstecz`, run: () => void player.skipBack() });
  registerAction('audiobook-skip-forward', { labelKey: 'audio.action.skipForward', keywords: `${KEYWORDS} vor forward naprzód`, run: () => void player.skipForward() });
  registerAction('audiobook-prev-chapter', { labelKey: 'audio.action.prevChapter', keywords: `${KEYWORDS} kapitel chapter rozdział`, run: () => void player.chapterStep(false) });
  registerAction('audiobook-next-chapter', { labelKey: 'audio.action.nextChapter', keywords: `${KEYWORDS} kapitel chapter rozdział`, run: () => void player.chapterStep(true) });
  registerAction('audiobook-faster', { labelKey: 'audio.action.faster', keywords: `${KEYWORDS} tempo speed prędkość`, run: () => void player.stepRate(1) });
  registerAction('audiobook-slower', { labelKey: 'audio.action.slower', keywords: `${KEYWORDS} tempo speed prędkość`, run: () => void player.stepRate(-1) });
  registerAction('audiobook-normal-speed', { labelKey: 'audio.action.normalSpeed', keywords: `${KEYWORDS} tempo speed prędkość`, run: () => void player.rate(1) });
  registerAction('audiobook-sleep-off', { labelKey: 'audio.action.sleepOff', keywords: `${KEYWORDS} sleep schlaf timer`, run: () => void player.sleep({ kind: 'off' }) });
  for (const n of AUDIOBOOK_SLEEP_MINUTES) {
    registerAction(`audiobook-sleep-${n}`, { labelKey: `audio.action.sleep${n}`, keywords: `${KEYWORDS} sleep schlaf timer`, run: () => void player.sleep({ kind: 'minutes', minutes: n }) });
  }
  registerAction('audiobook-sleep-chapter', { labelKey: 'audio.action.sleepChapter', keywords: `${KEYWORDS} sleep schlaf timer`, run: () => void player.sleep({ kind: 'chapter-end' }) });
  registerAction('audiobook-bookmark', { labelKey: 'audio.action.bookmark', keywords: `${KEYWORDS} lesezeichen bookmark zakładka`, run: () => addBookmarkHere() });
  registerAction('audiobook-show', {
    labelKey: 'audio.action.show',
    keywords: KEYWORDS,
    run: () => openAudiobooks({ bookId: useAudio.getState().player?.id ?? null }),
  });
  registerAction('audiobook-stop', { labelKey: 'audio.action.stop', keywords: `${KEYWORDS} stop beenden zakończ`, run: () => void player.stop() });
  registerAction('audiobooks-import', { labelKey: 'audio.action.import', keywords: `${KEYWORDS} import importieren importuj m4b mp3`, run: () => pickAudiobookFiles() });
}
