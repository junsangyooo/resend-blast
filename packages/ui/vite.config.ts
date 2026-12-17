import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** `pnpm dev`: the host routes go to a running host (the Linux server by default) as if same-origin. */
const devHost = process.env.EMAIL_BLAST_HOST ?? 'http://localhost:3100';
const hostRoute = {
  target: devHost,
  changeOrigin: true,
  // The server accepts writes only from its own origin.
  headers: { origin: devHost },
};

export default defineConfig({
  // Absolute asset paths: client-side routes (/mail/inbox/…) load the same index.html from both hosts.
  base: '/',
  plugins: [react(), tailwindcss()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    proxy: { '/app-config': hostRoute, '/api': hostRoute, '/host': hostRoute, '/auth': hostRoute },
  },
  test: { environment: 'happy-dom' },
});
