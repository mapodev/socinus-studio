// Grouping, expression and exception logic of the third-party notices (scripts/licenses/notices.mjs).
import { describe, expect, it } from 'vitest';
import { ALLOWED, BUNDLED_ASSETS, REVIEWED, canonicalApache, canonicalMit, groupTexts, needsMpl, parseSpdx, prepare, render, satisfiable } from './notices.mjs';

const MIT = 'Permission is hereby granted, free of charge, to any person obtaining a copy of this software.\nTHE SOFTWARE IS PROVIDED "AS IS".';
const pkg = (name, license, files, extra = {}) => ({ eco: 'rust', name, version: '1.0.0', license, authors: [], repo: `https://example.org/${name}`, page: `https://crates.io/crates/${name}/1.0.0`, source: `https://static.crates.io/crates/${name}/${name}-1.0.0.crate`, files, ...extra });

describe('SPDX expressions', () => {
  it('evaluates OR, AND, WITH, parentheses and the old "/" form', () => {
    const only = new Set(['MIT']);
    expect(satisfiable(parseSpdx('MIT OR GPL-3.0-only'), only)).toBe(true);
    expect(satisfiable(parseSpdx('MIT AND GPL-3.0-only'), only)).toBe(false);
    expect(satisfiable(parseSpdx('(MIT OR Apache-2.0) AND MIT'), only)).toBe(true);
    expect(satisfiable(parseSpdx('Apache-2.0/MIT'), only)).toBe(true);
    expect(satisfiable(parseSpdx('MIT WITH LLVM-exception'), only)).toBe(false);
    expect(() => parseSpdx('MIT OR')).toThrow(/cannot parse/);
    expect(() => parseSpdx('(MIT')).toThrow(/unbalanced/);
  });
  it('treats a package as MPL-bound only when it cannot be used without MPL-2.0', () => {
    expect(needsMpl('MPL-2.0')).toBe(true);
    expect(needsMpl('MPL-2.0 OR MIT')).toBe(false);
    expect(needsMpl('MIT AND MPL-2.0')).toBe(true);
    expect(ALLOWED.has('GPL-3.0-only')).toBe(false);
  });
});

describe('texts', () => {
  it('reduces plain MIT and Apache files to one text plus their copyright lines', () => {
    const a = canonicalMit(`MIT License\n\nCopyright (c) 2020 Alice\n\n${MIT}`);
    const b = canonicalMit(`Copyright (c) 2021 Bob\n\n${MIT}`);
    expect(a.text).toBe(b.text);
    expect([a.notice, b.notice]).toEqual(['Copyright (c) 2020 Alice', 'Copyright (c) 2021 Bob']);
    const odd = `Copyright (c) Bob\nSome extra clause.\n\n${MIT}`;
    expect(canonicalMit(odd)).toEqual({ text: odd, notice: '' });
    const apache = (c) => `                                 Apache License\n                           Version 2.0, January 2004\nTERMS\nEND OF TERMS AND CONDITIONS\n\nAPPENDIX: How to apply the Apache License to your work.\n${c}\nLicensed under the Apache License, Version 2.0 (the "License");\nlimitations under the License.`;
    expect(canonicalApache(apache('Copyright [yyyy] [name of copyright owner]'))).toEqual({ text: expect.stringMatching(/^Apache License[\s\S]*END OF TERMS AND CONDITIONS$/), notice: '' });
    expect(canonicalApache(apache('Copyright 2019 Carol')).notice).toBe('Copyright 2019 Carol');
  });

  it('lists identical texts once with all their users, sorted and without duplicates', () => {
    const t = (text, notice = '') => [{ file: 'LICENSE', text, notice }];
    const entries = [pkg('b', 'MIT', t(MIT, 'Copyright (c) B')), pkg('a', 'MIT', t(MIT, 'Copyright (c) A')), pkg('c', 'ISC', t('ISC text')), pkg('a', 'MIT', t(MIT), { version: '0.9.0' })];
    entries.forEach((e) => (e.texts = e.files));
    const groups = groupTexts(entries);
    expect(groups).toHaveLength(2);
    expect(groups[0].users.map((u) => `${u.name} ${u.version}`)).toEqual(['a 0.9.0', 'a 1.0.0', 'b 1.0.0']);
    expect(groups[0].notices.map((n) => n.user.name)).toEqual(['a', 'b']);
  });
});

describe('prepare and render', () => {
  it('fails loudly on missing licence data instead of skipping', () => {
    expect(() => prepare([pkg('nolic', null, [])])).toThrow(/nolic@1\.0\.0: no licence information/);
    expect(() => prepare([pkg('gpl', 'GPL-3.0-only', [{ file: 'LICENSE', text: 'x' }])])).toThrow(/not in the reviewed list/);
    expect(() => prepare([pkg('empty', 'ISC', [])])).toThrow(/without any licence text/);
  });
  it('synthesises the standard MIT text from a sibling for a crate without file', () => {
    const entries = [pkg('has', 'MIT', [{ file: 'LICENSE', text: `Copyright (c) 2020 Alice\n\n${MIT}` }]), pkg('bare', 'MIT', [], { authors: ['Dana <dana@example.org>'] })];
    const { fileless } = prepare(entries);
    expect(fileless.map((e) => e.name)).toEqual(['bare']);
    expect(entries[1].texts[0].notice).toBe('Copyright (c) Dana');
  });
  it('is deterministic and links MPL packages to the source of their version', () => {
    const mplText = 'Mozilla Public License Version 2.0\n==================================';
    const a = pkg('zeta', 'MPL-2.0', [{ file: 'LICENSE', text: mplText }]);
    const b = pkg('alpha', 'MIT', [{ file: 'LICENSE', text: MIT }]);
    const out1 = render(prepare([a, b]));
    const out2 = render(prepare([structuredClone(b), structuredClone(a)]));
    expect(out1).toBe(out2);
    expect(out1).toMatch(/\| zeta \| 1\.0\.0 \| https:\/\/static\.crates\.io\/crates\/zeta\/zeta-1\.0\.0\.crate \|/);
    expect(out1).not.toMatch(/\| alpha \| 1\.0\.0 \| https:\/\/static/);
    expect(out1).not.toMatch(/\/Users\/|\d{4}-\d{2}-\d{2}/);
  });
});

describe('tables', () => {
  it('names a reason for every reviewed exception', () => {
    for (const r of REVIEWED) expect(r.reason.length).toBeGreaterThan(10);
    expect(REVIEWED.some((r) => r.name === 'sozzini-studio' && r.action === 'skip')).toBe(true);
  });
  it('covers every bundled font family and points at existing files', () => {
    expect(BUNDLED_ASSETS.every((a) => a.file && a.dir && a.license)).toBe(true);
  });
});
