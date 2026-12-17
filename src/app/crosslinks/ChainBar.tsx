/**
 * Chain bar of the Bible reader (feature A1): when the selected verse belongs to a chain, a thin bar
 * shows "Chain: n of m" with the chain's title and steps to the previous and next passage (the
 * reader goes there). A verse in several chains offers a choice; the chain being walked stays chosen.
 */
import { ChevronLeft, ChevronRight, Link } from 'lucide-react';
import { crosslinksApi, type ChainHit } from '../../ipc/api';
import { useT } from '../i18n';
import type { Passage } from '../store';
import { useUi } from '../ui';
import { errorText } from '../userData';
import { activeHit, chainStep, pairOfPassage, passageOfPair } from './model';
import { useOwnAt } from './OwnLinks';
import { useChainWalk } from './store';
import './texts';
import './crosslinks.css';

export function ChainBar({ passage, go }: { passage: Passage; go: (p: Passage) => void }) {
  const t = useT();
  const walking = useChainWalk((s) => s.chainId);
  const setChain = useChainWalk((s) => s.setChain);
  const showNotice = useUi((s) => s.showNotice);
  const [lo, hi] = pairOfPassage(passage);
  const { hits } = useOwnAt(lo, hi, passage.verse != null);
  // one entry per chain (a chain can hold overlapping passages)
  const chains = hits.filter((h, i) => hits.findIndex((x) => x.chainId === h.chainId) === i);
  const hit = activeHit(chains, walking);
  if (!hit) return null;

  const step = async (h: ChainHit, dir: -1 | 1) => {
    try {
      const chain = await crosslinksApi.chain(h.chainId);
      const next = chainStep(chain.members, h.memberId, dir);
      if (!next) return;
      setChain(h.chainId);
      go(passageOfPair(next.range));
    } catch (e) {
      showNotice({ text: errorText(e, t), error: true });
    }
  };

  return (
    <div className="rd-chainbar" data-chain={hit.chainId} role="navigation" aria-label={t('chain.title')}>
      <Link size={13} aria-hidden />
      {chains.length > 1 ? (
        <select aria-label={t('chain.choose')} value={hit.chainId} onChange={(e) => setChain(Number(e.target.value))}>
          {chains.map((h) => (
            <option key={h.chainId} value={h.chainId}>
              {h.title}
            </option>
          ))}
        </select>
      ) : (
        <span className="rd-chain-title" title={hit.title}>
          {hit.title}
        </span>
      )}
      <span className="rd-chain-pos">{t('chain.position', { n: hit.index + 1, m: hit.total })}</span>
      <button type="button" className="icon-btn rd-chain-prev" aria-label={t('chain.prev')} title={t('chain.prev')} disabled={hit.index === 0} onClick={() => void step(hit, -1)}>
        <ChevronLeft size={14} />
      </button>
      <button type="button" className="icon-btn rd-chain-next" aria-label={t('chain.next')} title={t('chain.next')} disabled={hit.index + 1 >= hit.total} onClick={() => void step(hit, 1)}>
        <ChevronRight size={14} />
      </button>
    </div>
  );
}
