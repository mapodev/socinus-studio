/**
 * The `point` card (package S3): a sermon point or any heading. Number (or a cue kind such as
 * "Prayer") as the kicker, the title as the main line, the sub-line as the foot. Free content:
 * pages are built ahead.
 */
import { provideCard, type CardPage } from '../cards';
import { drawCard, type CardText } from './draw';

/** The page of a point entry (plain data). */
export interface PointPage extends CardPage {
  kicker: string;
  main: string;
  foot: string;
}

provideCard('point', {
  placement: () => 'lowerThird',
  pages: (e) => [{ kicker: e.number, main: e.title || e.sub, foot: e.title ? e.sub : '' } satisfies PointPage],
  draw: (ctx, page, env) => {
    const p = page as PointPage;
    const card: CardText = { kicker: p.kicker, main: p.main, foot: p.foot, title: true };
    return drawCard(ctx, card, env);
  },
  mark: (e) => [e.number, e.title].filter(Boolean).join(' ') || e.sub,
});
