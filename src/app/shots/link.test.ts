// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { askLive, serveLive } from './link';
import type { Step } from './script';

describe('steps in the Live Studio window', () => {
  it('runs them once each and returns the log or the error', async () => {
    const ran: Step[][] = [];
    const stop = new AbortController();
    serveLive(async (steps, log) => {
      ran.push(steps);
      for (const step of steps) {
        if ('text' in step) log.push(`text ${step.text}`);
        if ('click' in step) throw new Error(`no element ${step.click}`);
        // Longer than the pause between two questions: the repeated question must not run them again.
        if ('sleep' in step) await new Promise((r) => setTimeout(r, step.sleep));
      }
    }, stop.signal);
    await expect(askLive([{ sleep: 500 }, { text: '.live-dest' }])).resolves.toEqual(['text .live-dest']);
    await expect(askLive([{ click: '.gone' }])).rejects.toThrow('Live Studio: no element .gone');
    expect(ran).toHaveLength(2);
    stop.abort();
  });

  it('waits until the window has loaded', async () => {
    const stop = new AbortController();
    const asked = askLive([{ text: 'late' }]);
    setTimeout(() => serveLive(async (_steps, log) => void log.push('loaded'), stop.signal), 500);
    await expect(asked).resolves.toEqual(['loaded']);
    stop.abort();
  });

  it('says so when the window does not answer', async () => {
    await expect(askLive([], 150)).rejects.toThrow('no answer');
  });
});
