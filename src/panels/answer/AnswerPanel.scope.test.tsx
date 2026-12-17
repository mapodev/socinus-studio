// @vitest-environment happy-dom
/** Answer panel with a scope ("Ask this work"): asks within it, shows a removable chip, keeps it for "more". */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '../../app/store';
import type { PanelProps } from '../registry';

const h = vi.hoisted(() => ({ calls: [] as { cmd: string; args: Record<string, unknown> }[] }));
const excerpt = (blockId: number) => ({
  workId: 7,
  workTitle: 'De Christo servatore',
  author: 'Fausto Sozzini',
  sectionId: blockId,
  sectionTitle: null,
  blockId,
  question: null,
  excerpt: { text: `Auszug ${blockId}`, highlights: [] },
});
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    h.calls.push({ cmd, args });
    if (cmd === 'cited_answer') {
      const cursor = args.cursor as number;
      const scope = args.scope as { kind: string };
      return {
        lang: 'de',
        version: 'LUT1912',
        scopeWorks: scope.kind === 'all' ? null : scope.kind === 'years' ? 0 : 1,
        noMeaning: false,
        excerpts: scope.kind === 'years' ? [] : [excerpt(cursor + 1)],
        verses: [],
        next: cursor === 0 && scope.kind !== 'years' ? 1 : null,
        ms: 1,
      };
    }
    return null;
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { AnswerPanel } = await import('./AnswerPanel');
const props = (params: Record<string, unknown>, updateParameters = vi.fn()) =>
  ({ params, api: { id: 'a', title: 'a', updateParameters, onDidParametersChange: () => ({ dispose() {} }) } }) as unknown as PanelProps;
const answerCalls = () => h.calls.filter((c) => c.cmd === 'cited_answer');

beforeEach(() => {
  h.calls = [];
  useSettings.setState({ uiLang: 'en' });
});
afterEach(() => cleanup());

describe('answer panel scope', () => {
  it('asks within the scope and shows it as a chip', async () => {
    render(<AnswerPanel {...props({ question: 'Is Christ God?', scope: { kind: 'work', workId: 7 }, scopeLabel: 'De Christo servatore' })} />);
    await waitFor(() => expect(answerCalls().length).toBe(1));
    expect(answerCalls()[0]!.args.scope).toEqual({ kind: 'work', workId: 7 });
    expect(screen.getByText('Only in')).toBeTruthy();
    expect(screen.getByText('De Christo servatore', { selector: '.ans-chip-text' })).toBeTruthy();
    // "More" stays in the scope.
    fireEvent.click(await screen.findByText('More excerpts'));
    await waitFor(() => expect(answerCalls().length).toBe(2));
    expect(answerCalls()[1]!.args).toMatchObject({ cursor: 1, scope: { kind: 'work', workId: 7 } });
  });

  it('removes the scope from the panel params with the chip button', async () => {
    const update = vi.fn();
    render(<AnswerPanel {...props({ scope: { kind: 'author', author: 'Johann Crell' }, scopeLabel: 'Johann Crell' }, update)} />);
    expect(screen.getByText('Ask a question: the excerpts come only from Johann Crell.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove the limit – ask the whole library' }));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ scope: null, scopeLabel: null }));
    // Nothing was asked without a question.
    expect(answerCalls()).toHaveLength(0);
  });

  it('asks the whole library without a scope and shows no chip', async () => {
    render(<AnswerPanel {...props({ question: 'Is Christ God?' })} />);
    await waitFor(() => expect(answerCalls().length).toBe(1));
    expect(answerCalls()[0]!.args.scope).toEqual({ kind: 'all' });
    expect(document.querySelector('.ans-chip')).toBeNull();
  });

  it('ignores a malformed scope (whole library)', async () => {
    render(<AnswerPanel {...props({ question: 'Is Christ God?', scope: { kind: 'sql', where: '1=1' } })} />);
    await waitFor(() => expect(answerCalls().length).toBe(1));
    expect(answerCalls()[0]!.args.scope).toEqual({ kind: 'all' });
    expect(document.querySelector('.ans-chip')).toBeNull();
  });

  it('says so when a time range has no works', async () => {
    useSettings.setState({ uiLang: 'de' });
    render(<AnswerPanel {...props({ question: 'Ist Christus Gott?', scope: { kind: 'years', from: 1500, to: 1510 } })} />);
    expect(await screen.findByText('In diesem Bereich gibt es keine Werke.')).toBeTruthy();
    expect(screen.getByText('1500–1510', { selector: '.ans-chip-text' })).toBeTruthy();
  });
});
