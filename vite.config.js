import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { resolve } from 'node:path';
import { copyFileSync } from 'node:fs';

const __dirname = import.meta.dirname;

// `npm run dev:phone` (mode "phone") serves over HTTPS on your Wi-Fi network,
// because phones only allow notifications, service workers, screen wake lock
// and clipboard on secure (https) pages. The certificate is self-signed, so the
// phone shows a warning the first time; that is expected for local testing.

// ---- Which site to build (docs/product-structure.md) ------------------------
//   RHEMA_SITE=site   the public website (landing page)
//   RHEMA_SITE=app    the RHEMA app
//   RHEMA_SITE=admin  the admin dashboard
//   not set           everything: local development and the tests
// On Vercel the default is "app", so the existing project keeps working.
const SITES = {
  site: 'index.html',
  app: 'app.html',
  admin: 'admin.html',
};
const SITE = process.env.RHEMA_SITE || (process.env.VERCEL ? 'app' : 'all');
if (SITE !== 'all' && !SITES[SITE]) {
  throw new Error(`RHEMA_SITE must be one of: ${Object.keys(SITES).join(', ')} (got "${SITE}")`);
}

const inputs = SITE === 'all'
  ? {
      index: resolve(__dirname, 'index.html'),
      app: resolve(__dirname, 'app.html'),
      admin: resolve(__dirname, 'admin.html'),
      architecture: resolve(__dirname, 'architecture.html'),
    }
  : { [SITE]: resolve(__dirname, SITES[SITE]) };

// A single-site build serves its page at "/" by also writing it as index.html.
function servePageAtRoot() {
  const page = SITE === 'all' ? null : SITES[SITE];
  let outDir = resolve(__dirname, 'dist');
  return {
    name: 'rhema-serve-page-at-root',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
    closeBundle() {
      if (page && page !== 'index.html') copyFileSync(resolve(outDir, page), resolve(outDir, 'index.html'));
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), servePageAtRoot(), ...(mode === 'phone' ? [basicSsl()] : [])],
  server: mode === 'phone' ? { host: '0.0.0.0', port: 5173, strictPort: true } : undefined,
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: { input: inputs },
  },
}));
