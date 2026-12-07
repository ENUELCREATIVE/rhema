import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { resolve } from 'node:path';
import { copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';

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

// Installable app: give public/sw.js this release's version and the list of
// files the app needs to open offline. Builds without the app (admin, website)
// get no service worker or manifest at all.
function installableApp() {
  let outDir = resolve(__dirname, 'dist');
  return {
    name: 'rhema-installable-app',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
    closeBundle() {
      const sw = resolve(outDir, 'sw.js');
      if (SITE !== 'all' && SITE !== 'app') {
        for (const f of ['sw.js', 'manifest.webmanifest']) rmSync(resolve(outDir, f), { force: true });
        // Bible texts are only for the app. The website keeps the icons for its
        // favicon; the admin needs none.
        rmSync(resolve(outDir, 'bibles'), { recursive: true, force: true });
        if (SITE !== 'site') rmSync(resolve(outDir, 'icons'), { recursive: true, force: true });
        return;
      }
      const html = readFileSync(resolve(outDir, 'app.html'), 'utf8');
      const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
      const precache = ['/app.html', ...assets, '/manifest.webmanifest', '/icons/icon-192.png', '/icons/apple-touch-icon.png', '/brand/rhema-mark-ink.png', '/brand/rhema-mark-light.png'];
      const build = createHash('sha256').update(html).digest('hex').slice(0, 12);
      const src = readFileSync(sw, 'utf8')
        .replace("const BUILD = '__RHEMA_BUILD__';", `const BUILD = ${JSON.stringify(build)};`)
        .replace('const PRECACHE = __RHEMA_PRECACHE__;', `const PRECACHE = ${JSON.stringify(precache)};`);
      if (/const (BUILD|PRECACHE) = '?__RHEMA_/.test(src)) throw new Error('sw.js: version or file list not filled in');
      writeFileSync(sw, src);
    },
  };
}

// Where the website's "Open RHEMA" buttons go. The website is its own Vercel
// project, so it links to the app's address; set VITE_APP_URL there once the
// app has its own domain. Builds that include the app link to /app.html.
const APP_URL = process.env.VITE_APP_URL || (SITE === 'site' ? 'https://rhema-jade.vercel.app/' : '/app.html');

export default defineConfig(({ mode }) => ({
  define: { 'import.meta.env.VITE_APP_URL': JSON.stringify(APP_URL) },
  plugins: [react(), servePageAtRoot(), installableApp(), ...(mode === 'phone' ? [basicSsl()] : [])],
  server: mode === 'phone' ? { host: '0.0.0.0', port: 5173, strictPort: true } : undefined,
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: { input: inputs },
  },
}));
