import { describe, expect, it } from 'vitest';
import { createAutosave, flushOnHide } from './autosave';
import { saveForQuit } from './quitSave';

const never = { set: () => 0, clear: () => undefined, now: () => 0 };

describe('saveForQuit', () => {
  it('writes the edits still waiting in a debounce before it answers', async () => {
    const order: string[] = [];
    let text = '';
    const save = createAutosave(async () => {
      await new Promise((r) => setTimeout(r, 5));
      order.push(`saved ${text}`);
    }, never);
    const stop = flushOnHide(save);
    text = 'last words';
    save.touch();
    await saveForQuit(async () => void order.push('ready'));
    stop();
    expect(order).toEqual(['saved last words', 'ready']);
  });

  it('answers even when a save fails', async () => {
    const save = createAutosave(async () => {
      throw new Error('disk full');
    }, never);
    const stop = flushOnHide(save);
    save.touch();
    let ready = false;
    await saveForQuit(async () => void (ready = true));
    stop();
    expect(ready).toBe(true);
  });
});
