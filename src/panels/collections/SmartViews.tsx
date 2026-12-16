/**
 * Smart lists (B5): the form for a rule and the view that evaluates it on every open. A smart
 * list shows its verses (references; text through the outputs), refreshes on demand and can be
 * frozen into a normal verse list (one undo step). Rules: highlighted colours, a note tag, an
 * author's citations, a saved Bible/Strong/grammar search.
 */
import { useEffect, useMemo, useState } from 'react';
import { Pencil, RefreshCw, Snowflake, Trash2 } from 'lucide-react';
import { api, inTauri, listsApi, MARK_COLORS, SMART_MAX_ITEMS, userApi, type MarkColor, type RuleSearch, type SmartItems, type SmartList, type SmartRule } from '../../ipc/api';
import { searchesApi, type SavedSearch } from '../../ipc/searches';
import { useT } from '../../app/i18n';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { anchorLabel, anchorPassage, errorText } from '../../app/userData';
import { PresentButton, type PresentContext } from '../slides/PresentMenu';
import type { Row } from './model';
import { OutputBar } from './OutputBar';
import { describeRule, evaluateRule, RuleError, searchOfSaved } from './smart';

type Kind = SmartRule['kind'];
const KINDS: readonly Kind[] = ['highlight', 'tag', 'author', 'search'];

/** Rows of a smart list's passages (no headings, notes or ids of their own). */
export function smartRows(items: SmartItems | null): Row[] {
  return (items?.anchors ?? []).map((anchor, i) => ({
    kind: 'item',
    key: `s${i}`,
    item: { id: i + 1, collectionId: 0, anchor, label: '', note: '', position: i, addedAt: 0 },
  }));
}

/** Single verses for the Present menu (ranges inside one chapter are expanded). */
function presentIds(items: SmartItems | null): number[] {
  const out: number[] = [];
  for (const a of items?.anchors ?? []) {
    if (a.type !== 'bible') continue;
    if (Math.floor(a.canonFrom / 1000) === Math.floor(a.canonTo / 1000)) for (let id = a.canonFrom; id <= a.canonTo; id++) out.push(id);
    else out.push(a.canonFrom);
  }
  return out.slice(0, SMART_MAX_ITEMS);
}

export function SmartView({ smart, onGone, group }: { smart: SmartList; onGone: (frozenListId: number | null) => void; group?: LinkGroup | null }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const setPassage = useLinks((s) => s.setPassage);
  const [items, setItems] = useState<SmartItems | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [output, setOutput] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [tick, setTick] = useState(0);
  const ruleKey = JSON.stringify(smart.rule);

  // Refresh on open, on "Refresh" and after the rule changed.
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    evaluateRule(smart.rule, defaultVersion)
      .then((r) => alive && setItems(r))
      .catch((e: unknown) => alive && setError(e instanceof RuleError ? t(e.key) : errorText(e, t)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rule's JSON is the dependency
  }, [ruleKey, defaultVersion, tick]);

  const rows = useMemo(() => smartRows(items), [items]);
  const ids = useMemo(() => presentIds(items), [items]);
  const context: PresentContext | null = ids.length ? { kind: 'verses', canonIds: ids } : null;

  const freeze = async () => {
    try {
      const list = await listsApi.freezeSmart(smart.id, items?.anchors ?? []);
      onGone(list.id);
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  if (editing) return <SmartForm smart={smart} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />;

  return (
    <div className="collection-view smart-view">
      <div className="collection-head">
        <h2 className="collection-title">{smart.name}</h2>
        <PresentButton context={context} disabled={!context} />
        <button type="button" className={`col-button collection-output-toggle${output ? ' active' : ''}`} aria-expanded={output} onClick={() => setOutput((o) => !o)} disabled={rows.length === 0}>
          {t('collections.output')}
        </button>
        <button type="button" className="col-icon" title={t('collections.smart.refresh')} aria-label={t('collections.smart.refresh')} onClick={() => setTick((n) => n + 1)}>
          <RefreshCw size={15} />
        </button>
        <button type="button" className="col-icon" title={t('collections.smart.edit')} aria-label={t('collections.smart.edit')} onClick={() => setEditing(true)}>
          <Pencil size={15} />
        </button>
        {confirmDelete ? (
          <button
            type="button"
            className="col-danger"
            onBlur={() => setConfirmDelete(false)}
            onClick={() =>
              void listsApi.deleteSmart(smart.id).then(
                () => onGone(null),
                (e: unknown) => setError(errorText(e, t)),
              )
            }
          >
            {t('collections.deleteConfirm')}
          </button>
        ) : (
          <button type="button" className="col-icon" title={t('collections.smart.delete')} aria-label={t('collections.smart.delete')} onClick={() => setConfirmDelete(true)}>
            <Trash2 size={15} />
          </button>
        )}
      </div>
      <p className="muted smart-desc">{describeRule(smart.rule, t)}</p>
      {output && rows.length > 0 && <OutputBar title={smart.name} rows={rows} />}
      <div className="collection-add">
        <button type="button" className="col-button smart-freeze" disabled={loading || rows.length === 0} onClick={() => void freeze()}>
          <Snowflake size={14} /> {t('collections.smart.freeze')}
        </button>
        {!loading && items && <span className="muted col-small smart-count">{t('collections.smart.count', { n: items.anchors.length })}</span>}
      </div>
      {error && <p className="error col-small collection-error">{error}</p>}
      {loading && <p className="muted col-small">{t('collections.smart.loading')}</p>}
      {!loading && items?.truncated && <p className="muted col-small">{t('collections.smart.truncated', { n: SMART_MAX_ITEMS })}</p>}
      {!loading && items && items.anchors.length === 0 && <p className="muted collection-empty">{t('collections.smart.none')}</p>}
      <ol className="smart-items">
        {rows.map((r) =>
          r.kind === 'item' ? (
            <li key={r.key}>
              <button
                type="button"
                className="entry-ref"
                onClick={() => {
                  if (r.item.anchor.type === 'bible') setPassage(group ?? 'A', anchorPassage(r.item.anchor));
                }}
              >
                {anchorLabel(r.item.anchor, uiLang)}
              </button>
            </li>
          ) : null,
        )}
      </ol>
    </div>
  );
}

/** Rule of a kind with defaults (the form's starting point when the kind changes). */
function emptyRule(kind: Kind, searches: readonly SavedSearch[]): SmartRule | null {
  switch (kind) {
    case 'highlight':
      return { kind, colors: ['yellow'] };
    case 'tag':
      return { kind, tag: '' };
    case 'author':
      return { kind, author: '' };
    case 'search': {
      const s = searches.map(searchOfSaved).find((x): x is RuleSearch => x !== null);
      return s ? { kind, search: s } : null;
    }
  }
}

export function SmartForm({ smart, onSaved, onCancel }: { smart: SmartList | null; onSaved: (s: SmartList) => void; onCancel: () => void }) {
  const t = useT();
  const [name, setName] = useState(smart?.name ?? '');
  const [kind, setKind] = useState<Kind>(smart?.rule.kind ?? 'highlight');
  const [rule, setRule] = useState<SmartRule | null>(smart?.rule ?? { kind: 'highlight', colors: ['yellow'] });
  const [tags, setTags] = useState<string[]>([]);
  const [authors, setAuthors] = useState<string[]>([]);
  const [searches, setSearches] = useState<SavedSearch[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!inTauri()) return;
    userApi.listTags().then((l) => setTags(l.map((x) => x.name)), () => setTags([]));
    api.listWorks().then(
      (w) => setAuthors([...new Set(w.map((x) => x.author).filter((a): a is string => !!a))].sort((a, b) => a.localeCompare(b))),
      () => setAuthors([]),
    );
    searchesApi.list().then((l) => setSearches(l.filter((s) => searchOfSaved(s) !== null)), () => setSearches([]));
  }, []);

  const changeKind = (k: Kind) => {
    setKind(k);
    setRule(smart?.rule.kind === k ? smart.rule : emptyRule(k, searches));
  };

  const valid =
    !!name.trim() &&
    !!rule &&
    (rule.kind === 'highlight' ? rule.colors.length > 0 : rule.kind === 'tag' ? !!rule.tag.trim() : rule.kind === 'author' ? !!rule.author.trim() : true);

  const save = async () => {
    if (!rule || !valid) return;
    try {
      setError(null);
      const s = smart ? await listsApi.updateSmart(smart.id, name.trim(), rule) : await listsApi.createSmart(name.trim(), rule);
      onSaved(s);
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  const toggleColor = (c: MarkColor) => {
    if (rule?.kind !== 'highlight') return;
    const colors = rule.colors.includes(c) ? rule.colors.filter((x) => x !== c) : [...rule.colors, c];
    setRule({ kind: 'highlight', colors });
  };

  const searchIndex = rule?.kind === 'search' ? searches.findIndex((s) => s.query === rule.search.query && s.kind === rule.search.kind) : -1;

  return (
    <form
      className="collection-view smart-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h2 className="collection-title">{smart ? t('collections.smart.edit') : t('collections.smart.new')}</h2>
      <label className="smart-field">
        <span>{t('collections.smart.name')}</span>
        <input value={name} maxLength={200} aria-label={t('collections.smart.name')} onChange={(e) => setName(e.target.value)} autoFocus />
      </label>
      <label className="smart-field">
        <span>{t('collections.smart.rule')}</span>
        <select value={kind} aria-label={t('collections.smart.rule')} onChange={(e) => changeKind(e.target.value as Kind)}>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`collections.smart.kind.${k}`)}
            </option>
          ))}
        </select>
      </label>
      {rule?.kind === 'highlight' && (
        <fieldset className="smart-field smart-colors">
          <legend>{t('collections.smart.colors')}</legend>
          {MARK_COLORS.map((c) => (
            <label key={c} className="col-small">
              <input type="checkbox" checked={rule.colors.includes(c)} onChange={() => toggleColor(c)} /> <span className={`smart-swatch smart-swatch-${c}`} aria-hidden /> {t(`collections.smart.color.${c}`)}
            </label>
          ))}
        </fieldset>
      )}
      {rule?.kind === 'tag' && (
        <label className="smart-field">
          <span>{t('collections.smart.tag')}</span>
          <input list="smart-tags" value={rule.tag} maxLength={200} aria-label={t('collections.smart.tag')} onChange={(e) => setRule({ kind: 'tag', tag: e.target.value })} />
          <datalist id="smart-tags">
            {tags.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        </label>
      )}
      {rule?.kind === 'author' && (
        <label className="smart-field">
          <span>{t('collections.smart.author')}</span>
          <input list="smart-authors" value={rule.author} maxLength={200} aria-label={t('collections.smart.author')} onChange={(e) => setRule({ kind: 'author', author: e.target.value })} />
          <datalist id="smart-authors">
            {authors.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        </label>
      )}
      {kind === 'search' &&
        (searches.length === 0 ? (
          <p className="muted col-small">{t('collections.smart.noSearches')}</p>
        ) : (
          <label className="smart-field">
            <span>{t('collections.smart.search')}</span>
            <select
              value={searchIndex < 0 ? '' : String(searchIndex)}
              aria-label={t('collections.smart.search')}
              onChange={(e) => {
                const s = searchOfSaved(searches[Number(e.target.value)]!);
                if (s) setRule({ kind: 'search', search: s });
              }}
            >
              {searchIndex < 0 && <option value="">{rule?.kind === 'search' ? rule.search.query : ''}</option>}
              {searches.map((s, i) => (
                <option key={s.id} value={i}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        ))}
      {error && <p className="error col-small">{error}</p>}
      <div className="collection-add">
        <button type="submit" className="col-button smart-save" disabled={!valid}>
          {t('collections.smart.save')}
        </button>
        <button type="button" className="col-button" onClick={onCancel}>
          {t('collections.cancel')}
        </button>
      </div>
    </form>
  );
}
