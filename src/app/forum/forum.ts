/**
 * The Socinus forum: the shared phpBB forum at **forum.socinianism.com** has a "Socinus Studio"
 * subforum per language (English `f=18`, German `f=20`, Polish `f=22`). The UI language picks the
 * subforum, as in the sister phone app (Socinus Bible, `apps/mobile/src/publisher/forum.ts`).
 *
 * The app loads nothing from the forum and sends nothing there: a click opens the page in the
 * system browser through the fixed link list of the Rust side (`menu::link_url`, names
 * `forum-de|en|pl`), never through a URL passed from the frontend.
 */
import { openAppLink, type AppLink } from '../../ipc/api';
import type { UiLang } from '../i18n';
import { markForumHintDone } from './hintState';

/** Host name of the forum, shown as is in every language (About, start page). */
export const FORUM_HOST = 'forum.socinianism.com';

/** Number of the "Socinus Studio" subforum per UI language. */
const FORUM_STUDIO_BOARD: { readonly [L in UiLang]: number } = {
  de: 20,
  en: 18,
  pl: 22,
};

const forumLang = (lang: string): UiLang => (lang === 'de' || lang === 'pl' ? lang : 'en');

/** Address of the Studio subforum in the UI language; an unknown language gets the English one. */
export function forumUrl(uiLang: string): string {
  return `https://${FORUM_HOST}/viewforum.php?f=${FORUM_STUDIO_BOARD[forumLang(uiLang)]}`;
}

/** Name of the fixed link for the UI language (resolved to `forumUrl` by Rust). */
export function forumLink(uiLang: string): AppLink {
  return `forum-${forumLang(uiLang)}`;
}

/**
 * Opens the Studio subforum of the UI language in the system browser. Whoever opened the forum
 * knows it: the one-time hint is done.
 */
export function openForum(uiLang: string): Promise<void> {
  markForumHintDone();
  return openAppLink(forumLink(uiLang));
}
