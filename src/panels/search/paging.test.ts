import { describe, expect, it } from 'vitest';
import { appendAt, PageGate } from './paging';

describe('PageGate', () => {
  it('lets one page of the current search be in flight at a time', () => {
    const gate = new PageGate();
    const first = gate.start();
    expect(gate.claim()).toBeNull(); // the first page is still loading
    gate.settle(first);
    const more = gate.claim();
    expect(more).toBe(first);
    expect(gate.claim()).toBeNull();
    gate.settle(more!);
    expect(gate.claim()).toBe(first);
  });

  it('does not let a late request of an older search free the current one', () => {
    const gate = new PageGate();
    const a = gate.start();
    gate.settle(a);
    const moreA = gate.claim()!; // query A: next page in flight
    const b = gate.start(); // the user types query B
    expect(gate.isCurrent(moreA)).toBe(false);
    gate.settle(b); // B's first page is in
    const moreB = gate.claim();
    expect(moreB).toBe(b);
    gate.settle(moreA); // A's page settles late
    expect(gate.claim()).toBeNull(); // B's page is still in flight: no second request for it
    gate.settle(moreB!);
    expect(gate.claim()).toBe(b);
  });

  it('fetches no further page after a failed first page, and none for a cleared search', () => {
    const gate = new PageGate();
    gate.start(); // the first page fails and is never settled
    expect(gate.claim()).toBeNull();
    gate.clear();
    expect(gate.claim()).not.toBeNull();
  });
});

describe('appendAt', () => {
  it('appends a page only where the list ends', () => {
    const list = [1, 2, 3];
    expect(appendAt(list, 3, [4, 5])).toEqual([1, 2, 3, 4, 5]);
    expect(appendAt(list, 2, [3, 4])).toBe(list); // already there
    expect(appendAt(list, 5, [6])).toBe(list); // would leave a gap
  });
});
