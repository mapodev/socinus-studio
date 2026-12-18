/**
 * The public CI log names the app-log errors that failed the flows' error checks by kind only
 * (scripts/release/ui-flows.mjs): level, target and command or error type, never the message.
 */
import { describe, expect, it } from 'vitest';
import { errorSignature } from './lib.mjs';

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
