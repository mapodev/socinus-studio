/** Open state of the Copy Bible Verses dialog (Edit menu, verse context menu, one box `copy …`). */
import { create } from 'zustand';

export interface CopyVersesRequest {
  /** Passage text for the field ("Röm 8,28-30; Joh 3,16"); absent: keep the last one. */
  passage?: string;
  /** Edition to start with (the reader's edition); absent: the last choice. */
  edition?: string;
}

interface CopyVersesUi {
  request: CopyVersesRequest | null;
  /** Changes on every open, so an open dialog takes a new request. */
  nonce: number;
  open: (request?: CopyVersesRequest) => void;
  close: () => void;
}

export const useCopyVerses = create<CopyVersesUi>()((set) => ({
  request: null,
  nonce: 0,
  open: (request = {}) => set((s) => ({ request, nonce: s.nonce + 1 })),
  close: () => set({ request: null }),
}));

export function openCopyVerses(request?: CopyVersesRequest): void {
  useCopyVerses.getState().open(request);
}
