// Wiring of the dependency audit in the release build (audit 2026-12 F12, docs/RELEASE.md
// "Dependency audit"): the job exists, fails on findings, gates the draft, and every ignored
// advisory carries its reason.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '../..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('dependency audit wiring', () => {
  const yml = read('.github/workflows/release.yml');
  /** The lines of one job of the workflow (two-space indented key up to the next job). */
  const job = (name) => {
    const lines = yml.split('\n');
    const start = lines.indexOf(`  ${name}:`);
    expect(start, `job ${name}`).toBeGreaterThan(0);
    const end = lines.findIndex((l, i) => i > start && /^ {2}[a-z][a-z0-9-]*:\s*$/.test(l));
    return lines.slice(start, end < 0 ? undefined : end).join('\n');
  };

  it('runs cargo audit with the ignore list and npm audit of the shipped dependencies', () => {
    const audit = job('audit');
    // the ignore list is ./.cargo/audit.toml of the working directory
    expect(audit).toMatch(/working-directory: src-tauri\n\s+run: cargo audit --file Cargo\.lock\n/);
    expect(audit).toContain('run: npm audit --omit=dev --audit-level=high');
    // a pinned cargo-audit, and every action pinned to a commit
    expect(audit).toMatch(/run: cargo install cargo-audit --version \d+\.\d+\.\d+ --locked\n/);
    for (const [, ref] of audit.matchAll(/uses: [^@\s]+@(\S+)/g)) expect(ref).toMatch(/^[0-9a-f]{40}$/);
    // nothing turns a finding into a pass
    expect(audit).not.toMatch(/continue-on-error|\|\| true/);
  });

  it('uses only GitHub-owned actions (the repository allows no others)', () => {
    for (const [, owner] of yml.matchAll(/uses: ([^/\s]+)\//g)) expect(owner).toBe('actions');
  });

  it('gates the draft release', () => {
    expect(job('release')).toMatch(/needs: \[[^\]]*\baudit\b[^\]]*\]/);
  });

  it('documents every ignored advisory', () => {
    const toml = read('src-tauri/.cargo/audit.toml');
    const ids = [...toml.matchAll(/"(RUSTSEC-\d{4}-\d{4})"/g)].map((m) => m[1]);
    for (const id of ids) expect(toml, id).toMatch(new RegExp(`"${id}",\\s*#\\s*\\S`));
    expect(read('docs/RELEASE.md')).toContain('src-tauri/.cargo/audit.toml');
  });
});
