/**
 * Settings → About: the version of each bundled study dataset (PLAN-1.0.0-FEATURES §6.3 item 1).
 * The import scripts (`scripts/import-study.mjs`, `import-dossiers.mjs`, `import-witnesses.py`)
 * record where each file comes from; the files are loaded only when the About page opens.
 */
import { Fragment, useEffect, useState } from 'react';
import { addTexts, useT } from './i18n';

addTexts({
  de: {
    'about.data': 'Datenstand',
    'about.data.hint': 'Herkunft der mitgelieferten Studiendaten, Stand der Quelle beim letzten Import.',
    'about.data.persons': 'Personen & Geschichte',
    'about.data.plans': 'Lesepläne',
    'about.data.topics': 'Themenpfade',
    'about.data.dossiers': 'Streitstellen (Verzeichnis)',
    'about.data.witnesses': 'Textzeugen',
    'about.data.witnessesSource': 'Datenaufbereitung 0.4.0: {passages} Schlüsselstellen, {sources} Quellen',
  },
  en: {
    'about.data': 'Data versions',
    'about.data.hint': 'Where the bundled study data come from, as the source stood at the last import.',
    'about.data.persons': 'Persons & history',
    'about.data.plans': 'Reading plans',
    'about.data.topics': 'Topic paths',
    'about.data.dossiers': 'Dispute dossiers (index)',
    'about.data.witnesses': 'Text witnesses',
    'about.data.witnessesSource': '0.4.0 data preparation: {passages} key passages, {sources} sources',
  },
  pl: {
    'about.data': 'Wersje danych',
    'about.data.hint': 'Pochodzenie dołączonych danych do studium, stan źródła przy ostatnim imporcie.',
    'about.data.persons': 'Osoby i historia',
    'about.data.plans': 'Plany czytania',
    'about.data.topics': 'Ścieżki tematyczne',
    'about.data.dossiers': 'Miejsca sporne (spis)',
    'about.data.witnesses': 'Świadkowie tekstu',
    'about.data.witnessesSource': 'Przygotowanie danych 0.4.0: {passages} kluczowych miejsc, {sources} źródeł',
  },
});

export interface DataVersion {
  key: 'persons' | 'plans' | 'topics' | 'dossiers' | 'witnesses';
  /** `socinus-bible@<commit> <path>` as written by the import script. */
  source?: string;
  counts?: { passages: number; sources: number };
}

/** Reads the provenance of every bundled dataset (separate chunks, loaded on demand). */
export async function loadDataVersions(): Promise<DataVersion[]> {
  const [persons, plans, topics, dossiers, witnesses] = await Promise.all([
    import('../panels/persons/history.json'),
    import('../panels/plans/plans.json'),
    import('../panels/topics/topics.json'),
    import('../../src-tauri/data/dossiers.json'),
    import('../panels/textcrit/keyPassages.json'),
  ]);
  return [
    { key: 'persons', source: persons.default.source },
    { key: 'plans', source: plans.default.source },
    { key: 'topics', source: topics.default.source },
    { key: 'dossiers', source: dossiers.default.source },
    { key: 'witnesses', counts: { passages: witnesses.default.passages.length, sources: witnesses.default.sources.length } },
  ];
}

export function DataVersions() {
  const t = useT();
  const [rows, setRows] = useState<DataVersion[]>([]);
  useEffect(() => {
    let live = true;
    loadDataVersions()
      .then((r) => live && setRows(r))
      // Not critical: without the data files the section stays hidden.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  if (rows.length === 0) return null;
  return (
    <>
      <div className="set-group-title">{t('about.data')}</div>
      <p className="set-hint">{t('about.data.hint')}</p>
      <dl className="set-facts">
        {rows.map((r) => (
          <Fragment key={r.key}>
            <dt>{t(`about.data.${r.key}`)}</dt>
            <dd>{r.source ? <code>{r.source}</code> : t('about.data.witnessesSource', r.counts ?? { passages: 0, sources: 0 })}</dd>
          </Fragment>
        ))}
      </dl>
    </>
  );
}
