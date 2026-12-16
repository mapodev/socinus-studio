/**
 * The user's own cross references at a passage (feature A1), both directions, marked "Mine": in the
 * cross-references panel next to the built-in ones (with "Link to…", edit and delete) and, short, in
 * the passage hover card (`OwnLinksCard`). The chains the passage belongs to come below, with their
 * place and a step to the previous and next passage.
 */
import { ChevronLeft, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { crosslinksApi, inTauri, type CanonPair, type ChainHit, type CrossLink, type LinksAt } from '../../ipc/api';
import { refLabel } from '../../panels/work/refs';
import { useT } from '../i18n';
import { useLinks, useSettings, type LinkGroup } from '../store';
import { useUi } from '../ui';
import { errorText, useUserData } from '../userData';
import { activeHit, isPair, otherEnd, passageOfPair } from './model';
import { openLinkDialog, useChainWalk } from './store';
import './texts';
import './crosslinks.css';

const NONE: LinksAt = { links: [], truncated: false };
const NO_HITS: ChainHit[] = [];

/** Hover-card attributes of a passage (as `refAttrs` of `RefHoverCard.tsx`, which shows this module's card). */
function passageAttrs(r: CanonPair, group: LinkGroup | null): Record<string, string> {
  return { 'data-passage-from': String(r[0]), 'data-passage-to': String(r[1]), ...(group ? { 'data-passage-group': group } : {}) };
}

/** Own links and chain places of `[from, to]`, reloaded when they change. */
export function useOwnAt(from: number, to: number, enabled = true): { links: LinksAt; hits: ChainHit[]; loaded: boolean } {
  // only a passage of one book is asked for (a range across books would be refused)
  const on = enabled && inTauri() && isPair([from, to]);
  const links = useUserData(() => (on ? crosslinksApi.at(from, to) : Promise.resolve(NONE)), ['crosslinks'], [from, to, on]);
  const hits = useUserData(() => (on ? crosslinksApi.chainsAt(from, to) : Promise.resolve(NO_HITS)), ['crosslinks'], [from, to, on]);
  return { links: links.data ?? NONE, hits: hits.data ?? NO_HITS, loaded: links.data != null };
}

/** Moves link group `group` (or A) to the passage and remembers the chain being walked. */
export function goTo(group: LinkGroup | null, range: CanonPair, chainId?: number): void {
  if (chainId != null) useChainWalk.getState().setChain(chainId);
  useLinks.getState().setPassage(group ?? 'A', passageOfPair(range));
}

/** Steps along a chain from the member of `hit` (loads the chain's members). */
export async function stepChain(hit: ChainHit, dir: -1 | 1, group: LinkGroup | null): Promise<boolean> {
  const chain = await crosslinksApi.chain(hit.chainId);
  const i = chain.members.findIndex((m) => m.id === hit.memberId);
  const next = i >= 0 ? chain.members[i + dir] : undefined;
  if (!next) return false;
  goTo(group, next.range, hit.chainId);
  return true;
}

function LinkRow({ link, lo, hi, group, editable }: { link: CrossLink; lo: number; hi: number; group: LinkGroup | null; editable: boolean }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const showNotice = useUi((s) => s.showNotice);
  const end = otherEnd(link, lo, hi);
  const remove = () =>
    crosslinksApi.delete(link.id).then(
      () => showNotice({ text: t('xlink.deleted') }),
      (e: unknown) => showNotice({ text: errorText(e, t), error: true }),
    );
  return (
    <div className="xl-item" data-xlink={link.id}>
      <button type="button" className="xl-go" onClick={() => goTo(group, end.range)} {...passageAttrs(end.range, group)}>
        <span className="xl-ref">{refLabel(end.range[0], end.range[1], lang)}</span>
        {link.kind && <span className="xl-kindtag">{t(`xlink.kind.${link.kind}`)}</span>}
        {end.incoming && <span className="xl-in">{t('xlink.incoming')}</span>}
        {(link.label || link.note) && <div className="xl-text">{[link.label, link.note].filter(Boolean).join(' — ')}</div>}
      </button>
      {editable && (
        <span className="xl-tools">
          <button type="button" className="icon-btn xl-edit" aria-label={t('xlink.edit')} title={t('xlink.edit')} onClick={() => openLinkDialog({ from: link.from, editing: link })}>
            <Pencil size={13} />
          </button>
          <button type="button" className="icon-btn xl-delete" aria-label={t('xlink.delete')} title={t('xlink.delete')} onClick={() => void remove()}>
            <Trash2 size={13} />
          </button>
        </span>
      )}
    </div>
  );
}

function ChainRow({ hit, group }: { hit: ChainHit; group: LinkGroup | null }) {
  const t = useT();
  const showNotice = useUi((s) => s.showNotice);
  const step = (dir: -1 | 1) => stepChain(hit, dir, group).catch((e: unknown) => showNotice({ text: errorText(e, t), error: true }));
  return (
    <div className="xl-chainrow" data-chain={hit.chainId}>
      <span className="xl-chaintitle" title={hit.title}>
        {hit.title}
      </span>
      <span className="ch-count">{t('chain.position', { n: hit.index + 1, m: hit.total })}</span>
      <button type="button" className="icon-btn xl-chain-prev" aria-label={t('chain.prev')} title={t('chain.prev')} disabled={hit.index === 0} onClick={() => void step(-1)}>
        <ChevronLeft size={14} />
      </button>
      <button type="button" className="icon-btn xl-chain-next" aria-label={t('chain.next')} title={t('chain.next')} disabled={hit.index + 1 >= hit.total} onClick={() => void step(1)}>
        <ChevronRight size={14} />
      </button>
    </div>
  );
}

/** "Mine" section of the cross-references panel for the passage `[from, to]`. */
export function OwnLinks({ from, to, group }: { from: number; to: number; group: LinkGroup | null }) {
  const t = useT();
  const { links, hits, loaded } = useOwnAt(from, to);
  return (
    <section className="xl-mine" aria-label={t('xlink.mineTitle')}>
      <div className="xl-mine-head">
        <span className="xr-anchor">
          <span className="xl-badge">{t('xlink.mine')}</span> {t('xlink.mineTitle')}
        </span>
        <button type="button" className="xl-add" onClick={() => openLinkDialog({ from: [from, to] })}>
          <Plus size={13} aria-hidden /> {t('xlink.linkTo')}
        </button>
      </div>
      {loaded && links.links.length === 0 && <p className="xl-empty">{t('xlink.none')}</p>}
      {links.links.map((l) => (
        <LinkRow key={l.id} link={l} lo={from} hi={to} group={group} editable />
      ))}
      {links.truncated && <p className="xl-empty">{t('xlink.more')}</p>}
      {hits.length > 0 && (
        <div className="xl-chains">
          <div className="xr-anchor">{t('xlink.cardChains')}</div>
          {hits.map((h) => (
            <ChainRow key={`${h.chainId}-${h.memberId}`} hit={h} group={group} />
          ))}
        </div>
      )}
    </section>
  );
}

/** Most own links listed in a hover card. */
const CARD_MAX = 5;

/** Own links and chains of a hovered passage, short (instant details card host, feature 08). */
export function OwnLinksCard({ from, to, group }: { from: number; to: number; group: LinkGroup | null }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const { links, hits } = useOwnAt(from, to);
  const hit = activeHit(hits, useChainWalk((s) => s.chainId));
  if (links.links.length === 0 && !hit) return null;
  return (
    <div className="xl-card">
      {links.links.length > 0 && <div className="xl-card-head">{t('xlink.card')}</div>}
      {links.links.slice(0, CARD_MAX).map((l) => {
        const end = otherEnd(l, from, to);
        return (
          <div key={l.id} className="xl-card-row">
            <span className="xl-ref">{refLabel(end.range[0], end.range[1], lang)}</span>
            {l.kind && <span className="xl-kindtag">{t(`xlink.kind.${l.kind}`)}</span>}
            {l.label && <span>{l.label}</span>}
          </div>
        );
      })}
      {links.links.length > CARD_MAX && <div className="rh-muted">{t('xlink.more')}</div>}
      {hit && <ChainRow hit={hit} group={group} />}
    </div>
  );
}
