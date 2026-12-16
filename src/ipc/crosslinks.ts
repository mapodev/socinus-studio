/**
 * Typed calls of the own cross references and chains (`commands/crosslinks.rs`, feature A1). Part of
 * the IPC layer; `api.ts` re-exports it. Only canon ranges and the user's own text travel here,
 * never text of an edition or a work.
 */
import { invoke } from './invoke';

/** A passage: canon ids of one book, `[from, to]` (a whole chapter is `…000`–`…999`). */
export type CanonPair = [number, number];

/** Types of an own link; `''` = no type. */
export const LINK_KINDS = ['', 'parallel', 'contrast', 'fulfilment', 'quotation', 'theme'] as const;
export type CrossLinkKind = (typeof LINK_KINDS)[number];

export interface CrossLink {
  id: number;
  from: CanonPair;
  to: CanonPair;
  kind: CrossLinkKind;
  label: string;
  note: string;
  createdAt: number;
  updatedAt: number;
}

export interface LinkInput {
  from: CanonPair;
  to: CanonPair;
  kind?: CrossLinkKind;
  label?: string;
  note?: string;
}

/** Links of a passage in both directions, at most `CROSSLINK_LIMITS.at`. */
export interface LinksAt {
  links: CrossLink[];
  truncated: boolean;
}

export interface LinkCreated {
  link: CrossLink;
  /** `false`: the same link (either direction) existed and was left as it was. */
  created: boolean;
}

export interface ChainMember {
  id: number;
  range: CanonPair;
  note: string;
}

export interface Chain {
  id: number;
  title: string;
  intro: string;
  members: ChainMember[];
  createdAt: number;
  updatedAt: number;
}

export interface ChainSummary {
  id: number;
  title: string;
  intro: string;
  memberCount: number;
  updatedAt: number;
}

export interface MemberInput {
  range: CanonPair;
  note?: string;
}

export interface ChainInput {
  title: string;
  intro?: string;
  members?: MemberInput[];
}

/** Where a passage stands in a chain: member `index` (from 0) of `total`. */
export interface ChainHit {
  chainId: number;
  title: string;
  memberId: number;
  range: CanonPair;
  index: number;
  total: number;
}

/** Bounds of `user/crosslinks.rs`. */
export const CROSSLINK_LIMITS = { links: 10_000, at: 500, chains: 500, members: 300, hits: 200, label: 200, note: 2000, title: 200, intro: 4000 } as const;

export const crosslinksApi = {
  /** Own links whose start or target touches `[from, to]`. */
  at: (from: number, to: number) => invoke<LinksAt>('crosslink_at', { from, to }),
  get: (id: number) => invoke<CrossLink>('crosslink_get', { id }),
  create: (input: LinkInput) => invoke<LinkCreated>('crosslink_create', { input }),
  update: (id: number, input: LinkInput) => invoke<CrossLink>('crosslink_update', { id, input }),
  delete: (id: number) => invoke<void>('crosslink_delete', { id }),
  chains: () => invoke<ChainSummary[]>('chain_list'),
  chain: (id: number) => invoke<Chain>('chain_get', { id }),
  chainsAt: (from: number, to: number) => invoke<ChainHit[]>('chain_at', { from, to }),
  createChain: (input: ChainInput) => invoke<Chain>('chain_create', { input }),
  updateChain: (id: number, title: string, intro: string) => invoke<Chain>('chain_update', { id, title, intro }),
  deleteChain: (id: number) => invoke<void>('chain_delete', { id }),
  addMember: (chainId: number, member: MemberInput, at: number | null = null) => invoke<Chain>('chain_member_add', { chainId, member, at }),
  updateMember: (memberId: number, member: MemberInput) => invoke<Chain>('chain_member_update', { memberId, member }),
  deleteMember: (memberId: number) => invoke<Chain>('chain_member_delete', { memberId }),
  reorder: (chainId: number, ids: number[]) => invoke<Chain>('chain_reorder', { chainId, ids }),
  /** Save dialog + share file; the chosen file path, or `null` when cancelled. */
  exportChain: (id: number) => invoke<string | null>('chain_export', { id }),
  /** Open dialog + import as a new chain; `null` when cancelled. */
  importChain: () => invoke<Chain | null>('chain_import'),
};
