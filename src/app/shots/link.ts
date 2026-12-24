/**
 * Exchange between the main window, which runs the script, and the Live Studio window (`live.ts`):
 * the Live Studio may not emit events, so both sides use a broadcast channel of their common origin.
 */
import { sleep } from './dom';
import type { Step } from './script';

const CHANNEL = 'shots-live';
const REPEAT_MS = 200;

interface Ask {
  id: number;
  steps: Step[];
}

interface Answer {
  id: number;
  error: string | null;
  /** What `text` steps printed. */
  log: string[];
}

/**
 * Main window: runs `steps` in the Live Studio and returns its log. The question is repeated until
 * the answer comes, so it also waits until that window has loaded.
 */
export async function askLive(steps: Step[], timeout = 60_000): Promise<string[]> {
  const channel = new BroadcastChannel(CHANNEL);
  const ask: Ask = { id: Date.now(), steps };
  let answer: Answer | null = null;
  channel.onmessage = ({ data }: MessageEvent<Ask | Answer>) => {
    if ('log' in data && data.id === ask.id) answer = data;
  };
  try {
    for (const end = performance.now() + timeout; !answer && performance.now() < end; ) {
      channel.postMessage(ask);
      await sleep(REPEAT_MS);
    }
  } finally {
    channel.close();
  }
  const { error, log } = answer ?? { error: 'no answer', log: [] };
  if (error) throw new Error(`Live Studio: ${error}`);
  return log;
}

/** Live Studio: runs every list of steps the main window asks for once (until `signal`). */
export function serveLive(run: (steps: Step[], log: string[]) => Promise<void>, signal?: AbortSignal): void {
  const channel = new BroadcastChannel(CHANNEL);
  let last = 0;
  channel.onmessage = async ({ data }: MessageEvent<Ask | Answer>) => {
    if (!('steps' in data) || data.id === last) return;
    last = data.id;
    const log: string[] = [];
    const error = await run(data.steps, log).then(
      () => null,
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    if (!signal?.aborted) channel.postMessage({ id: data.id, error, log } satisfies Answer);
  };
  signal?.addEventListener('abort', () => channel.close());
}
