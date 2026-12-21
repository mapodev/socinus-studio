/**
 * The shop of the audiobooks as the catalogue shows it (plan 1.0.0 AB5, §2.5 store policy notes).
 * Rust decides per build (`src-tauri/src/audiobooks/shop.rs`): website builds and the Microsoft
 * Store edition link to the shop and to each edition's product page in the system browser; the Mac
 * App Store edition shows only the sentence "Audiobooks of Socinianism – more at socinianism.com",
 * without link, price or "buy". The window never names an address: it asks Rust to open the shop
 * or an edition by its catalogue id.
 */
import { useEffect, useState } from 'react';
import { addTexts } from '../i18n';
import { useUi } from '../ui';
import { audiobookShopApi, inTauri, type AudiobookShopMode } from '../../ipc/api';
import { audioErrorText } from './store';

addTexts({
  de: {
    'audiobooks.shop.hint': 'Hörbücher von Socinianism – mehr auf socinianism.com',
    'audiobooks.shop.open': 'Zum Shop',
    'audiobooks.shop.openA11y': 'Shop von Socinianism im Browser öffnen',
    'audiobooks.shop.edition': 'Im Shop ansehen',
    'audiobooks.shop.editionA11y': '{title} ({language}) im Shop ansehen, öffnet den Browser',
    'audiobooks.shop.available': 'Nicht in der Bibliothek',
  },
  en: {
    'audiobooks.shop.hint': 'Audiobooks of Socinianism – more at socinianism.com',
    'audiobooks.shop.open': 'Shop',
    'audiobooks.shop.openA11y': 'Open the Socinianism shop in the browser',
    'audiobooks.shop.edition': 'View in the shop',
    'audiobooks.shop.editionA11y': 'View {title} ({language}) in the shop, opens the browser',
    'audiobooks.shop.available': 'Not in your library',
  },
  pl: {
    'audiobooks.shop.hint': 'Audiobooki Socinianism – więcej na socinianism.com',
    'audiobooks.shop.open': 'Sklep',
    'audiobooks.shop.openA11y': 'Otwórz sklep Socinianism w przeglądarce',
    'audiobooks.shop.edition': 'Zobacz w sklepie',
    'audiobooks.shop.editionA11y': 'Zobacz {title} ({language}) w sklepie, otwiera przeglądarkę',
    'audiobooks.shop.available': 'Nie ma w bibliotece',
  },
});

let mode: Promise<AudiobookShopMode> | null = null;

/** This build's shop mode (asked once). Outside the app: the hint, which opens nothing. */
export function shopMode(): Promise<AudiobookShopMode> {
  if (!inTauri()) return Promise.resolve('hint');
  mode ??= audiobookShopApi.mode().catch(() => {
    mode = null;
    return 'hint' as const;
  });
  return mode;
}

/** The shop mode for a component (`null` until known). */
export function useShopMode(): AudiobookShopMode | null {
  const [m, setM] = useState<AudiobookShopMode | null>(null);
  useEffect(() => {
    let alive = true;
    void shopMode().then((v) => alive && setM(v));
    return () => {
      alive = false;
    };
  }, []);
  return m;
}

/** Opens the shop, or the product page of a catalogue edition, in the system browser. */
export async function openShop(edition?: string): Promise<void> {
  try {
    await audiobookShopApi.open(edition ?? null);
  } catch (e) {
    useUi.getState().showNotice({ text: audioErrorText(e), error: true });
  }
}
