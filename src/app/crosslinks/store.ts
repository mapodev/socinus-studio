/**
 * UI state of the own cross references and chains (feature A1): the "Link to…" dialog (opened from
 * the reader, the cross-references panel and search results; mounted once in `MenuDialogs`) and the
 * chain being walked (the reader's chain bar keeps it while the walk moves from passage to passage).
 */
import { create } from 'zustand';
import type { CanonPair, CrossLink } from '../../ipc/api';
import type { LinkGroup } from '../store';

export interface LinkRequest {
  /** The passage the link starts at. */
  from: CanonPair;
  /** A link being edited (its own `from` wins). */
  editing?: CrossLink | null;
  /** Link group of the panel it came from: "pick in a reader" ignores moves of this group's own verse. */
  group?: LinkGroup | null;
}

interface LinkDialogUi {
  request: LinkRequest | null;
  /** Changes on every open, so an open dialog takes a new request. */
  nonce: number;
  open: (request: LinkRequest) => void;
  close: () => void;
}

export const useLinkDialog = create<LinkDialogUi>()((set) => ({
  request: null,
  nonce: 0,
  open: (request) => set((s) => ({ request, nonce: s.nonce + 1 })),
  close: () => set({ request: null }),
}));

export function openLinkDialog(request: LinkRequest): void {
  useLinkDialog.getState().open(request);
}

/** The chain the user walks (chain bar, chains view); `null`: show the first chain of a passage. */
export const useChainWalk = create<{ chainId: number | null; setChain: (id: number | null) => void }>()((set) => ({
  chainId: null,
  setChain: (chainId) => set({ chainId }),
}));
