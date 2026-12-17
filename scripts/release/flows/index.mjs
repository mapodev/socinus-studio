/**
 * Order of the flow files (release tests, stage `ui`). The import flows run first (as in 0.4.0:
 * drop, in-app drag, duplicate, then find), `session` last: it restarts the app and checks the log
 * of the whole run. A new area goes between them; its file is listed here and covered by
 * coverage.test.mjs.
 */
export const FLOW_FILES = [
  'import.mjs',
  'reader.mjs',
  'grammarfilters.mjs',
  'panels.mjs',
  'search.mjs',
  'answer.mjs',
  'echoes.mjs',
  'findinstant.mjs',
  'fingerprint.mjs',
  'notes.mjs',
  'lists.mjs',
  'topicpaths.mjs',
  'crosslinks.mjs',
  'marks.mjs',
  'slides.mjs',
  'preaching.mjs',
  'tasks.mjs',
  'focus.mjs',
  'sermon.mjs',
  'trainer.mjs',
  'runsheet.mjs',
  'quiz.mjs',
  'progress.mjs',
  'rntedition.mjs',
  'sync.mjs',
  'settings.mjs',
  'guard.mjs',
  'mcp.mjs',
  'words.mjs',
  'openviews.mjs',
  'library.mjs',
  'devotion.mjs',
  'documents.mjs',
  'session.mjs',
];
