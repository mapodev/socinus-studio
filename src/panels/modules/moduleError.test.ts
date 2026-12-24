// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useSettings } from '../../app/store';
import { useModuleError } from './moduleError';
import './texts';

afterEach(() => useSettings.setState({ uiLang: 'de' }));

describe('useModuleError', () => {
  const explain = (e: unknown, lang: 'de' | 'en' = 'en') => {
    useSettings.setState({ uiLang: lang });
    return renderHook(() => useModuleError()).result.current(e);
  };

  it('translates a known module code', () => {
    expect(explain(new Error('[module:too-large] 5 GiB'))).toBe('The file is too large.');
  });

  it('a file that cannot be read is not called copy-protected only: it may just be damaged', () => {
    // a cut or broken database and an encrypted one look the same to SQLite (`[module:encrypted]`)
    expect(explain('[module:encrypted] the database cannot be read (encrypted or damaged)')).toMatch(/damaged/);
    expect(explain('[module:encrypted] the database cannot be read (encrypted or damaged)', 'de')).toMatch(/beschädigt/);
  });

  it('never shows raw backend text: unknown codes and uncoded errors get the generic sentence', () => {
    for (const e of ['[module:no-such-code] boom', 'database is locked', new Error('os error 13'), '']) {
      const text = explain(e);
      expect(text).toBe('Something went wrong while processing the module.');
    }
    expect(explain('database is locked', 'de')).toBe('Beim Verarbeiten des Moduls ist ein Fehler aufgetreten.');
  });
});
