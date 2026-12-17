/**
 * Context-menu items of the own cross references and chains (feature A1): "Link to…" on verses
 * (reader) and on search hits opens the link dialog for that passage; "Add to chain" lists the
 * chains (one entry each) plus "New chain…". Loaded with the start bundle (registry imports).
 */
import { contribute } from '../contextmenu/registry';
import type { DynamicChild, Tr } from '../contextmenu/types';
import '../contextmenu/hooks';
import { translate } from '../i18n';
import { useSettings } from '../store';
import { useUi } from '../ui';
import { errorTextNow } from '../userData';
import { crosslinksApi, type CanonPair } from '../../ipc/api';
import { pairOfIds } from './model';
import { openLinkDialog } from './store';
import './texts';

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);
const notice = (text: string, error?: boolean) => useUi.getState().showNotice({ text, error });

async function addTo(chainId: number, range: CanonPair): Promise<void> {
  try {
    const c = await crosslinksApi.addMember(chainId, { range });
    notice(tr('chain.added', { title: c.title }));
  } catch (e) {
    notice(errorTextNow(e), true);
  }
}

function newChainWith(range: CanonPair): void {
  useUi.getState().openPrompt({
    title: tr('chain.newTitle'),
    onSubmit: (value) => {
      const title = value.trim().slice(0, 200);
      if (!title) return;
      crosslinksApi.createChain({ title, members: [{ range }] }).then(
        (c) => notice(tr('chain.added', { title: c.title })),
        (e: unknown) => notice(errorTextNow(e), true),
      );
    },
  });
}

/** Children of "Add to chain": one entry per chain, then "New chain…". */
export async function chainChildren(range: CanonPair, trl: Tr): Promise<DynamicChild[]> {
  const chains = await crosslinksApi.chains().catch(() => []);
  return [
    ...chains.map((c) => ({ label: c.title, run: () => addTo(c.id, range) })),
    ...(chains.length > 0 ? (['separator'] as const) : []),
    { label: trl('chain.addToNew'), run: () => newChainWith(range) },
  ];
}

contribute<'verse' | 'verses'>({
  id: 'verse.crosslink',
  kinds: ['verse', 'verses'],
  group: 'mark',
  order: 60,
  label: 'xlink.linkTo',
  visible: (t) => pairOfIds(t.canonIds) != null,
  run: (t) => openLinkDialog({ from: pairOfIds(t.canonIds)! }),
});

contribute<'verse' | 'verses'>({
  id: 'verse.chain',
  kinds: ['verse', 'verses'],
  group: 'mark',
  order: 61,
  label: 'chain.addTo',
  visible: (t) => pairOfIds(t.canonIds) != null,
  children: (t, trl) => chainChildren(pairOfIds(t.canonIds)!, trl),
});

contribute<'searchHit'>({
  id: 'searchHit.crosslink',
  kinds: ['searchHit'],
  group: 'mark',
  order: 60,
  label: 'xlink.linkTo',
  visible: (t) => pairOfIds([t.canonId]) != null,
  run: (t) => openLinkDialog({ from: pairOfIds([t.canonId])! }),
});

contribute<'searchHit'>({
  id: 'searchHit.chain',
  kinds: ['searchHit'],
  group: 'mark',
  order: 61,
  label: 'chain.addTo',
  visible: (t) => pairOfIds([t.canonId]) != null,
  children: (t, trl) => chainChildren(pairOfIds([t.canonId])!, trl),
});
