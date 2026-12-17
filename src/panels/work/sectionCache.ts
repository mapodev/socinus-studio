/**
 * Recently loaded sections of one work, kept after the reader drops them from view. Scrolling back
 * or opening a section again from the table of contents then needs no new request: each request
 * counts against the read throttle, and a fast scroll back and forth used to run into a reading
 * pause in works with short sections.
 */
import type { WorkSection } from '../../ipc/api';

/** Sections kept per work (least recently used ones go first). */
export const SECTION_CACHE_SIZE = 24;

export class SectionCache {
  private readonly items = new Map<number, WorkSection>();

  constructor(private readonly limit = SECTION_CACHE_SIZE) {}

  /** The cached section `id` (now the most recently used), or `undefined`. */
  get(id: number): WorkSection | undefined {
    const sec = this.items.get(id);
    if (sec) {
      this.items.delete(id);
      this.items.set(id, sec);
    }
    return sec;
  }

  /** The cached section that holds block `blockId`, or `undefined`. */
  withBlock(blockId: number): WorkSection | undefined {
    for (const sec of this.items.values()) {
      if (sec.blocks.some((b) => b.id === blockId)) return this.get(sec.section.id);
    }
    return undefined;
  }

  put(sec: WorkSection): void {
    this.items.delete(sec.section.id);
    this.items.set(sec.section.id, sec);
    while (this.items.size > this.limit) {
      const oldest = this.items.keys().next().value;
      if (oldest === undefined) break;
      this.items.delete(oldest);
    }
  }

  clear(): void {
    this.items.clear();
  }

  get size(): number {
    return this.items.size;
  }
}
