/**
 * Module catalogue (src-tauri/src/commands/catalog.rs, ADR 0007): free modules from CrossWire and
 * eBible.org. `list` is offline (bundled snapshot or last refresh); `refresh` and `download` reach
 * the network and are called only from the user's click in Module Manager › Catalogue.
 */
import { invoke } from './invoke';
import type { ModuleKind, StageResult } from './modules';

export type CatalogSource = 'crosswire' | 'ebible';

export interface CatalogEntry {
  /** `<source>:<key>`: the only value sent back to Rust. */
  id: string;
  source: CatalogSource;
  key: string;
  kind: ModuleKind;
  title: string;
  short: string;
  lang: string;
  langName: string;
  /** Normalised licence (`Public Domain`, `CC BY-SA 4.0`, `GPL` …). */
  license: string;
  copyright: string;
  description: string;
  /** Installed size in bytes as the source states it; 0 = unknown. */
  size: number;
  version: string;
}

export interface CatalogSourceState {
  id: CatalogSource;
  /** When its index was fetched (ms since 1970). */
  fetched: number;
  sha256: string;
  count: number;
}

export interface CatalogView {
  /** false = the snapshot bundled with the app, true = the user's last refresh. */
  refreshed: boolean;
  sources: CatalogSourceState[];
  entries: CatalogEntry[];
  /** Sources that failed in this refresh (`[module:<code>] …`). */
  errors: { id: CatalogSource; error: string }[];
}

export interface DownloadProgress {
  id: string;
  received: number;
  total: number | null;
}

export const DOWNLOAD_EVENT = 'catalog://progress';

export const catalogApi = {
  list: () => invoke<CatalogView>('catalog_list'),
  refresh: () => invoke<CatalogView>('catalog_refresh'),
  download: (id: string) => invoke<StageResult>('catalog_download', { id }),
  onProgress: async (cb: (p: DownloadProgress) => void): Promise<() => void> => {
    const { listen } = await import('@tauri-apps/api/event');
    return listen<DownloadProgress>(DOWNLOAD_EVENT, (e) => cb(e.payload));
  },
};
