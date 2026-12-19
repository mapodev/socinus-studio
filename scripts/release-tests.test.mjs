// The public CI log of a failed release-test step (scripts/release-tests.mjs, publicLines): which
// test failed and where, never a message that could quote a protected work.
import { describe, expect, it } from 'vitest';
import { cargoFailed, e2eFailed, failureTail, publicLines, uiFailed, vitestFailed } from './release-tests.mjs';

describe('release tests: public log lines of a failed step', () => {
  it('names failed cargo, tsc, vitest and e2e tests but drops their messages', () => {
    const text = [
      'running 3 tests',
      'test a::ok ... ok',
      'test user::undo::tests::journal_is_cheap ... FAILED',
      "thread 'user::undo::tests::journal_is_cheap' (4711) panicked at src/user/undo/tests.rs:311:5:",
      'journal adds 7.10 ms: Also hat Gott die Welt geliebt',
      "src/panels/quiz/QuizPanel.tsx(39,10): error TS2305: Module '\"./Presenter\"' has no exported member 'Presenter'.",
      '\x1b[31m FAIL \x1b[39m src/app/x.test.ts > suite > keeps the name',
      'AssertionError: expected "Also hat Gott" to be "x"',
      'FAIL  webkit/html5: tab onto a group area splits it',
      '      page.reload: Timeout 6000ms exceeded.',
      'Error in 2nd command line argument: no such module: fts5',
      'e2e:dnd: stopped at webkit launch: Error in browserType.launch (browser not installed)',
      'release-tests: done',
    ].join('\n');
    expect(publicLines(text)).toEqual([
      'test user::undo::tests::journal_is_cheap ... FAILED',
      "thread 'user::undo::tests::journal_is_cheap' (4711) panicked at src/user/undo/tests.rs:311:5",
      'src/panels/quiz/QuizPanel.tsx(39,10): error TS2305',
      'FAIL  src/app/x.test.ts > suite > keeps the name',
      'AssertionError: (message withheld in CI logs)',
      'FAIL  webkit/html5: tab onto a group area splits it',
      'Error in 2nd command line argument: (message withheld in CI logs)',
      'e2e:dnd: stopped at webkit launch: Error in browserType.launch (browser not installed)',
      'release-tests: done',
    ]);
  });

  it('names the module a vitest worker still loaded after its test file ended, not the message of other errors', () => {
    const text = [
      "EnvironmentTeardownError: Cannot load '/src/app/SettingsDialog.tsx' imported from /home/r/w/src/app/App.tsx after the environment was torn down. This is not a bug in Vitest.",
      'EnvironmentTeardownError: [vitest-worker]: Closing rpc while "fetch" was pending',
      'EnvironmentTeardownError: Also hat Gott die Welt geliebt',
      'This error originated in "src/app/App.test.tsx" test file. It doesn\'t mean the error was thrown inside the file itself, but while it was running.',
    ].join('\n');
    expect(publicLines(text)).toEqual([
      "EnvironmentTeardownError: Cannot load '/src/app/SettingsDialog.tsx' imported from /home/r/w/src/app/App.tsx",
      'EnvironmentTeardownError: [vitest-worker]: Closing rpc while "fetch" was pending',
      'EnvironmentTeardownError: (message withheld in CI logs)',
      'This error originated in "src/app/App.test.tsx" test file',
    ]);
  });

  it('keeps Windows paths and CRLF line ends readable', () => {
    expect(publicLines("thread 'a::b' panicked at src\\modules\\x.rs:2:3:\r\ntest a::b ... FAILED\r\n")).toEqual([
      "thread 'a::b' panicked at src\\modules\\x.rs:2:3",
      'test a::b ... FAILED',
    ]);
  });
});

describe('release tests: what a failed step shows', () => {
  it('keeps an early failed check with its why: facts ahead of the last lines', () => {
    const run = [
      'ui-flows: crosslinks › own cross references',
      'ui-flows:   link John 1:1 to a typed passage from the panel: FAILED',
      'ui-flows:     why: threw=timeout waitingFor=stored-link',
      'ui-flows:   the link is deleted: OK',
      ...Array.from({ length: 50 }, (_, i) => `ui-flows:   PASS  area › flow ${i}`),
    ];
    const shown = failureTail(publicLines(run.join('\n')));
    expect(shown.slice(0, 2)).toEqual(['ui-flows:   link John 1:1 to a typed passage from the panel: FAILED', 'ui-flows:     why: threw=timeout waitingFor=stored-link']);
    expect(shown).toHaveLength(42);
    expect(shown.at(-1)).toBe('ui-flows:   PASS  area › flow 49');
  });

  it('shows a short log whole', () => {
    expect(failureTail(['a', 'FAIL b', 'ui-flows:     why: n=1'])).toEqual(['a', 'FAIL b', 'ui-flows:     why: n=1']);
  });
});

describe('release tests: what a second run retries', () => {
  it('takes the failed Rust tests by name', () => {
    const text = ['test a::ok ... ok', 'test user::undo::tests::autosave_of_a_200_kb_document_stays_fast ... FAILED', 'test b::c ... ignored'].join('\n');
    expect(cargoFailed(text)).toEqual(['user::undo::tests::autosave_of_a_200_kb_document_stays_fast']);
    expect(cargoFailed('error[E0425]: cannot find value `x`')).toEqual([]);
  });

  it('takes the failed flows', () => {
    const text = ['ui-flows:   FAIL  search › word search and jump   4 checks', 'ui-flows: FAIL search › word search and jump', 'ui-flows: 78 passed, 1 failed, 0 skipped'].join('\n');
    expect(uiFailed(text)).toEqual(['search › word search and jump']);
  });

  it('takes the failed vitest files, or the error of a run whose tests all passed', () => {
    expect(vitestFailed(['\x1b[31m FAIL \x1b[39m src/app/x.test.ts > suite > keeps the name', '      Tests  1 failed | 3148 passed (3149)'].join('\n'))).toEqual(['src/app/x.test.ts']);
    const teardown = ['EnvironmentTeardownError: Closing rpc while "fetch" was pending', '      Tests  3149 passed | 2 expected fail (3151)'].join('\n');
    expect(vitestFailed(teardown)).toEqual(['EnvironmentTeardownError']);
    // Failed tests without a FAIL line (a crash of the run) are not retried.
    expect(vitestFailed('      Tests  4 failed | 3145 passed (3149)')).toEqual([]);
  });

  it('takes the failed drag-and-drop cases', () => {
    expect(e2eFailed('FAIL  webkit/html5: tab onto a group area splits it\ne2e:dnd: 25 passed, 1 failed, 0 skipped')).toEqual(['webkit/html5: tab onto a group area splits it']);
  });
});
