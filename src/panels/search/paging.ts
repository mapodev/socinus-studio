/**
 * Paging of a search list that grows while it is scrolled. One page at a time is in flight, and it
 * belongs to one search: a request of an older search neither appends to the current list nor frees
 * the current search's slot (it used to, and the same page was then fetched and appended twice).
 */
export class PageGate {
  private seq = 0;
  private busy = false;

  /** A new search fetches its first page; every older request is stale from now on. */
  start(): number {
    this.seq += 1;
    this.busy = true;
    return this.seq;
  }

  /** Nothing to fetch (empty or invalid query): older requests are stale, nothing is in flight. */
  clear(): void {
    this.seq += 1;
    this.busy = false;
  }

  /** Claims the next page of the current search; null while a page is still in flight. */
  claim(): number | null {
    if (this.busy) return null;
    this.busy = true;
    return this.seq;
  }

  isCurrent(id: number): boolean {
    return id === this.seq;
  }

  /** A request settled; only one of the current search frees the slot. */
  settle(id: number): void {
    if (id === this.seq) this.busy = false;
  }
}

/** Appends a page fetched at `offset` only where the list ends now (never twice, never into a gap). */
export function appendAt<T>(list: T[], offset: number, page: readonly T[]): T[] {
  return offset === list.length ? [...list, ...page] : list;
}
