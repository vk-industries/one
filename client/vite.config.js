import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// Dev:  the browser calls /api/... on the Vite dev server, which proxies to your local Node server
//       (set VITE_DEV_PROXY_TARGET in .env.development.local if your server is not on :5000).
// Prod: the browser calls VITE_API_URL directly (set it in Vercel -> Settings -> Environment Variables).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const proxy = {
    '/api': {
      target: env.VITE_DEV_PROXY_TARGET || 'http://127.0.0.1:5000',
      changeOrigin: true,
    },
  };

  return {
    plugins: [react()],
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    },
    server: { host: true, port: 5173, proxy },
    preview: { host: true, port: 4173, proxy },
    build: {
      sourcemap: false,
      chunkSizeWarningLimit: 1500,
    },
  };
});
