/**
 * MCP server (`<binary> --mcp`, src-tauri/src/mcp/, docs/MCP.md) next to the running app.
 *
 *  - every tool (probe): scripts/release/mcp_probe.py calls every tool with valid and invalid input
 *    on a user.db of 0.3.1 in its own data folder (the same probe runs on every built bundle, stage
 *    bundle).
 *  - open a passage in the running app: with "Allow controlling the app", `open_in_app` shows
 *    Romans 8:28 in the window (after the app's "Open link" question).
 *  - an AI bookmark shows up and is undone in the app: `add_bookmark` with "Allow changes to my
 *    data" appears in the bookmarks panel without a restart; Edit › Undo in the app removes it.
 *  - study tools (FEATURES B7, src-tauri/src/mcp/study.rs): `mark_chapters_read` marks Ruth 1–2,
 *    `reading_progress` reports them, the open Reading Progress panel shows them without a restart
 *    and Edit › Undo in the app removes them again.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpClient } from './lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** Every tool of the MCP server (checked against the Rust definitions by coverage.test.mjs). */
export const MCP_TOOLS = [
  'bible_passage', 'bible_search', 'compare_editions', 'list_editions', 'word_study', 'lexicon_entry', 'original_text', 'cross_references',
  'passage_guide', 'search_works', 'get_quote', 'meaning_search', 'cited_answer', 'socinians_on_verse', 'dispute_dossier', 'catechism_on_verse',
  'list_works', 'list_authors', 'my_notes', 'my_highlights',
  'list_highlight_colors', 'my_lists', 'highlight_verses', 'remove_highlights', 'add_note', 'update_note', 'create_note_document',
  'append_to_document', 'add_bookmark', 'create_verse_list', 'add_to_verse_list', 'create_study', 'create_sermon', 'create_slide_deck',
  'add_memory_verse', 'add_prayer_item', 'set_reading_plan_day', 'open_in_app', 'export_pdf',
  'verse_list', 'topic_paths', 'illustrations', 'sermon_outline', 'preaching_log', 'trainer_stats', 'quizzes', 'own_cross_references', 'chain',
  'reading_progress', 'library_echoes', 'set_verse_list_note', 'add_verse_list_heading', 'create_smart_list', 'create_topic_path',
  'add_topic_path_station', 'create_illustration', 'add_preaching_log_entry', 'create_quiz_draft', 'create_cross_reference',
  'delete_cross_reference', 'mark_chapters_read', 'unmark_chapters_read', 'saved_searches',
  'create_chain', 'update_chain', 'delete_chain', 'add_chain_passage', 'update_chain_passage', 'remove_chain_passage', 'reorder_chain',
  'memory_verses', 'review_memory_verse', 'remove_memory_verses', 'add_run_sheet_cue', 'update_run_sheet_cue', 'remove_run_sheet_cue',
];

function python() {
  for (const py of process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python']) {
    if (spawnSync(py, ['--version'], { stdio: 'ignore' }).status === 0) return py;
  }
  return null;
}

/** Turns on AI access with every switch in the running app's data folder (read on every call). */
function enableMcp(ctx) {
  mkdirSync(ctx.app.dirs.data, { recursive: true });
  writeFileSync(join(ctx.app.dirs.data, 'mcp.json'), JSON.stringify({ enabled: true, userData: true, allowWrite: true, allowControl: true }));
}

async function withMcp(ctx, fn) {
  enableMcp(ctx);
  // The server finds the app's data by the identifier compiled in from tauri.conf.json, not by one
  // given with `tauri build --config`: name the folder then.
  const env = process.env.SOZZINI_QA_IDENTIFIER ? { ...ctx.app.env(), SOZZINI_DATA_DIR: ctx.app.dirs.data } : ctx.app.env();
  const client = new McpClient(ctx.bin, env);
  try {
    const init = await client.init();
    ctx.check('the MCP server of this binary answers initialize', init.result?.serverInfo?.name === 'socinus-studio', init);
    return await fn(client);
  } finally {
    client.close();
  }
}

export default {
  area: 'mcp',
  covers: { panels: [], mcp: MCP_TOOLS },
  shallow: [],
  flows: [
    {
      name: 'every tool (probe)',
      steps: [
        {
          name: 'mcp_probe.py',
          async run(ctx) {
            const py = python();
            if (!ctx.check('Python is available for the MCP probe', !!py)) return;
            const data = join(ctx.work, 'mcp-data');
            const fixture = join(ROOT, 'src-tauri', 'src', 'user', 'fixtures', 'user-0.3.1.sql');
            const r = spawnSync(py, ['-I', join(ROOT, 'scripts', 'release', 'mcp_probe.py'), '--data-dir', data, '--seed', fixture, ctx.bin], {
              env: { ...ctx.app.env(), HOME: ctx.home },
              encoding: 'utf8',
              timeout: 15 * 60_000,
            });
            const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
            const failed = out.split('\n').filter((l) => /: FAILED/.test(l));
            for (const l of failed) console.log(`ui-flows:     ${l.trim()}`);
            ctx.check('every MCP tool passes its valid and invalid calls', r.status === 0, failed.length ? failed.slice(0, 10).join('\n') : out.split('\n').slice(-5).join('\n'));
          },
        },
      ],
    },
    {
      name: 'open a passage in the running app',
      steps: [
        {
          name: 'open_in_app',
          async run(ctx) {
            await ctx.page(`await resetLayout(); (await qa()).clearNotice(); return true;`);
            const sent = await withMcp(ctx, (c) => c.tool('open_in_app', { reference: 'Rom 8:28' }));
            ctx.check('open_in_app is sent to the running app', sent.isError === false && /socinusstudio:\/\/ref\//.test(sent.json?.sent ?? ''), sent.text.slice(0, 200));
            const r = await ctx.page(`
              const q = await qa();
              const at = () => { const p = q.passage('A'); return p.book === 45 && p.chapter === 8 ? p : null; };
              let asked = false;
              await waitFor(() => at() || (q.notice() && q.noticeAction() && (asked = true)), 10000, 'the link or its question').catch(() => null);
              const p = await waitFor(at, 10000, 'Romans 8').catch(() => q.passage('A'));
              const reader = q.panels().find((x) => x.kind === 'reader');
              const shown = await waitFor(() => q.element(reader.id)?.querySelector('[data-canon="45008028"]'), 10000, 'Romans 8:28 in the reader').then(() => true).catch(() => false);
              return { p, asked, shown };
            `);
            ctx.check('the window shows Romans 8 (link group A)', r.p.book === 45 && r.p.chapter === 8, r);
            ctx.check('the reader shows Romans 8:28', r.shown === true, r);
          },
        },
      ],
    },
    {
      name: 'an AI bookmark shows up and is undone in the app',
      steps: [
        {
          name: 'add_bookmark',
          async run(ctx) {
            await ctx.page(`
              const q = await qa();
              await resetLayout();
              q.open('bookmarks', {}, { reuse: true });
              await settle();
              return true;
            `);
            const added = await withMcp(ctx, (c) => c.tool('add_bookmark', { reference: 'John 1:14', label: 'release probe' }));
            ctx.check('add_bookmark stores a bookmark', added.isError === false && added.json?.bookmarkId > 0, added.text.slice(0, 200));
            const id = added.json?.bookmarkId;
            const r = await ctx.page(`
              const q = await qa();
              const panel = q.panels().find((p) => p.kind === 'bookmarks');
              const el = q.element(panel.id);
              const shown = await waitFor(() => [...el.querySelectorAll('.bm-row .bm-label, .bm-row')].some((e) => e.textContent.includes('release probe')), 10000, 'the AI bookmark in the panel').then(() => true).catch(() => false);
              document.body.focus();
              await runAction('edit-undo');
              const undone = await waitFor(async () => !(await invoke('user_list_bookmarks')).some((b) => b.id === ${Number(id) || -1}), 10000, 'undo').then(() => true).catch(() => false);
              const rowGone = await waitFor(() => ![...el.querySelectorAll('.bm-row')].some((e) => e.textContent.includes('release probe')), 8000, 'row gone').then(() => true).catch(() => false);
              await resetLayout();
              return { shown, undone, rowGone };
            `);
            ctx.check('the bookmarks panel shows it without a restart', r.shown === true, r);
            ctx.check('Edit › Undo in the app removes it', r.undone === true && r.rowGone === true, r);
          },
        },
      ],
    },
    {
      name: 'AI marks chapters read; the progress panel shows them and Undo removes them',
      steps: [
        {
          name: 'mark_chapters_read',
          async run(ctx) {
            await ctx.page(`
              const q = await qa();
              await resetLayout();
              await invoke('reading_reset');
              q.open('progress', {}, { reuse: true });
              const p = () => q.panels().find((x) => x.kind === 'progress');
              await waitFor(() => p() && q.element(p().id)?.querySelector('.progress-summary'), 15000, 'progress panel');
              return true;
            `);
            const marked = await withMcp(ctx, (c) => c.tool('mark_chapters_read', { reference: 'Ruth 1-2' }));
            ctx.check('mark_chapters_read stores two chapters in one undo step', marked.isError === false && marked.json?.chapters === 2 && marked.json?.undoEntry > 0, marked.text.slice(0, 200));
            const read = await withMcp(ctx, (c) => c.tool('reading_progress', { book: 'Ruth' }));
            ctx.check('reading_progress reports them', read.isError === false && read.json?.book?.read?.length === 2, read.text.slice(0, 200));
            const r = await ctx.page(`
              const q = await qa();
              const p = q.panels().find((x) => x.kind === 'progress');
              const el = q.element(p.id);
              const cell = (c) => el.querySelector('[data-book="8"] [data-chapter="' + c + '"]');
              const cov = async () => invoke('reading_coverage', { query: { from: null, to: null, version: null, tzOffsetMin: 0 } });
              const shown = await waitFor(() => cell(1)?.getAttribute('data-count') === '1' && cell(2)?.getAttribute('data-count') === '1', 10000, 'Ruth 1-2 in the grid').then(() => true).catch(() => false);
              document.activeElement?.blur?.();
              await runAction('edit-undo');
              const undone = await waitFor(async () => !(await cov()).chapters.some((c) => c.book === 8), 10000, 'undo').then(() => true).catch(() => false);
              const cleared = await waitFor(() => (cell(1)?.getAttribute('data-count') ?? '0') === '0', 8000, 'grid cleared').then(() => true).catch(() => false);
              await resetLayout();
              return { shown, undone, cleared };
            `);
            ctx.check('the progress panel shows them without a restart', r.shown === true, r);
            ctx.check('Edit › Undo in the app removes them', r.undone === true && r.cleared === true, r);
          },
        },
      ],
    },
  ],
};
