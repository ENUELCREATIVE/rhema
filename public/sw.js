// RHEMA service worker: lets the installed app open and read without a connection.
//
// What it keeps on the device:
//   - the app page and its code (so RHEMA opens offline)
//   - the fonts
//   - the badge medals and brand images (so badges show offline)
//   - each Bible translation once it has been opened (offline reading)
// What it never touches: anything sent to Supabase (accounts, sync, admin).
// Only the RHEMA app registers it, for /app and /app.html (scope "/app"):
// the landing page at "/" and the admin are never handled.
//
// The build replaces __RHEMA_BUILD__ and __RHEMA_PRECACHE__ (see vite.config.js),
// so every release is a new version: it takes over on the next launch and
// clears what the previous version stored, except the Bible text.

const BUILD = '__RHEMA_BUILD__';
const PRECACHE = __RHEMA_PRECACHE__;
const SHELL = 'rhema-shell-' + BUILD;   // page, code, icons: one set per release
const FONTS = 'rhema-fonts-v1';          // Google Fonts files
const BIBLES = 'rhema-bibles-v1';        // translations opened (kept across releases)
const KEEP = [SHELL, FONTS, BIBLES];
const APP_PAGE = '/app.html';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // One missing file must not stop the install; the rest are cached when used.
    await Promise.all(PRECACHE.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('rhema-') && !KEEP.includes(key)) await caches.delete(key);
    await self.clients.claim();
  })());
});

// Keep a copy of a good response, without delaying the page.
async function put(cacheName, request, response) {
  if (response && (response.ok || response.type === 'opaque')) {
    const cache = await caches.open(cacheName);
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Fonts: use the stored copy, refresh it in the background.
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith((async () => {
      const hit = await caches.match(req, { cacheName: FONTS, ignoreVary: true });
      const fresh = fetch(req).then((r) => put(FONTS, req, r)).catch(() => null);
      return hit || (await fresh) || Response.error();
    })());
    return;
  }

  if (url.origin !== self.location.origin) return; // Supabase and anything else: straight to the network

  // Opening the app: the newest page when online, the stored one when offline.
  if (req.mode === 'navigate') {
    // The app's addresses: /app (Vercel rewrite) and /app.html.
    if (url.pathname !== APP_PAGE && url.pathname !== '/app' && url.pathname !== '/app/') return;
    event.respondWith((async () => {
      try {
        return await put(SHELL, url.pathname, await fetch(req));
      } catch {
        return (await caches.match(url.pathname, { cacheName: SHELL, ignoreVary: true })) || (await caches.match(APP_PAGE, { cacheName: SHELL, ignoreVary: true })) || Response.error();
      }
    })());
    return;
  }

  // Bible text: stored the first time it is opened, refreshed in the background.
  if (url.pathname.startsWith('/bibles/')) {
    event.respondWith((async () => {
      const hit = await caches.match(req, { cacheName: BIBLES, ignoreVary: true });
      const fresh = fetch(req).then((r) => put(BIBLES, req, r)).catch(() => null);
      if (hit) { event.waitUntil(fresh); return hit; }
      return (await fresh) || Response.error();
    })());
    return;
  }

  // Code, styles, icons, brand images: these never change under the same name.
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/') || url.pathname.startsWith('/brand/') || url.pathname.startsWith('/medals/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith((async () => {
      const hit = await caches.match(req, { cacheName: SHELL, ignoreVary: true });
      if (hit) return hit;
      return put(SHELL, req, await fetch(req));
    })());
  }
});
