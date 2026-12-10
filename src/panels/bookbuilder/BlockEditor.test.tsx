// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import type { BlockData, BookBlock } from '../../ipc/bookbuilder';
import { BlockRow, type BlockRowProps } from './BlockEditor';
import './texts';

const block = (text: string, id = 1): BookBlock => ({ id, projectId: 1, position: 0, data: { kind: 'text', text }, createdAt: 0, updatedAt: 0 }) as BookBlock;

function setup(onSave: BlockRowProps['onSave'], id = 1) {
  const props = (b: BookBlock): BlockRowProps => ({
    block: b, index: 0, count: 1, versions: [], dropMark: null, onSave,
    onMove: () => undefined, onRemove: () => undefined, onDragStart: () => undefined, onDragOver: () => undefined, onDrop: () => undefined, onDragEnd: () => undefined,
  });
  const view = render(<ol><BlockRow {...props(block('alt', id))} /></ol>);
  return { rerender: (b: BookBlock) => view.rerender(<ol><BlockRow {...props(b)} /></ol>) };
}

const area = () => screen.getByRole('textbox') as HTMLTextAreaElement;

beforeEach(() => useSettings.setState({ uiLang: 'en' }));
afterEach(cleanup);

describe('BlockRow edits and changes from elsewhere', () => {
  it('keeps the base of an edit when the block changes meanwhile and offers a choice', async () => {
    const saves: [BlockData, BlockData][] = [];
    const v = setup((_id, data, base) => {
      saves.push([data, base]);
      return Promise.reject(new Error('changed elsewhere'));
    });
    fireEvent.change(area(), { target: { value: 'meins' } });
    v.rerender(block('vom Handy')); // a sync lands while the draft is unsaved
    expect(screen.getByRole('alert').textContent).toContain('vom Handy');
    await act(async () => void fireEvent.blur(area()));
    expect(saves[0]).toEqual([{ kind: 'text', text: 'meins' }, { kind: 'text', text: 'alt' }]);
    // refused: the user's text stays visible next to the current one
    expect(screen.getByRole('alert').textContent).toContain('meins');
    expect(area().value).toBe('meins');
  });

  it('keep mine writes over the current version, take current shows it', async () => {
    const saves: [BlockData, BlockData][] = [];
    let refuse = true;
    const v = setup((_id, data, base) => {
      saves.push([data, base]);
      return refuse ? Promise.reject(new Error('changed elsewhere')) : Promise.resolve();
    }, 2);
    fireEvent.change(area(), { target: { value: 'meins' } });
    v.rerender(block('vom Handy', 2));
    await act(async () => void fireEvent.blur(area()));
    refuse = false;
    await act(async () => void fireEvent.click(screen.getByText(translate('en', 'userdata.keepMine'))));
    expect(saves[1]).toEqual([{ kind: 'text', text: 'meins' }, { kind: 'text', text: 'vom Handy' }]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('take current drops the draft without saving it', async () => {
    const saves: BlockData[] = [];
    const v = setup((_id, data) => {
      saves.push(data);
      return Promise.reject(new Error('changed elsewhere'));
    }, 3);
    fireEvent.change(area(), { target: { value: 'meins' } });
    v.rerender(block('vom Handy', 3));
    await act(async () => void fireEvent.blur(area()));
    await act(async () => void fireEvent.click(screen.getByText(translate('en', 'userdata.takeCurrent'))));
    expect(area().value).toBe('vom Handy');
    expect(saves).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('BlockRow and the data Rust stores', () => {
  it('does not report "changed elsewhere" for its own heading that Rust trimmed', async () => {
    const heading = (text: string): BookBlock => ({ id: 4, projectId: 1, position: 0, data: { kind: 'heading', text, level: 1 }, createdAt: 0, updatedAt: 0 }) as BookBlock;
    const p = (b: BookBlock): BlockRowProps => ({
      block: b, index: 0, count: 1, versions: [], dropMark: null, onSave: () => new Promise(() => undefined),
      onMove: () => undefined, onRemove: () => undefined, onDragStart: () => undefined, onDragOver: () => undefined, onDrop: () => undefined, onDragEnd: () => undefined,
    });
    const view = render(<ol><BlockRow {...p(heading('Intro'))} /></ol>);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: ' Intro and more ' } });
    await act(async () => void fireEvent.blur(input));
    // the save's echo arrives (trimmed by Rust) while the save is still running
    view.rerender(<ol><BlockRow {...p(heading('Intro and more'))} /></ol>);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
