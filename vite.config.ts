import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Tauri erwartet einen festen Port; Quellkarten nur in der Entwicklung (Inhaltsschutz: kein Klartext-Quellcode im Paket nötig).
/**
 * Test bridge of the release tests, stage `ui` (src/app/qa/bridge.ts): compiled in only when
 * SOZZINI_QA_BUILD=1, and only into debug builds of the app (the Tauri CLI sets TAURI_ENV_DEBUG for
 * `tauri build --debug`), like the Rust QA hook. Every other bundle has neither the bridge nor its
 * listener (`scripts/release/flows/qaBuild.test.mjs` builds both and checks).
 */
const QA_BUILD = process.env.SOZZINI_QA_BUILD === '1';
if (QA_BUILD && process.env.TAURI_ENV_DEBUG !== 'true') {
  throw new Error('SOZZINI_QA_BUILD=1 is for debug builds only (the test bridge must not ship in a release)');
}

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  define: { __SOZZINI_QA__: JSON.stringify(QA_BUILD) },
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/content/**'] } },
  build: {
    target: 'es2022',
    sourcemap: mode !== 'production',
    chunkSizeWarningLimit: 2000,
    // Second entry: the presentation window of the slides panel (only listens for frames).
    rollupOptions: {
      input: {
        main: 'index.html',
        present: 'present.html',
        // Third entry: the quick-lookup popup (FEATURES N44).
        quick: 'quick.html',
        // Progress window of the automatic backup on quit (FEATURES F19).
        backupQuit: 'backup-quit.html',
        // Live Studio window (docs/livestream/PLAN.md); its compositor worker and audio worklet are
        // bundled as separate files (CSP 'self').
        live: 'live.html',
        // Teleprompter on a second screen (FEATURES A5): only listens for frames, like `present`.
        prompter: 'prompter.html',
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'scripts/**/*.test.mjs'],
    // Node 25 enables its own Web Storage by default; without `--localstorage-file` its global
    // `localStorage` has no methods and shadows the happy-dom storage the tests use.
    execArgv: ['--no-experimental-webstorage'],
    // Timeouts and Testing Library's waits × SOZZINI_TIMING_SCALE (src/testing/setup.ts).
    setupFiles: ['src/testing/setup.ts'],
  },
}));
