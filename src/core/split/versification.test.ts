/**
 * Versification test set of the split view (plan §3.5, ADR 0012 point 5): for each case the anchors
 * the coupler must find between two editions, the verses that have none (the other pane holds still
 * while they pass), the pairs dropped because they run against the order, and where the follower
 * comes to rest. Keys are KJV canon ids (`book·1 000 000 + chapter·1000 + verse`) as `verse_map` gives
 * them; the lists cover the chapter windows a pane has loaded (the chapter and its neighbours).
 */
import { describe, expect, it } from 'vitest';
import { buildSyncPoints, type SyncKey } from './syncPoints';
import { anchorOf, arrayGeometry, orientPoints, restOffset } from './syncOffset';

interface Item {
  label: string;
  key: SyncKey;
}

const canon = (b: number, c: number, v: number) => b * 1_000_000 + c * 1000 + v;
/** Verses `from..to` of chapter `c` (label `c:v`), keyed as KJV chapter `kc` from verse `kv`. */
function run(b: number, c: number, from: number, to: number, kc = c, kv = from): Item[] {
  return Array.from({ length: to - from + 1 }, (_, i) => ({ label: `${c}:${from + i}`, key: canon(b, kc, kv + i) }));
}
const one = (label: string, key: SyncKey): Item => ({ label, key });

interface Case {
  name: string;
  leader: Item[];
  follower: Item[];
  anchors: [string, string][];
  /** Leader verses without an anchor. */
  leaderFree?: string[];
  /** Follower verses without an anchor. */
  followerFree?: string[];
  dropped?: number;
  /** Leader top verse (fraction 0.5) → follower verse at rest. */
  rest?: [string, string][];
}

const CASES: Case[] = [
  {
    name: 'Psalm 51 title: LUT1912 verses 1–2 = KJV superscription (verse 0)',
    leader: [...run(19, 51, 1, 2, 51, 0).map((x) => ({ ...x, key: canon(19, 51, 0) })), ...run(19, 51, 3, 21, 51, 1)],
    follower: run(19, 51, 0, 19),
    anchors: [['51:1', '51:0'], ['51:3', '51:1'], ['51:21', '51:19']],
    leaderFree: ['51:2'],
    rest: [['51:2', '51:0'], ['51:3', '51:1']],
  },
  {
    name: 'Malachi 3:19–24 LUT1912 = 4:1–6 KJV',
    leader: [...run(39, 2, 1, 17), ...run(39, 3, 1, 18), ...run(39, 3, 19, 24, 4, 1)],
    follower: [...run(39, 2, 1, 17), ...run(39, 3, 1, 18), ...run(39, 4, 1, 6)],
    anchors: [['3:18', '3:18'], ['3:19', '4:1'], ['3:24', '4:6']],
    rest: [['3:20', '4:2']],
  },
  {
    name: '3 John 14/15: two LUT1912 verses on one KJV key',
    leader: [...run(64, 1, 1, 14), one('1:15', canon(64, 1, 14))],
    follower: run(64, 1, 1, 14),
    anchors: [['1:14', '1:14']],
    leaderFree: ['1:15'],
    rest: [['1:15', '1:14']],
  },
  {
    name: 'Romans 16:25–27 after 14:23 (Byzantine placement) against the KJV order',
    leader: [...run(45, 14, 1, 23), ...run(45, 14, 24, 26, 16, 25), ...run(45, 15, 1, 33), ...run(45, 16, 1, 24)],
    follower: [...run(45, 14, 1, 23), ...run(45, 15, 1, 33), ...run(45, 16, 1, 27)],
    anchors: [['14:23', '14:23'], ['15:1', '15:1'], ['16:24', '16:24']],
    leaderFree: ['14:24', '14:25', '14:26'],
    followerFree: ['16:25', '16:26', '16:27'],
    dropped: 3,
    rest: [['14:25', '14:23']],
  },
  {
    name: '1 John 5:7–8 (Comma in the TR, absent in critical texts): same verse keys',
    leader: run(62, 5, 1, 21),
    follower: run(62, 5, 1, 21),
    anchors: [['5:7', '5:7'], ['5:8', '5:8']],
    rest: [['5:7', '5:7']],
  },
  {
    name: 'Acts 8:37, absent in Nestle 1904',
    leader: run(44, 8, 1, 40),
    follower: [...run(44, 8, 1, 36), ...run(44, 8, 38, 40)],
    anchors: [['8:36', '8:36'], ['8:38', '8:38']],
    leaderFree: ['8:37'],
    rest: [['8:37', '8:36'], ['8:38', '8:38']],
  },
  {
    name: 'Septuagint Psalm 9 = KJV Psalms 9 and 10',
    leader: [...run(19, 9, 0, 20), ...run(19, 10, 1, 18)],
    follower: [...run(19, 9, 1, 21, 9, 0), ...run(19, 9, 22, 39, 10, 1)],
    anchors: [['9:0', '9:1'], ['10:1', '9:22'], ['10:18', '9:39']],
    rest: [['10:1', '9:22']],
  },
  {
    name: 'Septuagint Psalms 113–116 = KJV Psalms 114–117',
    leader: [...run(19, 114, 1, 8), ...run(19, 115, 1, 18), ...run(19, 116, 1, 19), ...run(19, 117, 1, 2)],
    follower: [...run(19, 113, 1, 8, 114, 1), ...run(19, 113, 9, 26, 115, 1), ...run(19, 114, 1, 9, 116, 1), ...run(19, 115, 1, 10, 116, 10), ...run(19, 116, 1, 2, 117, 1)],
    anchors: [['115:1', '113:9'], ['116:10', '115:1'], ['117:1', '116:1']],
    rest: [['116:10', '115:1']],
  },
  {
    name: 'Joel 2:28–32 KJV = 3:1–5 in Hebrew numbering',
    leader: [...run(29, 2, 1, 32), ...run(29, 3, 1, 21)],
    follower: [...run(29, 2, 1, 27), ...run(29, 3, 1, 5, 2, 28), ...run(29, 4, 1, 21, 3, 1)],
    anchors: [['2:27', '2:27'], ['2:28', '3:1'], ['3:1', '4:1']],
    rest: [['2:30', '3:3']],
  },
  {
    name: 'Imported module with its own numbering (verse_map: merged verses, unmapped verse)',
    leader: run(43, 3, 1, 8),
    // Module verse 3:2 covers KJV 3:2–3; its 3:7a has no KJV counterpart.
    follower: [one('3:1', canon(43, 3, 1)), one('3:2', canon(43, 3, 2)), one('3:3', canon(43, 3, 4)), one('3:4', canon(43, 3, 5)), one('3:5', canon(43, 3, 6)), one('3:6', null), one('3:7', canon(43, 3, 7)), one('3:8', canon(43, 3, 8))],
    anchors: [['3:2', '3:2'], ['3:4', '3:3'], ['3:7', '3:7']],
    leaderFree: ['3:3'],
    followerFree: ['3:6'],
    rest: [['3:3', '3:2']],
  },
];

describe('versification test set (plan §3.5)', () => {
  for (const c of CASES) {
    it(c.name, () => {
      const points = buildSyncPoints(
        c.leader.map((x) => x.key),
        c.follower.map((x) => x.key),
      );
      const pairs = new Map<string, string>();
      points.a.forEach((ai, k) => pairs.set(c.leader[ai]!.label, c.follower[points.b[k]!]!.label));
      for (const [l, f] of c.anchors) expect(pairs.get(l), `${l} ↔ ${f}`).toBe(f);
      for (const l of c.leaderFree ?? []) expect(pairs.has(l), `${l} has no anchor`).toBe(false);
      const followerAnchored = new Set(pairs.values());
      for (const f of c.followerFree ?? []) expect(followerAnchored.has(f), `${f} has no anchor`).toBe(false);
      expect(points.dropped).toBe(c.dropped ?? 0);
      // Leader and follower: verses 100 px high; at rest the follower's top verse is the expected one.
      const geo = (n: number) => arrayGeometry(Array.from({ length: n }, (_, i) => i * 100), Array<number>(n).fill(100));
      const oriented = orientPoints(points, 'a');
      for (const [l, f] of c.rest ?? []) {
        const index = c.leader.findIndex((x) => x.label === l);
        const follower = geo(c.follower.length);
        const y = restOffset(index * 100 + 50, oriented, geo(c.leader.length), follower);
        expect(c.follower[anchorOf(y!, follower)!.index]!.label, `rest at ${l}`).toBe(f);
      }
    });
  }
});
