/**
 * Dictionary panel: search the imported dictionaries (keyword prefix, then full text) and read an
 * entry. Linked to a group, it follows the group's word: Strong-keyed dictionaries show their
 * entry for the selected Strong number.
 */
import './modules.css';
import './texts';
import { useEffect, useState } from 'react';
import { useT } from '../../app/i18n';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { modulesApi, type DictEntry, type DictHit, type ModuleInfo } from '../../ipc/modules';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { RichText } from './RichText';
import { useModuleImport } from './importStore';
import { useModuleError } from './ModulesPanel';

/** Entry of a dictionary module, with its source line. */
export function DictEntryView({ entry, group, title = true }: { entry: DictEntry; group: LinkGroup | null; title?: boolean }) {
  const lang = useSettings((s) => s.uiLang);
  return (
    <div className="md-strong-item">
      {title ? (
        <div className="md-entry-head">
          <span className="md-entry-topic">{entry.topic}</span>
          {entry.lemma && entry.lemma !== entry.topic && <span className="md-entry-lemma">{entry.lemma}</span>}
          {entry.translit && <span className="md-entry-src">{entry.translit}</span>}
          <span className="md-entry-src">{entry.module.title}</span>
        </div>
      ) : (
        <span className="md-entry-src">
          {entry.module.short} · {entry.module.title}
          {entry.lemma ? ` · ${entry.lemma}` : ''}
        </span>
      )}
      <RichText body={entry.body} group={group} lang={entry.module.lang || lang} />
    </div>
  );
}

/**
 * Entries of Strong-keyed dictionary modules for one number, as a titled section in the host
 * panel's style (lexicon and word study). Renders nothing if no module has an entry.
 */
export function ModuleStrongEntries({
  testament,
  number,
  group,
  sectionClass,
  headingClass,
}: {
  testament: 'OT' | 'NT';
  number: number;
  group: LinkGroup | null;
  sectionClass: string;
  headingClass: string;
}) {
  const t = useT();
  const revision = useModuleImport((s) => s.revision);
  const [entries, setEntries] = useState<DictEntry[]>([]);
  useEffect(() => {
    let live = true;
    modulesApi
      .dictStrong(testament, number)
      .then((e) => live && setEntries(e))
      .catch(() => live && setEntries([]));
    return () => {
      live = false;
    };
  }, [testament, number, revision]);
  if (entries.length === 0) return null;
  return (
    <section className={sectionClass}>
      <h3 className={headingClass}>{t('dictionary.modules')}</h3>
      <div className="md-strong-list">
        {entries.map((e) => (
          <DictEntryView key={`${e.module.id}-${e.id}`} entry={e} group={group} title={false} />
        ))}
      </div>
    </section>
  );
}

export function DictionaryPanel(props: PanelProps) {
  const t = useT();
  const explain = useModuleError();
  const [group] = usePanelGroup(props);
  const word = useLinks((s) => (group ? s.word[group] : null));
  const revision = useModuleImport((s) => s.revision);
  const moduleId = (props.params.moduleId as number | undefined) ?? null;
  const [mods, setMods] = useState<ModuleInfo[] | null>(null);
  const [query, setQuery] = useState((props.params.query as string | undefined) ?? '');
  const [hits, setHits] = useState<DictHit[]>([]);
  const [entry, setEntry] = useState<DictEntry | null>(null);
  const [strongEntries, setStrongEntries] = useState<DictEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    modulesApi
      .list()
      .then((l) => setMods(l.filter((m) => m.kind === 'dictionary' && m.enabled)))
      .catch(() => setMods([]));
  }, [revision]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      modulesApi
        .dictSearch(q, moduleId, 80)
        .then((h) => {
          if (!live) return;
          setHits(h);
          setError(null);
        })
        .catch((e) => live && setError(explain(e)));
    }, 140);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, moduleId, revision]);

  // Follow the group's word: entries keyed by its Strong number.
  useEffect(() => {
    if (!word) return;
    let live = true;
    modulesApi
      .dictStrong(word.testament, word.strong)
      .then((e) => {
        if (!live) return;
        const filtered = moduleId != null ? e.filter((x) => x.module.id === moduleId) : e;
        setStrongEntries(filtered);
        if (filtered.length > 0) setEntry(null);
      })
      .catch(() => live && setStrongEntries([]));
    return () => {
      live = false;
    };
  }, [word, moduleId, revision]);

  const open = (h: DictHit) => {
    modulesApi
      .dictEntry(h.module.id, h.id)
      .then((e) => {
        setEntry(e);
        setStrongEntries([]);
      })
      .catch((e) => setError(explain(e)));
  };

  return (
    <div className="panel dictionary">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.dictionary')}</span>
        <select
          className="rd-version"
          value={moduleId ?? ''}
          onChange={(e) => props.api.updateParameters({ ...props.params, moduleId: e.target.value ? Number(e.target.value) : null })}
          aria-label={t('panel.dictionary')}
          title={mods?.find((m) => m.id === moduleId)?.title ?? t('dictionary.all')}
        >
          <option value="">{t('dictionary.all')}</option>
          {(mods ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.short} · {m.title}
            </option>
          ))}
        </select>
      </PanelHeader>
      {mods && mods.length === 0 ? (
        <p className="mb-empty">{t('dictionary.none')}</p>
      ) : (
        <div className="md-wrap">
          <div className="md-list">
            <div className="md-search">
              <input type="search" value={query} placeholder={t('dictionary.search')} spellCheck={false} onChange={(e) => setQuery(e.target.value)} aria-label={t('dictionary.search')} />
            </div>
            {error && <p className="mm-error">{error}</p>}
            {query.trim() && hits.length === 0 && <p className="muted md-search">{t('dictionary.noHits')}</p>}
            {hits.map((h) => (
              <button key={`${h.module.id}-${h.id}`} type="button" className={`md-hit${entry && entry.id === h.id && entry.module.id === h.module.id ? ' on' : ''}`} onClick={() => open(h)}>
                <span className="md-topic">
                  {h.topic}
                  {h.lemma && h.lemma !== h.topic && <span className="md-lemma">{h.lemma}</span>}
                </span>
                <span className="md-hit-meta">{h.module.short}</span>
                <span className="md-snippet">{h.snippet}</span>
              </button>
            ))}
          </div>
          <div className="md-entry">
            {entry ? (
              <DictEntryView entry={entry} group={group} />
            ) : strongEntries.length > 0 ? (
              strongEntries.map((e) => <DictEntryView key={`${e.module.id}-${e.id}`} entry={e} group={group} />)
            ) : (
              <p className="muted">{t('dictionary.pick')}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
