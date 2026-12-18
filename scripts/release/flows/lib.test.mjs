/**
 * The public CI log names the app-log errors that failed the flows' error checks by kind only
 * (scripts/release/ui-flows.mjs): level, target and command or error type, never the message.
 */
import { describe, expect, it } from 'vitest';
import { errorSignature, publicReason } from './lib.mjs';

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

describe('publicReason', () => {
  it('shows the flow\'s own wait labels and helper errors', () => {
    expect(publicReason('timed out waiting for stored link')).toBe('timed out waiting for stored link');
    expect(publicReason('timed out waiting for Link to… button')).toBe('timed out waiting for Link to… button');
    expect(publicReason('nothing to click')).toBe('nothing to click');
    expect(publicReason('no answer from the window within 60000 ms (is this a debug build with the QA hook?)')).toBe('no answer from the window within 60000 ms');
  });

  it('keeps only the kind of a script error', () => {
    expect(publicReason("null is not an object (evaluating 'items()[0].querySelector')")).toBe('script error: null is not an object');
    expect(publicReason("Cannot read properties of undefined (reading 'value')")).toBe('script error: Cannot read properties of undefined');
    expect(publicReason('q.element(...).foo is not a function')).toBe('script error: … is not a function');
  });

  it('shows nothing else', () => {
    expect(publicReason('Christ died for our sins')).toBeNull();
    expect(publicReason('timed out waiting for ' + 'x'.repeat(200))).toBeNull();
    expect(publicReason('timed out waiting for Gott ist Geist\nmore')).toBeNull();
    expect(publicReason(undefined)).toBeNull();
  });
});
