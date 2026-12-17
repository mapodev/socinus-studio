/**
 * Entries of dictionary modules: one entry with its source line, and the Strong-keyed entries the
 * lexicon and the word study show. Its own module so those panels do not pull the whole
 * dictionary panel into the start bundle (the panel loads on first use).
 */
import './modules.css';
import './texts';
import { useEffect, useState } from 'react';
import { useT } from '../../app/i18n';
import { useSettings, type LinkGroup } from '../../app/store';
import { modulesApi, type DictEntry } from '../../ipc/modules';
import { RichText } from './RichText';
import { useModuleImport } from './importStore';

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
