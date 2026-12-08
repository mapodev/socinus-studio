import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseScript, resolveVars, selectShots, stepKind } from './script';

describe('screenshot script', () => {
  it('needs shots with names and steps', () => {
    expect(() => parseScript(null)).toThrow();
    expect(() => parseScript({})).toThrow();
    expect(() => parseScript({ shots: [{ name: 'a' }] })).toThrow();
    expect(parseScript({ shots: [{ name: 'a', steps: [] }] })).toEqual({ setup: [], shots: [{ name: 'a', steps: [] }] });
  });

  it('selects shots by name, with or without .png', () => {
    const shots = [{ name: 'home-light.png', steps: [] }, { name: 'reader-black.png', steps: [] }];
    expect(selectShots(shots, '')).toHaveLength(2);
    expect(selectShots(shots, null)).toHaveLength(2);
    expect(selectShots(shots, 'reader-black').map((s) => s.name)).toEqual(['reader-black.png']);
    expect(selectShots(shots, 'home-light.png, reader-black')).toHaveLength(2);
  });

  it('replaces $vars deeply and refuses unknown ones', () => {
    const vars = { note: { id: 7, anchor: { canonFrom: 1 } }, win: 'win-2' };
    expect(resolveVars({ capture: 'x.png', window: '$win' }, vars)).toEqual({ capture: 'x.png', window: 'win-2' });
    expect(resolveVars({ args: ['$note.id', ['$note.anchor.canonFrom'], 'a $b'] }, vars)).toEqual({ args: [7, [1], 'a $b'] });
    expect(() => resolveVars('$nope.id', vars)).toThrow();
  });

  it('names a step by its first key', () => {
    expect(stepKind({ capture: 'a.png', window: 'main' })).toBe('capture');
  });

  it('the committed shot list parses and names unique PNG files', () => {
    const raw: unknown = JSON.parse(readFileSync(new URL('../../../docs/screenshots/shots.json', import.meta.url), 'utf8'));
    const script = parseScript(raw);
    const names = script.shots.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    for (const shot of script.shots) {
      expect(shot.name).toMatch(/^[a-z0-9-]+\.png$/);
      expect(shot.steps.some((s) => 'capture' in s)).toBe(true);
    }
  });
});
