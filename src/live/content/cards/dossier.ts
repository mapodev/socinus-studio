/**
 * The `dossier` card (owner decision O9, docs/livestream/PLAN.md §13.8, package S4): a dispute
 * dossier with its free index fields (title, question, passage) and a short excerpt of its answer.
 *
 * The excerpt is protected text: it comes through the guard when the entry is taken
 * (`TakeContext.dossier` → `live_dossier`: the dossier read throttle, the export rule's units and
 * the dossier export pot, once per window session), never ahead, and the pages are kept only while
 * on air. A refusal shows the guard's reason and puts nothing on air. Without the dossier package
 * the card shows the index fields only. The attribution ("Socinus Studio · dispute dossier") is
 * the kicker of every page and is never cut (PLAN §13.4 no. 4).
 */
import { addTexts } from '../../../app/i18n';
import { formatReference } from '../../../core/bibleref';
import { refLang } from '../from/ids';
import { provideCard } from '../cards';
import { textPages, type TextPage } from './text';
import { drawCard, type CardText } from './draw';

addTexts({
  de: { 'live.content.dossierBy': 'Socinus Studio · Streitstelle' },
  en: { 'live.content.dossierBy': 'Socinus Studio · Dispute dossier' },
  pl: { 'live.content.dossierBy': 'Socinus Studio · Miejsce sporne' },
});

/** Characters of one excerpt page (a side panel holds more than a lower third). */
export const DOSSIER_PAGE_CHARS = 320;


provideCard('dossier', {
  placement: () => 'side',
  protected: true,
  pages: async (e, ctx) => {
    const d = await ctx.dossier(e.dossierId);
    const kicker = `${ctx.t('live.content.dossierBy')}: ${d.title || e.title}`;
    const reference = d.canonFrom > 0 ? formatReference(d.canonFrom, d.canonTo, refLang(ctx.uiLang), 'short') : e.reference;
    const first: TextPage = { kicker, main: d.question || e.question || e.title, foot: reference, attribution: true };
    if (!d.excerpt) return [first];
    const rest = textPages(kicker, d.truncated ? `${d.excerpt} …` : d.excerpt, reference, true, DOSSIER_PAGE_CHARS);
    return [first, ...rest];
  },
  draw: (ctx, page, env) => {
    const p = page as TextPage;
    const card: CardText = { kicker: p.kicker, main: p.main, foot: p.foot, attribution: true };
    return drawCard(ctx, card, env);
  },
  // Labels only: the excerpt never goes into the session log.
  mark: (e) => e.title,
});
