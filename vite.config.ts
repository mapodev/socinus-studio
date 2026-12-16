import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Tauri erwartet einen festen Port; Quellkarten nur in der Entwicklung (Inhaltsschutz: kein Klartext-Quellcode im Paket nötig).
export default defineConfig(({ mode }) => ({
  plugins: [react()],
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
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'scripts/**/*.test.mjs'],
    // Node 25 enables its own Web Storage by default; without `--localstorage-file` its global
    // `localStorage` has no methods and shadows the happy-dom storage the tests use.
    execArgv: ['--no-experimental-webstorage'],
  },
}));
