/**
 * The public CI log names the app-log errors that failed the flows' error checks by kind only
 * (scripts/release/ui-flows.mjs): level, target and command or error type, never the message.
 */
import { homedir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { App, errorSignature, PAGE_HELPERS, publicFacts, throwawayHome, thrownFacts } from './lib.mjs';

describe('waitFor of the page scripts', () => {
  /** The page helpers on a clock that only their own pauses move on. */
  const page = () => {
    let now = 0;
    const later = (done, ms) => {
      now += ms;
      done();
    };
    const waitFor = new Function('performance', 'setTimeout', `${PAGE_HELPERS}; return waitFor;`)({ now: () => now }, later);
    return { waitFor, now: () => now };
  };

  it('gives a slow runner four times the limit of the flow', async () => {
    const slow = page();
    await expect(slow.waitFor(() => slow.now() >= 15_000, 5_000, 'x')).resolves.toBe(true);
    const never = page();
    await expect(never.waitFor(() => false, 5_000, 'x')).rejects.toThrow('timed out waiting for x');
    expect(never.now()).toBeGreaterThan(20_000);
  });
});

describe('errorSignature', () => {
  it('names the command of a failed IPC call and the type of a window error', () => {
    expect(errorSignature('warn ui:ipc: user_get_document failed: not found')).toBe('warn ui:ipc user_get_document');
    expect(errorSignature('warn ui:ipc: plugin:event|emit failed: x')).toBe('warn ui:ipc plugin:event|emit');
    expect(errorSignature('error ui:onerror: TypeError: x is not a function')).toBe('error ui:onerror TypeError');
  });

  it('keeps no message text', () => {
    expect(errorSignature('error ui:rejection: Christ died for our sins')).toBe('error ui:rejection');
    expect(errorSignature('error ui:react: Gott ist Geist')).toBe('error ui:react');
    expect(errorSignature('error panic: thread main panicked at src/x.rs')).toBe('error panic');
  });

  it('ignores lines that are not app-log errors', () => {
    expect(errorSignature('anything else')).toBeNull();
    expect(errorSignature('error sync: not linked')).toBeNull();
  });
});

describe('publicFacts', () => {
  it('keeps booleans, numbers, null and single words', () => {
    expect(publicFacts({ focused: false, n: 2, ratio: 1 / 3, none: null, error: 'NotAllowedError', tag: 'TEXTAREA' })).toBe(
      'focused=false n=2 ratio=0.33 none=null error=NotAllowedError tag=TEXTAREA',
    );
    expect(publicFacts({ writes: ['ok', 'NotAllowedError', true] })).toBe('writes=[ok,NotAllowedError,true]');
  });

  it('withholds text, objects and odd keys', () => {
    expect(publicFacts({ text: 'For God so loved the world', obj: { a: 1 }, long: 'x'.repeat(40), 'bad key': true })).toBe('text=? obj=? long=?');
    expect(publicFacts({ list: Array.from({ length: 12 }, (_, i) => i) })).toBe('list=[0,1,2,3,4,5,6,7]');
  });

  it('is null without facts', () => {
    expect(publicFacts(undefined)).toBeNull();
    expect(publicFacts({})).toBeNull();
    expect(publicFacts(['a'])).toBeNull();
  });
});

describe('thrownFacts', () => {
  it('names a wait that timed out by its label, as one public word', () => {
    const facts = thrownFacts(new Error('timed out waiting for Link to… button'));
    expect(facts).toEqual({ threw: 'timeout', waitingFor: 'Link-to-button' });
    expect(publicFacts(facts)).toBe('threw=timeout waitingFor=Link-to-button');
    expect(thrownFacts(new Error('timed out waiting for "Copy" of 3 lines and a very long label behind it')).waitingFor).toBe('Copy-of-3-lines-and-a-very-long');
  });

  it('keeps the kind of other failures and only the type of a page error', () => {
    expect(thrownFacts(new Error('nothing to click'))).toEqual({ threw: 'nothingToClick' });
    expect(thrownFacts(new Error('no answer from the window within 60000 ms (is this a debug build with the QA hook?)'))).toEqual({ threw: 'pageTimeout' });
    expect(thrownFacts(new Error('the app is not running'))).toEqual({ threw: 'appGone' });
    expect(thrownFacts(Object.assign(new Error("Cannot read properties of null (reading 'Im Anfang')"), { pageError: 'TypeError' }))).toEqual({ threw: 'TypeError' });
    expect(thrownFacts(Object.assign(new Error('x'), { pageError: 'not a name' }))).toEqual({ threw: 'Error' });
    expect(thrownFacts('plain')).toEqual({ threw: 'Error' });
  });
});

describe('throw-away home', () => {
  const user = '/Users/someone';
  it('accepts a fresh folder elsewhere, also below the user home outside its Library', () => {
    expect(throwawayHome('/private/tmp/ui-flows-abc/home', user)).toBe(true);
    expect(throwawayHome('/Users/someone/Projekte/x/home', user)).toBe(true);
    expect(throwawayHome('/Users/someone/LibraryX/home', user)).toBe(true);
  });

  it("refuses the user's home, a folder above it and anything in its Library", () => {
    expect(throwawayHome(user, user)).toBe(false);
    expect(throwawayHome('/Users', user)).toBe(false);
    expect(throwawayHome('/', user)).toBe(false);
    expect(throwawayHome('/Users/someone/Library', user)).toBe(false);
    expect(throwawayHome('/Users/someone/Library/WebKit/x', user)).toBe(false);
  });

  it('App refuses such a home', () => {
    expect(() => new App({ bin: 'x', content: 'c', home: homedir(), qa: 'q' })).toThrow(/not a throw-away folder/);
  });

  it('macOS: the app gets the home for NSHomeDirectory too (WebKit storage, preferences)', () => {
    const vars = new App({ bin: 'x', content: 'c', home: '/private/tmp/ui-flows-t/home', qa: 'q' }).env();
    expect(vars.HOME).toBe('/private/tmp/ui-flows-t/home');
    expect(vars.CFFIXED_USER_HOME).toBe(process.platform === 'darwin' ? '/private/tmp/ui-flows-t/home' : undefined);
  });
});

describe('the app log in the page scripts', () => {
  /** A log like the app's: at most 500 entries at once, oldest first, `rev` the last one given. */
  const helpers = (log) => {
    const invoke = async (_cmd, { after, limit }) => {
      const changed = log.filter((e) => e.rev > after);
      const entries = changed.slice(0, Math.min(limit, 500));
      return { entries, rev: entries.at(-1)?.rev ?? log.at(-1)?.rev ?? 0, more: changed.length > entries.length };
    };
    return new Function('window', `${PAGE_HELPERS}; return { logSeq, logErrors };`)({ __TAURI_INTERNALS__: { invoke } });
  };
  const entry = (rev, message = 'x', target = 'app') => ({ seq: rev, rev, level: target === 'app' ? 'info' : 'warn', target, message });

  it('reads past the first page: an old error is not counted again, a late one not missed', async () => {
    const log = Array.from({ length: 1200 }, (_, i) => (i === 700 ? entry(701, 'user_get_document: not found', 'ui:ipc') : entry(i + 1)));
    const { logSeq, logErrors } = helpers(log);
    const seq = await logSeq();
    expect(seq).toBe(1200);
    expect(await logErrors(seq)).toEqual([]);
    for (let i = 1201; i < 2000; i += 1) log.push(entry(i));
    log.push(entry(2000, 'read_chapter: failed', 'ui:ipc'));
    expect(await logErrors(seq)).toEqual(['warn ui:ipc: read_chapter: failed']);
  });

  it('takes the last question for a deleted audiobook for no error', async () => {
    const { logErrors } = helpers([entry(1, 'audiobook_get: not found', 'ui:ipc'), entry(2, 'audiobook_get: disk error', 'ui:ipc')]);
    expect(await logErrors(0)).toEqual(['warn ui:ipc: audiobook_get: disk error']);
  });
});
