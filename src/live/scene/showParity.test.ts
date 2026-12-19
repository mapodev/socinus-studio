/**
 * Cases `checkShow` and its Rust port (`src-tauri/src/live/show.rs::check_show`, which checks
 * every show before it is saved) must agree on: `check-show.cases.json` holds the inputs and the
 * results of `checkShow`; the Rust test reads the same file.
 *
 * After a deliberate change of `checkShow` (a new field with its default, a new source kind, a
 * new limit), regenerate the results with
 * `UPDATE_SHOW_CASES=1 npx vitest run src/live/scene/showParity.test.ts`, review the diff, and
 * bring the Rust port in step until `cargo test --lib live::show` passes: otherwise Rust drops
 * the new field on every save.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkShow } from './model';

const FILE = fileURLToPath(new URL('./check-show.cases.json', import.meta.url));

interface Case {
  name: string;
  input: unknown;
  expect: 'notAShow' | 'newerSchema' | { show: unknown; repairs: string[] } | null;
}

const cases = JSON.parse(readFileSync(FILE, 'utf8')) as Case[];

function result(input: unknown): Case['expect'] {
  const r = checkShow(input);
  return r.ok ? { show: r.show, repairs: r.repairs } : r.reason;
}

if (process.env.UPDATE_SHOW_CASES) {
  writeFileSync(FILE, `${JSON.stringify(cases.map((c) => ({ ...c, expect: result(c.input) })), null, 2)}\n`);
}

describe('checkShow cases shared with the Rust check', () => {
  it('has cases for every outcome', () => {
    expect(cases.length).toBeGreaterThanOrEqual(8);
    expect(new Set(cases.map((c) => (typeof c.expect === 'string' ? c.expect : 'ok')))).toEqual(new Set(['notAShow', 'newerSchema', 'ok']));
  });

  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(result(c.input)).toEqual(c.expect);
  });
});
