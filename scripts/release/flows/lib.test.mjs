/**
 * The public CI log names the app-log errors that failed the flows' error checks by kind only
 * (scripts/release/ui-flows.mjs): level, target and command or error type, never the message.
 */
import { describe, expect, it } from 'vitest';
import { errorSignature, publicFacts } from './lib.mjs';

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
