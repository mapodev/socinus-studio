// Lifetime of the build artifacts of a release run (docs/RELEASING.md §4 and §8): deleted once the
// draft exists, kept for one day after a failed or cancelled job so that its re-run can reuse them.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const yml = readFileSync(join(import.meta.dirname, '../../.github/workflows/release.yml'), 'utf8');

/** Every job of the workflow with its lines (two-space indented key up to the next job). */
const jobs = new Map(
  yml
    .slice(yml.indexOf('\njobs:\n') + '\njobs:\n'.length)
    .split(/^(?= {2}[a-z][a-z0-9-]*:\s*$)/m)
    .map((body) => [body.match(/^ {2}([a-z][a-z0-9-]*):/)?.[1], body])
    .filter(([name]) => name),
);
/** The steps of a job that use the given action. */
const uses = (body, action) => body.split(/^(?= {6}- )/m).filter((s) => s.includes(`uses: actions/${action}@`));
const cleanup = jobs.get('cleanup');

describe('build artifacts of a release run', () => {
  it('live one day at most, except the performance reports', () => {
    const uploads = [...jobs.values()].flatMap((body) => uses(body, 'upload-artifact'));
    expect(uploads.length).toBeGreaterThan(5);
    for (const step of uploads) {
      const name = step.match(/^ {10}name: (.+)$/m)?.[1];
      expect(name, step).toBeTruthy();
      expect(step, name).toMatch(name.startsWith('perf-') ? /^ {10}retention-days: 30$/m : /^ {10}retention-days: 1$/m);
    }
  });

  it('are deleted only after the draft exists and nothing is left to repeat', () => {
    expect(cleanup).toContain(
      "if: ${{ always() && needs.release.result == 'success' && !contains(needs.*.result, 'failure') && !contains(needs.*.result, 'cancelled') }}",
    );
  });

  it('are deleted after every job that stores or reads them', () => {
    const needs = cleanup.match(/^ {4}needs: \[([^\]]+)\]$/m)[1].split(', ');
    const users = [...jobs].filter(([, body]) => uses(body, 'upload-artifact').length || uses(body, 'download-artifact').length).map(([name]) => name);
    expect(users).toContain('release');
    expect(needs).toEqual(expect.arrayContaining(users));
  });
});
