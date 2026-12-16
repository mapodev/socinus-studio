/**
 * F18 parts of the module manager: per-file results of a batch import, the background search
 * index (progress, stop, rebuild all) and the outline tree of a module (book TOC or Bible books →
 * chapters) that opens the book panel or the reader.
 */
import { confirmStep } from '../../app/confirm';
import './indexTexts';
import './moduleIndex.css';
import { useEffect, useEffectEvent, useState } from 'react';
import { ChevronDown, ChevronRight, ListTree, RefreshCw, Search, X } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useLinks, useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { inTauri } from '../../ipc/api';
import type { ModuleInfo } from '../../ipc/modules';
import { modIndexApi, type IndexProgress, type OutlineNode } from '../../ipc/modindex';
import { useModuleImport } from './importStore';
import { useShallow } from 'zustand/react/shallow';

/** Result lines of batch imports, with "file n of m" and cancel while running. */
export function BatchResults({ explain }: { explain: (e: unknown) => string }) {
  const t = useT();
  const { results, busy, batchDone, batchTotal, cancel, clearResults } = useModuleImport(useShallow((s) => ({ results: s.results, busy: s.busy, batchDone: s.batchDone, batchTotal: s.batchTotal, cancel: s.cancel, clearResults: s.clearResults })));
  if (results.length === 0 && !(busy && batchTotal > 0)) return null;
  return (
    <section className="mm-section mm-batch" aria-label={t('modules.batch.title')}>
      <div className="mm-section-head">
        <h3>{t('modules.batch.title')}</h3>
        {busy && batchTotal > 0 ? (
          <>
            <span className="mm-batch-count" role="status">
              {t('modules.batch.file', { done: Math.min(batchDone + 1, batchTotal), total: batchTotal })}
            </span>
            <button type="button" className="mm-btn" onClick={cancel}>
              <X size={14} /> {t('modules.batch.cancel')}
            </button>
          </>
        ) : (
          <button type="button" className="mm-btn" onClick={clearResults}>
            {t('modules.batch.clear')}
          </button>
        )}
      </div>
      <ul className="mm-batch-list">
        {results.map((r, i) => (
          <li key={i} className={`mm-batch-item s-${r.status}`}>
            <span className="mm-batch-name" title={r.name}>
              {r.name}
            </span>
            <span className="mm-batch-status">{t(`modules.batch.${r.status}`)}</span>
            {r.titles.length > 0 && <span className="mm-batch-titles">{r.titles.join(' · ')}</span>}
            {r.error && r.status !== 'installed' && <span className="mm-batch-error">{explain(r.error)}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Background index: progress with stop, and "rebuild all". */
export function IndexStatus({ onDone }: { onDone: () => void }) {
  const t = useT();
  const [p, setP] = useState<IndexProgress | null>(null);
  const done = useEffectEvent(() => onDone());
  useEffect(() => {
    if (!inTauri()) return;
    let off: (() => void) | null = null;
    let live = true;
    modIndexApi
      .status()
      .then((s) => live && s && setP(s))
      .catch(() => undefined);
    modIndexApi
      .onIndex((n) => {
        setP(n);
        if (n.phase !== 'indexing') done();
      })
      .then((f) => {
        if (live) off = f;
        else f();
      })
      .catch(() => undefined);
    return () => {
      live = false;
      off?.();
    };
  }, []);
  const running = p?.phase === 'indexing';
  return (
    <div className="mm-index">
      {running && p ? (
        <div className="mm-progress">
          <div className="mm-progress-text">
            <span role="status">{t('modules.index.running', { name: p.name, done: Math.min(p.done + 1, p.total), total: p.total })}</span>
            <button type="button" className="mm-btn" onClick={() => modIndexApi.cancel().catch(() => undefined)}>
              {t('modules.index.stop')}
            </button>
          </div>
          <div
            className="mm-bar"
            role="progressbar"
            aria-label={t('modules.index.progress')}
            aria-valuemin={0}
            aria-valuemax={p.total}
            aria-valuenow={p.done}
          >
            <span style={{ width: `${Math.max(3, Math.round((p.done / Math.max(1, p.total)) * 100))}%` }} />
          </div>
        </div>
      ) : (
        <div className="mm-index-idle">
          {p?.phase === 'done' && <span className="muted">{p.failed > 0 ? t('modules.index.failed', { n: p.failed }) : t('modules.index.done')}</span>}
          <button
            type="button"
            className="mm-btn"
            disabled={!inTauri()}
            onClick={() => {
              void confirmStep(t('modules.index.allConfirm')).then((yes) => {
                if (yes) modIndexApi.start(true).catch(() => undefined);
              });
            }}
          >
            <RefreshCw size={14} /> {t('modules.index.all')}
          </button>
        </div>
      )}
    </div>
  );
}

/** Indentation tree of outline nodes: a node owns the following nodes of a deeper level. */
export interface TreeNode {
  node: OutlineNode;
  children: TreeNode[];
}

export function buildTree(nodes: OutlineNode[]): TreeNode[] {
  const root: TreeNode[] = [];
  const stack: TreeNode[] = [];
  for (const node of nodes) {
    const t: TreeNode = { node, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.node.level >= node.level) stack.pop();
    (stack.length > 0 ? stack[stack.length - 1]!.children : root).push(t);
    stack.push(t);
  }
  return root;
}

function openNode(m: ModuleInfo, n: OutlineNode, chapter?: number): void {
  if (m.kind === 'bible' && n.book != null) {
    useLinks.getState().setPassage('A', { book: n.book, chapter: chapter ?? 1, verse: 1 });
    openPanel('reader', { version: m.code, group: 'A' }, {});
  } else if (n.sectionId != null) {
    openPanel('book', { moduleId: m.id, sectionId: n.sectionId, nav: Date.now() }, { reuse: true });
  }
}

function TreeItem({ m, t: item, depth }: { m: ModuleInfo; t: TreeNode; depth: number }) {
  const tr = useT();
  const [open, setOpen] = useState(depth === 0 && m.kind !== 'bible');
  const chapters = m.kind === 'bible' ? (item.node.chapters ?? 0) : 0;
  const expandable = item.children.length > 0 || chapters > 1;
  return (
    <li>
      <div className="mm-tree-row">
        {expandable ? (
          <button
            type="button"
            className="mm-tree-toggle"
            aria-expanded={open}
            aria-label={tr(open ? 'modules.outline.collapse' : 'modules.outline.expand', { title: item.node.title })}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
        ) : (
          <span className="mm-tree-toggle" aria-hidden="true" />
        )}
        <button type="button" className="mm-tree-title" onClick={() => openNode(m, item.node)}>
          {item.node.title}
        </button>
        {chapters > 0 && <span className="mm-tree-meta">{tr('modules.outline.chapters', { n: chapters })}</span>}
      </div>
      {open && item.children.length > 0 && (
        <ul>
          {item.children.map((c, i) => (
            <TreeItem key={i} m={m} t={c} depth={depth + 1} />
          ))}
        </ul>
      )}
      {open && chapters > 1 && (
        <div className="mm-tree-chapters">
          {Array.from({ length: chapters }, (_, i) => (
            <button key={i} type="button" onClick={() => openNode(m, item.node, i + 1)}>
              {i + 1}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

/** Outline toggle and (Bibles) concordance button of an installed module card. */
export function ModuleExtras({ m }: { m: ModuleInfo }) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const [nodes, setNodes] = useState<OutlineNode[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open || nodes || !inTauri()) return;
    modIndexApi
      .outline(m.id, lang)
      .then(setNodes)
      .catch(() => setNodes([]));
  }, [open, nodes, m.id, lang]);
  if (m.kind !== 'book' && m.kind !== 'bible') return null;
  return (
    <div className="mm-extras">
      <div className="mm-actions">
        <button type="button" className="mm-btn" aria-expanded={open} disabled={!m.enabled} onClick={() => setOpen((v) => !v)}>
          <ListTree size={14} /> {t('modules.outline')}
        </button>
        {m.kind === 'bible' && (
          <button type="button" className="mm-btn" disabled={!m.enabled} onClick={() => openPanel('search', { tab: 'imported', moduleId: m.id, nav: Date.now() }, { reuse: true })}>
            <Search size={14} /> {t('modules.concordance')}
          </button>
        )}
      </div>
      {open && nodes && (nodes.length === 0 ? <p className="muted">{t('modules.outline.empty')}</p> : <ul className="mm-tree">{buildTree(nodes).map((n, i) => <TreeItem key={i} m={m} t={n} depth={0} />)}</ul>)}
    </div>
  );
}
