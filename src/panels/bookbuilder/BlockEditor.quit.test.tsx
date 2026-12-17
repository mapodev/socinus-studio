// @vitest-environment happy-dom
// Own file: `settleSaves` waits for every tracked save of the module, so it must not see the
// never-ending saves other BlockRow tests use.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushAllAutosaves, settleSaves } from '../../app/autosave';
import { useSettings } from '../../app/store';
import type { BlockData, BookBlock } from '../../ipc/bookbuilder';
import { BlockRow, type BlockRowProps } from './BlockEditor';
import './texts';

const block = (text: string, id = 1): BookBlock => ({ id, projectId: 1, position: 0, data: { kind: 'text', text }, createdAt: 0, updatedAt: 0 }) as BookBlock;

function setup(onSave: BlockRowProps['onSave'], id = 1) {
  const props: BlockRowProps = {
    block: block('alt', id), index: 0, count: 1, versions: [], dropMark: null, onSave,
    onMove: () => undefined, onRemove: () => undefined, onDragStart: () => undefined, onDragOver: () => undefined, onDrop: () => undefined, onDragEnd: () => undefined,
  };
  render(<ol><BlockRow {...props} /></ol>);
}

const area = () => screen.getByRole('textbox') as HTMLTextAreaElement;

beforeEach(() => useSettings.setState({ uiLang: 'en' }));
afterEach(cleanup);

describe('BlockRow and the quit-save round', () => {
  it('writes a draft typed just before quitting and is waited for', async () => {
    const saves: BlockData[] = [];
    let finish: () => void = () => undefined;
    setup((_id, data) => {
      saves.push(data);
      return new Promise<void>((resolve) => (finish = resolve));
    }, 5);
    fireEvent.change(area(), { target: { value: 'eben getippt' } });
    // the 500 ms debounce has not fired yet: the quit-save round must write the draft itself
    let flushed = false;
    const flushing = flushAllAutosaves().then(() => (flushed = true));
    expect(saves).toEqual([{ kind: 'text', text: 'eben getippt' }]);
    let settled = false;
    const wait = settleSaves().then(() => (settled = true));
    await Promise.resolve();
    expect(flushed).toBe(false);
    expect(settled).toBe(false);
    finish();
    await act(async () => void (await Promise.all([flushing, wait])));
    expect(settled).toBe(true);
  });
});
