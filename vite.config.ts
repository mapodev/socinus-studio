import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Tauri erwartet einen festen Port; Quellkarten nur in der Entwicklung (Inhaltsschutz: kein Klartext-Quellcode im Paket nötig).
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/content/**'] } },
  build: { target: 'es2022', sourcemap: mode !== 'production', chunkSizeWarningLimit: 2000 },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
}));
