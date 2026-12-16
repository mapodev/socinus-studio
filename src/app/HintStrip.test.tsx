// @vitest-environment happy-dom
/** The hint strip is part of the start chunk: its texts must not pull the lazy backup chunk in. */
import { cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { HintStrip } from './HintStrip';
import { useSettings } from './store';
import './texts';

afterEach(cleanup);

describe('HintStrip', () => {
  it('shows the restore hint from the start texts, without the backup texts', () => {
    useSettings.setState({ uiLang: 'en', hintsDismissed: false });
    render(<HintStrip />);
    expect(screen.getByText('Restore from an old computer…')).toBeTruthy();
    const source = readFileSync('src/app/HintStrip.tsx', 'utf8');
    expect(source).not.toMatch(/backupTexts/);
  });
});
