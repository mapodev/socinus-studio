/**
 * Runs ESLint (`eslint.config.js`: only the React hooks rules, rules-of-hooks and exhaustive-deps)
 * over `src/`, so `npx vitest run` fails on a hook-rule violation or an unused suppression.
 * `npm run lint` runs the same check on its own. A cold run takes about 10 s (Babel parsing); the
 * content-hashed cache in `node_modules/.cache/eslint/` brings later runs down to a few seconds.
 */
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { timingScale } from '../testing/budget';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

describe('React hooks lint (ESLint)', () => {
  it('finds no violations', { timeout: 60_000 * timingScale() }, async () => {
    const eslint = new ESLint({ cwd: ROOT, cache: true, cacheLocation: 'node_modules/.cache/eslint/', cacheStrategy: 'content' });
    const results = await eslint.lintFiles(['src']);
    const problems = results.flatMap((r) =>
      r.messages.map((m) => `${r.filePath.slice(ROOT.length)}:${m.line}:${m.column} ${m.message} (${m.ruleId ?? 'parser'})`),
    );
    expect(results.length).toBeGreaterThan(100);
    expect(problems).toEqual([]);
  });
});
