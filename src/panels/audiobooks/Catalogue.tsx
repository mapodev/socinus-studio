/**
 * The catalogue tab of the audiobooks panel (plan 1.0.0 AB3): the audiobooks published for the
 * library's works, by work, each edition with its language and length; an edition in the library
 * opens there.
 *
 * Shop (AB5, §2.5): where this build links (`useShopMode` → `link`), "Shop" opens the shop and an
 * edition not in the library its product page, both in the system browser; the Mac App Store edition
 * (`hint`) shows only the sentence about socinianism.com, without link, price or "buy", and marks
 * such editions as not in the library.
 */
import { useMemo, useState, type CSSProperties } from 'react';
import { ArrowUpRight, Check, Search, Store } from 'lucide-react';
import { useT } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { formatDuration, languageName } from '../../app/audio/format';
import { openShop, useShopMode } from '../../app/audio/shop';
import { catalogCoverUrl, type AudiobookCatalogItem, type AudiobookItem } from '../../ipc/api';
import { CATALOG_LANGS, catalogWorks } from './model';
import { Cover } from './ui';
import './panelTexts';

interface CatalogueProps {
  catalog: AudiobookCatalogItem[] | null;
  books: AudiobookItem[];
  onOpenBook: (id: string) => void;
}

export function Catalogue({ catalog, books, onOpenBook }: CatalogueProps) {
  const t = useT();
  const lang = useSettings((s) => s.uiLang);
  const shop = useShopMode();
  const [filter, setFilter] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const works = useMemo(() => catalogWorks(catalog ?? [], lang, { lang: filter, query }), [catalog, lang, filter, query]);
  const owned = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of books) if (b.catalogId && !m.has(b.catalogId)) m.set(b.catalogId, b.id);
    return m;
  }, [books]);

  if (!catalog) return <p className="ab-none">{t('audiobooks.loading')}</p>;
  return (
    <div className="ab-catalogue">
      <p className="ab-intro">{t('audiobooks.cat.intro')}</p>
      {shop === 'hint' && <p className="ab-shop-hint">{t('audiobooks.shop.hint')}</p>}
      <div className="ab-shelf-bar">
        <label className="ab-search">
          <Search size={14} aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('audiobooks.cat.search')} aria-label={t('audiobooks.cat.search')} />
        </label>
        <div className="ab-seg" role="group" aria-label={t('audiobooks.cat.lang')}>
          <button type="button" aria-pressed={filter === null} onClick={() => setFilter(null)}>
            {t('audiobooks.cat.all')}
          </button>
          {CATALOG_LANGS.map((l) => (
            <button key={l} type="button" aria-pressed={filter === l} onClick={() => setFilter(l)} title={languageName(l, lang)}>
              {l.toUpperCase()}
            </button>
          ))}
        </div>
        {shop === 'link' && (
          <button type="button" className="ab-btn ab-shop" onClick={() => void openShop()} aria-label={t('audiobooks.shop.openA11y')} title={t('audiobooks.shop.openA11y')}>
            <Store size={15} aria-hidden />
            {t('audiobooks.shop.open')}
            <ArrowUpRight size={13} aria-hidden className="ab-shop-out" />
          </button>
        )}
      </div>
      {works.length === 0 ? (
        <p className="ab-none">{t('audiobooks.cat.none')}</p>
      ) : (
        <ul className="ab-works">
          {works.map((w, i) => (
            <li key={w.workId} className="ab-work" style={{ '--i': Math.min(i, 16) } as CSSProperties}>
              <Cover src={catalogCoverUrl(w.cover)} title={w.title} className="ab-work-cover" />
              <div className="ab-work-text">
                <span className="ab-work-title">{w.title}</span>
                <span className="ab-work-author">{w.author}</span>
                <ul className="ab-editions">
                  {w.editions.map((e) => {
                    const mine = owned.get(e.id) ?? null;
                    return (
                      <li key={e.id}>
                        {mine ? (
                          <button type="button" className="ab-edition is-owned" onClick={() => onOpenBook(mine)} title={t('audiobooks.cat.open')}>
                            <span className="ab-edition-lang">{e.lang.toUpperCase()}</span>
                            <span className="ab-edition-title">{e.title}</span>
                            <span className="ab-edition-dur">{formatDuration(e.durationSec * 1000, lang)}</span>
                            <span className="ab-edition-owned">
                              <Check size={12} aria-hidden /> {t('audiobooks.cat.owned')}
                            </span>
                          </button>
                        ) : shop === 'link' ? (
                          <button
                            type="button"
                            className="ab-edition is-available"
                            onClick={() => void openShop(e.id)}
                            aria-label={t('audiobooks.shop.editionA11y', { title: e.title, language: languageName(e.lang, lang) })}
                            title={t('audiobooks.shop.editionA11y', { title: e.title, language: languageName(e.lang, lang) })}
                          >
                            <span className="ab-edition-lang">{e.lang.toUpperCase()}</span>
                            <span className="ab-edition-title">{e.title}</span>
                            <span className="ab-edition-dur">{formatDuration(e.durationSec * 1000, lang)}</span>
                            <span className="ab-edition-shop">
                              {t('audiobooks.shop.edition')} <ArrowUpRight size={12} aria-hidden />
                            </span>
                          </button>
                        ) : (
                          <span className="ab-edition is-available">
                            <span className="ab-edition-lang">{e.lang.toUpperCase()}</span>
                            <span className="ab-edition-title">{e.title}</span>
                            <span className="ab-edition-dur">{formatDuration(e.durationSec * 1000, lang)}</span>
                            {shop === 'hint' && <span className="ab-edition-state">{t('audiobooks.shop.available')}</span>}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
