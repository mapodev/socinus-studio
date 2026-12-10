/**
 * Settings → About: every dataset of the open data package (ADR 0006) with licence, attribution,
 * changes and source link. The rows come from the package's `license` table (or, without the
 * package, from the list compiled into the program).
 */
import { useEffect, useState } from 'react';
import { addTexts, useT } from './i18n';
import { api, inTauri, type OpenDataset } from '../ipc/api';

addTexts({
  de: {
    'about.openData': 'Offene Daten (open.sqlite)',
    'about.openData.hint':
      'Diese Daten liegen unverschlüsselt im offenen Datenpaket und stehen unter ihren eigenen Lizenzen, nicht unter der Inhaltslizenz der übrigen Pakete. Sie dürfen nach diesen Lizenzen frei genutzt werden.',
    'about.openData.changes': 'Änderungen: {text}',
    'about.openData.source': 'Quelle: {url}',
    'about.openData.licenseLink': 'Lizenztext: {url}',
  },
  en: {
    'about.openData': 'Open data (open.sqlite)',
    'about.openData.hint':
      'These data sit unencrypted in the open data package and are under their own licences, not under the content licence of the other packages. You may use them freely under these licences.',
    'about.openData.changes': 'Changes: {text}',
    'about.openData.source': 'Source: {url}',
    'about.openData.licenseLink': 'Licence text: {url}',
  },
  pl: {
    'about.openData': 'Otwarte dane (open.sqlite)',
    'about.openData.hint':
      'Te dane leżą niezaszyfrowane w otwartym pakiecie danych i podlegają własnym licencjom, a nie licencji treści pozostałych pakietów. Można z nich swobodnie korzystać na warunkach tych licencji.',
    'about.openData.changes': 'Zmiany: {text}',
    'about.openData.source': 'Źródło: {url}',
    'about.openData.licenseLink': 'Tekst licencji: {url}',
  },
});

export function OpenDataLicenses() {
  const t = useT();
  const [rows, setRows] = useState<OpenDataset[]>([]);
  useEffect(() => {
    if (!inTauri()) return;
    api
      .openDataLicenses()
      .then(setRows)
      .catch(() => setRows([]));
  }, []);
  if (rows.length === 0) return null;
  return (
    <>
      <div className="set-group-title">{t('about.openData')}</div>
      <p className="set-hint">{t('about.openData.hint')}</p>
      <table className="set-editions set-open-data">
        <tbody>
          {rows.map((d) => (
            <tr key={d.dataset}>
              <th>
                {d.title}
                <div className="set-hint">{d.tables}</div>
              </th>
              <td>
                <strong>{d.license}</strong>
                <div>{d.attribution}</div>
                {d.changes && <div className="set-hint">{t('about.openData.changes', { text: d.changes })}</div>}
                <div className="set-hint">{t('about.openData.source', { url: d.source })}</div>
                {d.licenseUrl && <div className="set-hint">{t('about.openData.licenseLink', { url: d.licenseUrl })}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
