// Phase 0 checks: layout on desktop, emulated phones and tablets, back
// navigation, and console errors. Runs against a production build using the
// Chrome installed on this computer (no browser download).
//
//   npm run build && npm test
//
// Screenshots go to tests/output/ (git-ignored). Emulated iPhone sizes are a
// preliminary check only: they use Chrome, not Safari, and do not emulate the
// notch or home indicator. Real iPhone testing is still outstanding.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'tests', 'output');
fs.mkdirSync(out, { recursive: true });
const PORT = 4179, BASE = `http://127.0.0.1:${PORT}`;

const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const DEVICES = {
  desktop: { viewport: { width: 1440, height: 900 } },
  android: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, userAgent: ANDROID_UA },
  androidSmall: { viewport: { width: 360, height: 640 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: ANDROID_UA },
  androidLandscape: { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, userAgent: ANDROID_UA },
  iphone: { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: IPHONE_UA },
  tablet: { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: ANDROID_UA },
};

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };

const server = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: root, stdio: 'pipe' });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('preview server did not start')), 20000);
  server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) { clearTimeout(t); res(); } });
});

const browser = await chromium.launch({ channel: 'chrome', headless: true });
let noSupabase = null; // a second browser for the offline test (see open)
try {
  // Tests never create users or data in the real Supabase project: every request
  // goes to a stand-in, except the read-only health check (to prove the real
  // project is reachable).
  const envFile = path.join(root, '.env.local');
  const envUrl = fs.existsSync(envFile) && (fs.readFileSync(envFile, 'utf8').match(/^VITE_SUPABASE_URL=(\S+)/m) || [])[1];
  const supabaseUrl = envUrl ? envUrl.replace(/\/+$/, '') : null;
  const { installStandIn, runAuthFlow } = await import('./auth-flow.mjs');

  async function open(device, url, { standIn = true } = {}) {
    // The offline test runs without the stand-in, because intercepting requests
    // stops the service worker from answering the page (real phones never
    // intercept). Its browser cannot reach Supabase at all, so no account is made.
    if (!standIn && !noSupabase) noSupabase = await chromium.launch({ channel: 'chrome', headless: true,
      args: supabaseUrl ? ['--host-resolver-rules=MAP ' + new URL(supabaseUrl).hostname + ' ~NOTFOUND'] : [] });
    const ctx = await (standIn ? browser : noSupabase).newContext(DEVICES[device]);
    const page = await ctx.newPage();
    if (supabaseUrl && standIn) await installStandIn(page, supabaseUrl, { liveHealth: true });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)/.test(m.text())) errors.push(m.text()); });
    await page.goto(BASE + url, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600); // splash screen
    return { ctx, page, errors };
  }
  const shot = (page, name) => page.screenshot({ path: path.join(out, name + '.png') });
  const overflowX = (page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const tabbar = (page) => page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="Main"]'); if (!nav) return null;
    const r = nav.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, width: r.width };
  });
  const homeTopPadding = (page) => page.evaluate(() => { const m = document.querySelector('main'); return m ? parseFloat(getComputedStyle(m).paddingTop) : null; });

  // 1. Desktop: framed view, unchanged from the approved design.
  {
    const { ctx, page, errors } = await open('desktop', '/app.html');
    check('desktop: framed device view', await page.locator('.stage__device').count() === 1);
    check('desktop: home header keeps design spacing (64px)', (await homeTopPadding(page)) === 64, `got ${await homeTopPadding(page)}`);
    const nav = await tabbar(page);
    check('desktop: tab bar present', !!nav);
    await shot(page, 'app-desktop');
    check('desktop: no errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // 2. Phones: fluid, full width, tab bar at the bottom edge, no sideways scroll.
  for (const device of ['android', 'androidSmall', 'iphone']) {
    const { ctx, page, errors } = await open(device, '/app.html');
    const vp = DEVICES[device].viewport;
    check(`${device}: fluid view`, await page.locator('.fluid').count() === 1);
    const screen = await page.evaluate(() => { const r = document.querySelector('[data-screen]').getBoundingClientRect(); return { w: r.width, h: r.height }; });
    check(`${device}: screen fills the viewport`, Math.abs(screen.w - vp.width) < 1 && Math.abs(screen.h - vp.height) < 1, `${screen.w}×${screen.h}`);
    const nav = await tabbar(page);
    check(`${device}: tab bar sits on the bottom edge`, nav && Math.abs(nav.bottom - vp.height) < 1, nav ? `bottom ${nav.bottom}` : 'missing');
    check(`${device}: header uses safe-area spacing (36px with no notch)`, (await homeTopPadding(page)) === 36, `got ${await homeTopPadding(page)}`);
    check(`${device}: no sideways scrolling`, !(await overflowX(page)));
    await shot(page, `app-${device}-home`);

    // Back navigation: open the Bible tab, then press Back.
    await page.locator('nav[aria-label="Main"] button', { hasText: 'Bible' }).click();
    await page.waitForTimeout(500);
    await shot(page, `app-${device}-bible`);
    const onBible = await page.locator('[data-reader]').count();
    await page.goBack();
    await page.waitForTimeout(500);
    const stillHere = page.url().endsWith('/app.html');
    const backHome = await page.locator('main').first().isVisible().catch(() => false);
    check(`${device}: Back closes the Bible tab and stays in the app`, onBible > 0 && stillHere && backHome, `url ${page.url()}`);
    check(`${device}: no errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // 3. Back closes a sheet before leaving the tab (Bible → translations sheet).
  {
    const { ctx, page } = await open('android', '/app.html');
    await page.locator('nav[aria-label="Main"] button', { hasText: 'Bible' }).click();
    await page.waitForTimeout(400);
    const trBtn = page.locator('button[aria-label*="ranslation"]').first();
    if (await trBtn.count()) {
      await trBtn.click(); await page.waitForTimeout(400);
      const sheetOpen = await page.locator('section[aria-label="Translations"]').count();
      await page.goBack(); await page.waitForTimeout(400);
      const sheetClosed = (await page.locator('section[aria-label="Translations"]').count()) === 0;
      const readerStill = (await page.locator('[data-reader]').count()) > 0;
      check('android: Back closes an open sheet first', sheetOpen > 0 && sheetClosed && readerStill);
    } else {
      check('android: Back closes an open sheet first', false, 'translation button not found');
    }
    await ctx.close();
  }

  // 4. Landscape phone and tablet: centred phone-width column.
  for (const device of ['androidLandscape', 'tablet']) {
    const { ctx, page, errors } = await open(device, '/app.html');
    const r = await page.evaluate(() => { const b = document.querySelector('[data-screen]').getBoundingClientRect(); return { w: b.width, left: b.left }; });
    const vp = DEVICES[device].viewport;
    check(`${device}: centred column (max 480px)`, r.w <= 480 && Math.abs(r.left - (vp.width - r.w) / 2) < 2, `${r.w}px at ${r.left}`);
    check(`${device}: no sideways scrolling`, !(await overflowX(page)));
    await shot(page, `app-${device}`);
    check(`${device}: no errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // 5. Text fields are at least 16px (iPhone zooms into smaller ones).
  {
    const src = fs.readFileSync(path.join(root, 'design', 'Main.dc.html'), 'utf8');
    const small = [...src.matchAll(/<(input|textarea|select)\b[^>]*?font-size: (\d+)px/g)].filter((m) => +m[2] < 16 && !/type="(checkbox|range|file)"/.test(m[0]));
    check('text fields are 16px or larger', small.length === 0, small.map((m) => m[0].slice(0, 60)).join(' | '));
  }

  // 6. Admin dashboard at desktop, tablet and phone widths.
  for (const device of ['desktop', 'tablet', 'android']) {
    const { ctx, page, errors } = await open(device, '/admin.html');
    check(`admin ${device}: page has no sideways scrolling`, !(await overflowX(page)));
    await page.screenshot({ path: path.join(out, `admin-${device}.png`), fullPage: false });
    check(`admin ${device}: no errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // 6b. Installable app: Chrome accepts it as installable, the icons load, and
  // after one visit it opens and shows the Bible with no connection.
  {
    const { ctx, page, errors } = await open('android', '/app.html', { standIn: false });
    await page.waitForFunction(() => document.documentElement.dataset.sw === 'ready', null, { timeout: 15000 }).catch(() => {});
    check('install: offline support is active', (await page.evaluate(() => document.documentElement.dataset.sw)) === 'ready');
    const cdp = await ctx.newCDPSession(page);
    const inst = await cdp.send('Page.getInstallabilityErrors').catch((e) => ({ installabilityErrors: [{ errorId: String(e.message) }] }));
    // Test browsers run in private mode, where Chrome never offers installation; every other requirement must pass.
    const instErr = inst.installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito');
    check('install: Chrome accepts RHEMA as an installable app', instErr.length === 0, instErr.join(', '));
    const man = await page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
    check('install: manifest names the app RHEMA and opens full-screen', man.name === 'RHEMA' && man.display === 'standalone');
    const icons = await page.evaluate(async (list) => Promise.all(list.map((i) => new Promise((res) => { const im = new Image(); im.onload = () => res(im.naturalWidth + 'x' + im.naturalHeight === i.sizes); im.onerror = () => res(false); im.src = i.src; }))), man.icons);
    check('install: every icon loads at its stated size', icons.every(Boolean), JSON.stringify(icons));
    check('install: iPhone home-screen icon is set', await page.evaluate(async () => { const l = document.querySelector('link[rel="apple-touch-icon"]'); return !!l && (await fetch(l.href)).ok; }));

    // Give the Bible text a moment to be stored (it loads before offline support starts).
    await page.waitForFunction(async () => (await (await caches.open('rhema-bibles-v1')).keys()).length > 0, null, { timeout: 15000, polling: 500 }).catch(() => {});
    await ctx.setOffline(true);
    await page.reload({ waitUntil: 'load' }).catch(() => {});
    await page.waitForTimeout(2500);
    check('offline: RHEMA opens with no connection', (await page.locator('nav[aria-label="Main"]').count()) === 1);
    await page.locator('nav[aria-label="Main"] button', { hasText: 'Bible' }).click();
    await page.waitForTimeout(800);
    const verse = await page.locator('text=There was a man of the Pharisees').count();
    check('offline: the Bible opened before can be read offline', verse > 0);
    await shot(page, 'offline-bible');
    // Badges were never opened online in this visit: their medals must still show.
    await page.locator('nav[aria-label="Main"] button', { hasText: 'Profile' }).click();
    await page.waitForTimeout(1200);
    const medals = await page.evaluate(async () => {
      const imgs = [...document.querySelectorAll('img')].filter((i) => (i.getAttribute('src') || '').startsWith('/medals/'));
      await Promise.all(imgs.map((i) => i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })));
      return { n: imgs.length, broken: imgs.filter((i) => !i.naturalWidth).map((i) => i.getAttribute('src')) };
    });
    check('offline: badge medals show with no connection', medals.n > 0 && medals.broken.length === 0, JSON.stringify(medals));
    await shot(page, 'offline-badges');
    await ctx.setOffline(false);

    // Quiet updates: publish a "new version" while the app is open (same file
    // size, a different version id), then check the app moves to it by itself
    // at a safe moment, staying on the same screen.
    const swFile = path.join(root, 'dist', 'sw.js'), swOrig = fs.readFileSync(swFile, 'utf8');
    try {
      const m = swOrig.match(/const BUILD = "([^"]+)"/);
      const flip = m[1].slice(0, -1) + (m[1].slice(-1) === 'x' ? 'y' : 'x');
      fs.writeFileSync(swFile, swOrig.replace(m[0], `const BUILD = "${flip}"`));
      await page.evaluate(() => { window.__oldPage = true; });
      const hide = (on) => page.evaluate((on) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (on ? 'hidden' : 'visible') }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => on }); document.dispatchEvent(new Event('visibilitychange')); }, on);
      await page.evaluate(() => window.dispatchEvent(new Event('online'))); // the connection is back: look for a new version
      const gotNew = await page.waitForFunction((v) => navigator.serviceWorker.controller && caches.has('rhema-shell-' + v), flip, { timeout: 30000, polling: 300 }).then(() => true).catch(() => false);
      check('update: a new version downloads in the background', gotNew);
      check('update: the app does not reload while it is being used', await page.evaluate(() => window.__oldPage === true));
      // Typing in a field: hiding the app must not reload it yet.
      await page.evaluate(() => { const i = document.createElement('input'); i.id = '__t'; document.body.appendChild(i); i.focus(); });
      await hide(true);
      await page.waitForTimeout(1500);
      check('update: no reload while the reader is typing', await page.evaluate(() => window.__oldPage === true).catch(() => false));
      await page.evaluate(() => { document.getElementById('__t').remove(); });
      // Coming back into view (not typing any more), or put away again: it reloads into the new version.
      const reloaded = page.waitForEvent('load', { timeout: 15000 }).then(() => true).catch(() => false);
      await hide(false).catch(() => {});
      await page.waitForTimeout(500);
      await hide(true).catch(() => {});
      check('update: at the next safe moment the app reloads into the new version', await reloaded);
      await page.waitForTimeout(1800);
      check('update: it comes back on the same screen (Profile)', (await page.evaluate(() => window.__oldPage)) === undefined && (await page.locator('nav[aria-label="Main"] button[aria-current="page"], nav[aria-label="Main"] button[aria-current="true"]', { hasText: 'Profile' }).count()) === 1);
      await page.waitForTimeout(2000);
      check('update: it reloads only once', await page.evaluate(() => { window.__newPage = true; return true; }) && (await page.waitForTimeout(1500), await page.evaluate(() => window.__newPage === true)));
    } finally {
      fs.writeFileSync(swFile, swOrig);
    }
    check('install: no page errors', errors.filter((e) => !/Failed to fetch|ERR_INTERNET_DISCONNECTED|net::/.test(e)).length === 0, errors.join(' | '));
    await ctx.close();

    const a = await open('desktop', '/admin.html');
    await a.page.waitForTimeout(1500);
    check('install: the admin site does not install offline support', !(await a.page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration()))));
    await a.ctx.close();
  }

  // 6c. Install option on Profile (approved designs A and B).
  {
    const toProfile = async (page) => { await page.locator('nav[aria-label="Main"] button', { hasText: 'Profile' }).click(); await page.waitForTimeout(400); };
    const row = (page) => page.locator('button', { hasText: 'Install RHEMA' });

    // Android: the browser offers installation; the row opens its dialog.
    {
      const { ctx, page, errors } = await open('android', '/app.html');
      await page.evaluate(() => {
        const e = new Event('beforeinstallprompt');
        e.prompt = () => { window.__installPrompted = true; };
        e.userChoice = Promise.resolve({ outcome: 'accepted' });
        window.dispatchEvent(e);
      });
      await toProfile(page);
      check('install row: shown on Android when the browser offers installation', (await row(page).count()) === 1);
      await row(page).scrollIntoViewIfNeeded();
      await shot(page, 'install-row-android');
      await row(page).click();
      await page.waitForTimeout(500);
      check('install row: Android opens the browser\'s install dialog', await page.evaluate(() => window.__installPrompted === true));
      check('install row: a confirmation shows after accepting', (await page.locator('text=being added to your home screen').count()) === 1);
      check('install row: Android: no page errors', errors.length === 0, errors.join(' | '));
      await ctx.close();
    }
    // Android without an offer from the browser (not supported, or already installed): no row.
    {
      const { ctx, page } = await open('android', '/app.html');
      await toProfile(page);
      check('install row: hidden when the browser can\'t install', (await row(page).count()) === 0);
      await ctx.close();
    }
    // iPhone: the row opens the Add to Home Screen steps.
    {
      const { ctx, page, errors } = await open('iphone', '/app.html');
      await toProfile(page);
      check('install row: shown on iPhone', (await row(page).count()) === 1);
      await row(page).click();
      await page.waitForTimeout(400);
      const sheet = page.locator('section[aria-label="Add RHEMA to your home screen"]');
      check('install row: iPhone shows the three Add to Home Screen steps', (await sheet.count()) === 1 && (await sheet.locator('text=Choose Add to Home Screen').count()) === 1 && (await sheet.locator('text=Tap Add').count()) === 1);
      check('install sheet: fits on screen', await sheet.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight + 1; }));
      await shot(page, 'install-sheet-iphone');
      await sheet.locator('button', { hasText: 'Got it' }).click();
      await page.waitForTimeout(300);
      check('install sheet: Got it closes it', (await sheet.count()) === 0);
      check('install row: iPhone: no page errors', errors.length === 0, errors.join(' | '));
      await ctx.close();
    }
    // iPhone, opened from the home screen (already installed): no row.
    {
      const ctx = await browser.newContext(DEVICES.iphone);
      await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true }));
      const page = await ctx.newPage();
      if (supabaseUrl) await installStandIn(page, supabaseUrl, { liveHealth: true });
      await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
      await page.waitForTimeout(1600);
      await toProfile(page);
      check('install row: hidden once RHEMA is installed', (await row(page).count()) === 0);
      await ctx.close();
    }
  }

  // 6c2. Content published from the Admin reaches the app, and stays offline.
  if (supabaseUrl) {
    const { ctx, page, errors } = await open('android', '/app.html');
    // The verse text needs the Bible translation, which can take a moment to load.
    await page.waitForFunction(() => /For God so loved the world/.test(document.body.innerText), null, { timeout: 10000 }).catch(() => {});
    const home = await page.locator('main, body').first().innerText();
    check('content: Home shows today’s Verse of the Day from the Admin', /John 3:16/.test(home) && /For God so loved the world/.test(home), home.slice(0, 200));
    check('content: a teaching published from the Admin appears in the app', (await page.locator('text=Stand-in teaching').count()) >= 1);
    check('content: the built-in devotionals still show', (await page.locator('text=Light for the Next Step').count()) + (await page.locator('text=Rest for the Weary').count()) + (await page.locator('text=Strength in Waiting').count()) >= 1);
    const kept = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('rhema-content-v1')).items.length; } catch (e) { return 0; } });
    check('content: a copy is kept on the device for offline use', kept > 30, String(kept));
    await shot(page, 'content-home');
    check('content: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // 6d. One site: the landing page at "/", the app at "/app", offline support
  // only for the app (scope "/app"), never for the landing page.
  {
    const { ctx, page, errors } = await open('android', '/');
    check('site: "/" is the landing page', /Scripture, prayer and study/.test(await page.title()) && (await page.locator('[data-screen]').count()) === 0);
    const hrefs = await page.locator('a', { hasText: 'Open RHEMA' }).evaluateAll((as) => as.map((a) => a.getAttribute('href')));
    check('site: every "Open RHEMA" button goes to /app', hrefs.length >= 2 && hrefs.every((h) => h === '/app'), hrefs.join(', '));
    check('site: the landing page has a Back to top button', (await page.locator('a[href="#top"]', { hasText: 'Back to top' }).count()) === 1);
    check('site: the landing page registers no service worker', (await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)) === 0);
    await page.locator('a', { hasText: 'Open RHEMA' }).first().click();
    await page.waitForSelector('[data-screen]', { timeout: 15000 }).catch(() => {});
    check('site: "Open RHEMA" opens the app at /app', new URL(page.url()).pathname === '/app' && (await page.locator('[data-screen]').count()) === 1);
    await page.waitForFunction(() => document.documentElement.dataset.sw === 'ready', null, { timeout: 15000 }).catch(() => {});
    const scopes = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => new URL(r.scope).pathname));
    check('site: offline support covers only the app (/app)', scopes.length === 1 && scopes[0] === '/app', scopes.join(', '));
    const man = await page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
    check('site: the installed app opens at /app', man.scope === '/app' && man.start_url.startsWith('/app'));
    check('site: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // 7. Backend: with .env.local the app must reach Supabase (read-only health
  // check); without it the app must still run on its simulated data.
  {
    const configured = fs.existsSync(path.join(root, '.env.local'));
    for (const url of ['/app.html', '/admin.html']) {
      const { ctx, page, errors } = await open('android', url);
      await page.waitForFunction(() => document.documentElement.dataset.backend && document.documentElement.dataset.backend !== 'checking', null, { timeout: 15000 }).catch(() => {});
      const state = await page.evaluate(() => document.documentElement.dataset.backend);
      const expected = configured ? 'connected' : 'not-configured';
      check(`${url}: backend ${expected}`, state === expected, `got ${state}`);
      const html = await page.content();
      check(`${url}: no keys written into the page`, !/sb_publishable_|sb_secret_/.test(html));
      check(`${url}: app still runs on its own data, no errors`, errors.length === 0, errors.join(' | '));
      await ctx.close();
    }
  }
  // 7b. One guest per browser, even if the layout switches (framed ↔ full
  // screen) while the first guest sign-in is still in progress; and a layout
  // switch keeps the app's state (an open sheet stays open).
  if (supabaseUrl) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const st = await installStandIn(page, supabaseUrl, { anonDelayMs: 1500 });
    await page.goto(BASE + '/app.html');
    await page.waitForTimeout(300);
    await page.setViewportSize({ width: 420, height: 860 }); // crosses into full-screen mid sign-in
    await page.waitForTimeout(300);
    await page.setViewportSize({ width: 1280, height: 900 }); // and back
    await page.waitForTimeout(2600);
    check('one guest account even when the layout switches during sign-in', st.anonSignups === 1, `${st.anonSignups} created`);
    await page.reload();
    await page.waitForTimeout(1800);
    check('refreshing keeps the same guest (no new account)', st.anonSignups === 1, `${st.anonSignups} created`);
    await page.locator('nav[aria-label="Main"] button', { hasText: 'Bible' }).click();
    await page.waitForTimeout(300);
    await page.locator('button[aria-label*="ranslation"]').first().click();
    await page.waitForTimeout(300);
    await page.setViewportSize({ width: 420, height: 860 });
    await page.waitForTimeout(400);
    check('an open sheet stays open when the layout switches', (await page.locator('section[aria-label="Translations"]').count()) === 1);
    await ctx.close();
  }

  // 7c. Low-end phone efficiency, counted rather than timed (timings vary):
  // no app redraw when the phone's viewport reports an unchanged size, and
  // one storage save after a burst of taps instead of one per tap.
  {
    const ctx = await browser.newContext(DEVICES.android);
    await ctx.addInitScript(() => {
      window.__commits = 0; window.__saves = 0;
      window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, renderers: new Map(), inject() { return 1; }, onCommitFiberRoot() { window.__commits++; }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, checkDCE() {} };
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { if (k === 'rhema-proto-v1') window.__saves++; return set.call(this, k, v); };
    });
    const page = await ctx.newPage();
    if (supabaseUrl) await installStandIn(page, supabaseUrl);
    await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
    // Let start-up finish: the splash screen sets a flag 6 s after launch (a real update).
    await page.waitForTimeout(6500);
    // On Profile: nothing there changes by itself (Home's carousel advances every 6 s).
    await page.locator('nav[aria-label="Main"] button', { hasText: 'Profile' }).click();
    await page.waitForTimeout(800);
    const redraws = await page.evaluate(async () => {
      const start = window.__commits;
      for (let i = 0; i < 20; i++) { window.visualViewport.dispatchEvent(new Event('scroll')); window.dispatchEvent(new Event('resize')); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }
      return window.__commits - start;
    });
    check('no app redraws when the phone reports an unchanged screen size', redraws === 0, `${redraws} redraws for 20 events`);
    const saves = await page.evaluate(async () => {
      const start = window.__saves;
      // Ends on Profile: Home's carousel advances every 6 s, a real change that is (rightly) saved.
      for (const l of ['Bible', 'Discover', 'Library', 'Profile']) { [...document.querySelectorAll('nav[aria-label="Main"] button')].find((b) => b.textContent.includes(l)).click(); await new Promise((r) => setTimeout(r, 60)); }
      await new Promise((r) => setTimeout(r, 900));
      return window.__saves - start;
    });
    check('quick tab switching saves to storage once, not on every tap', saves === 1, `${saves} saves for 4 taps`);
    const savedTab = await page.evaluate(() => JSON.parse(localStorage.getItem('rhema-proto-v1') || '{}').tr);
    check('the saved state is still written (nothing lost)', !!savedTab);
    await ctx.close();
  }

  // 7d. "Choose a password": an account confirmed through the email link has
  // no password; the app asks for one, saves it, and does not ask again.
  if (supabaseUrl) {
    const ctx = await browser.newContext(DEVICES.android);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const st = await installStandIn(page, supabaseUrl);
    const user = { id: '0b0b0b0b-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'linkonly@example.com', email_confirmed_at: new Date().toISOString(), is_anonymous: false, has_password: false, user_metadata: {}, app_metadata: { provider: 'email' }, created_at: new Date().toISOString() };
    await st.signInAs(user);
    await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
    await page.waitForTimeout(4500);
    const sheet = page.locator('form[aria-label="Choose a password"]');
    check('choose-password: asked when a registered account has no password', (await sheet.count()) === 1);
    check('choose-password: only the password field is shown', (await sheet.locator('input').count()) === 1 && (await sheet.locator('label', { hasText: 'Password' }).count()) === 1);
    await page.screenshot({ path: path.join(out, 'auth-choose-password.png') });
    await sheet.locator('button[type="submit"]').click();
    await page.waitForTimeout(400);
    check('choose-password: too-short password is refused with a message', (await page.locator('[role="alert"]', { hasText: 'at least 8 characters' }).count()) === 1 && !st.log.some((r) => r.path === '/auth/v1/user' && r.method === 'PUT'));
    await sheet.locator('label', { hasText: 'Password' }).locator('input').fill('a-good-password-1');
    await sheet.locator('button[type="submit"]').click();
    await page.waitForTimeout(900);
    const put = st.log.filter((r) => r.path === '/auth/v1/user' && r.method === 'PUT');
    check('choose-password: the password is saved to the account', put.length === 1 && put[0].body.password === 'a-good-password-1' && st.users.get(user.id).has_password === true);
    check('choose-password: the sheet closes after saving', (await sheet.count()) === 0);
    await page.reload();
    await page.waitForTimeout(4500);
    check('choose-password: not asked again once a password exists', (await page.locator('form[aria-label="Choose a password"]').count()) === 0);
    check('choose-password: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  // Guests are never asked to choose a password.
  if (supabaseUrl) {
    const ctx = await browser.newContext(DEVICES.android);
    const page = await ctx.newPage();
    await installStandIn(page, supabaseUrl);
    await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
    await page.waitForTimeout(4500);
    check('choose-password: guests are not asked', (await page.locator('form[aria-label="Choose a password"]').count()) === 0);
    await ctx.close();
  }

  // 7e. Sign-up confirmed through the emailed LINK (Supabase's standard email has no code).
  if (supabaseUrl) {
    const ctx = await browser.newContext(DEVICES.android);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const st = await installStandIn(page, supabaseUrl);
    await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    const guestId = st.current.id;
    await page.locator('nav[aria-label="Main"] button', { hasText: 'Profile' }).click();
    await page.waitForTimeout(300);
    await page.locator('button', { hasText: 'Create account' }).first().click();
    await page.waitForTimeout(300);
    const f = page.locator('form[aria-label="Create your account"]');
    await f.locator('label', { hasText: 'Name' }).locator('input').fill('Ruth');
    await f.locator('label', { hasText: 'Email' }).locator('input').fill('ruth@example.com');
    await f.locator('label', { hasText: 'Password' }).locator('input').fill('ruth-password-7');
    await f.locator('button[type="submit"]').click();
    await page.waitForTimeout(600);
    const wait = page.locator('form[aria-label="Check your email"]');
    check('link: the waiting step asks to tap the link in the email', (await wait.count()) === 1 && (await page.locator('text=tap the link').count()) > 0);
    await page.screenshot({ path: path.join(out, 'auth-check-email.png') });
    await wait.locator('button[type="submit"]').click();
    await page.waitForTimeout(800);
    check('link: "Continue" before tapping the link says it is not confirmed yet', (await page.locator('[role="alert"]', { hasText: 'Not confirmed yet' }).count()) === 1);
    st.confirmByLink();
    await page.waitForTimeout(6000);
    check('link: the waiting step closes by itself once the link is tapped', (await wait.count()) === 0);
    const u = st.users.get(guestId);
    check('link: same user id, now registered, with the password typed at sign-up', !!u && !u.is_anonymous && u.email === 'ruth@example.com' && u.has_password === true);
    await page.waitForTimeout(3500);
    check('link: not asked to choose a password again', (await page.locator('form[aria-label="Choose a password"]').count()) === 0);
    const acct = await page.evaluate(() => JSON.parse(localStorage.getItem('rhema-proto-v1') || '{}').acct || {});
    check('link: the Profile shows the signed-in account', acct.status === 'signed' && acct.email === 'ruth@example.com' && acct.name === 'Ruth');
    check('link: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // 7f. Admin sign-in gate (laptop size): nothing of the dashboard shows until
  // the Owner has signed in AND entered a two-step code.
  if (supabaseUrl) {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 820 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const st = await installStandIn(page, supabaseUrl, { accounts: {
      'owner@example.com': { password: 'owner-pass-1', role: 'owner' },
      'reader@example.com': { password: 'reader-pass-1', role: null },
    } });
    const dashboardShown = async () => (await page.locator('aside').count()) > 0;
    const signInForm = page.locator('form[aria-label="Sign in"]');
    const signIn = async (email, password) => {
      await signInForm.locator('label', { hasText: 'Email' }).locator('input').fill(email);
      await signInForm.locator('label', { hasText: 'Password' }).locator('input').fill(password);
      await signInForm.locator('button[type="submit"]').click();
      await page.waitForTimeout(900);
    };
    await page.goto(BASE + '/admin.html', { waitUntil: 'networkidle' });
    await page.waitForTimeout(800);
    check('admin: opens on the sign-in screen', (await signInForm.count()) === 1);
    check('admin: nothing of the dashboard shows before sign-in', !(await dashboardShown()));
    await page.screenshot({ path: path.join(out, 'admin-gate-signin.png') });

    await signIn('owner@example.com', 'wrong-password');
    check('admin: a wrong password shows a clear message', (await page.locator('[role="alert"]', { hasText: 'don’t match' }).count()) === 1 && !(await dashboardShown()));

    await signIn('reader@example.com', 'reader-pass-1');
    const noAccess = page.locator('section[aria-label="No admin access"]');
    check('admin: an ordinary account gets "No admin access"', (await noAccess.count()) === 1 && !(await dashboardShown()));
    check('admin: no user data requested for an ordinary account', !st.log.some((r) => r.path === '/rest/v1/rpc/admin_users_list'));
    await page.screenshot({ path: path.join(out, 'admin-gate-no-access.png') });
    await noAccess.locator('button', { hasText: 'Sign out' }).click();
    await page.waitForTimeout(600);
    check('admin: signing out returns to the sign-in screen', (await signInForm.count()) === 1);

    await signIn('owner@example.com', 'owner-pass-1');
    const setup = page.locator('form[aria-label="Set up two-step sign-in"]');
    await page.waitForTimeout(600);
    check('admin: the Owner must set up two-step sign-in first', (await setup.count()) === 1 && !(await dashboardShown()));
    check('admin: setup shows the QR code and the key to type', (await setup.locator('img[alt^="QR code"]').evaluate((i) => i.complete && i.naturalWidth > 0)) === true && (await setup.locator('text=JBSW Y3DP EHPK 3PXP').count()) === 1);
    await page.screenshot({ path: path.join(out, 'admin-gate-setup.png') });
    await setup.locator('input[aria-label="6-digit code"]').fill('000000');
    await setup.locator('button[type="submit"]').click();
    await page.waitForTimeout(800);
    check('admin: a wrong code is refused with a message', (await page.locator('[role="alert"]', { hasText: 'didn’t work' }).count()) === 1 && !(await dashboardShown()));
    await setup.locator('input[aria-label="6-digit code"]').fill('123456');
    await page.waitForTimeout(200);
    const boxText = await setup.locator('[aria-hidden="true"] span').allTextContents();
    check('admin: the six boxes show the digits typed', boxText.join('') === '123456');
    await setup.locator('button[type="submit"]').click();
    await page.waitForTimeout(1200);
    check('admin: with the right code the dashboard opens', await dashboardShown());

    await page.reload();
    await page.waitForTimeout(1500);
    check('admin: stays signed in after a reload (two-step session kept)', await dashboardShown());
    const keys = await page.evaluate(() => Object.keys(localStorage));
    check('admin: its sign-in is stored apart from the app\'s', keys.includes('rhema-admin-auth') && !keys.some((k) => k.startsWith('sb-') && k.endsWith('-auth-token')));
    check('admin: only one two-step setup was started', (st.enrolls || 0) === 1, `${st.enrolls} started`);

    // Stage 2: real accounts, no sample data, status changes, sign out.
    const aside = page.locator('aside');
    const main = page.locator('main');
    await page.waitForTimeout(400);
    check('admin live: no sample-data box or role preview', (await page.locator('text=Prototype · sample data').count()) === 0 && (await aside.locator('select').count()) === 0);
    check('admin live: sidebar shows the signed-in Owner', (await aside.locator('text=owner@example.com').count()) === 1 && (await aside.locator('button', { hasText: 'Sign out' }).count()) === 1);
    const kpiTotal = await main.locator('span', { hasText: /^Total users$/ }).locator('xpath=following-sibling::span[1]').textContent();
    check('admin live: Overview counts the real accounts', kpiTotal === '3', `got ${kpiTotal}`);
    check('admin live: Recently registered lists real accounts', (await main.locator('text=Ruth Reader').count()) >= 1 && (await main.locator('td', { hasText: /^Guest$/ }).count()) >= 1);
    await page.screenshot({ path: path.join(out, 'admin-live-overview.png') });

    await aside.locator('button', { hasText: 'Users' }).click();
    await page.waitForTimeout(300);
    check('admin live: Users says the data is live', (await main.locator('text=Live from Supabase').count()) === 1);
    check('admin live: Users lists every account', (await main.locator('tbody tr').count()) === 3);
    await main.locator('label', { hasText: 'Type' }).locator('select').selectOption('guest');
    await page.waitForTimeout(200);
    check('admin live: the Guests filter shows only guests', (await main.locator('tbody tr').count()) === 1 && (await main.locator('tbody', { hasText: 'Guest account' }).count()) === 1);
    await main.locator('label', { hasText: 'Type' }).locator('select').selectOption('all');
    await page.screenshot({ path: path.join(out, 'admin-live-users.png') });

    await main.locator('button[aria-label="Open Ruth Reader"]').click();
    await page.waitForTimeout(300);
    const ruth = st.dash[0];
    check('admin live: the profile shows the real account facts', (await main.locator(`text=${ruth.uid}`).count()) === 1 && (await main.locator('text=Android phone').count()) >= 1);
    check('admin live: untracked figures say so instead of sample numbers', (await main.locator('text=Not tracked yet').count()) >= 1 && (await main.locator('text=Chapters read').count()) === 0);
    await page.screenshot({ path: path.join(out, 'admin-live-profile.png') });
    await main.locator('button', { hasText: /^Suspend$/ }).click();
    await main.locator('label', { hasText: 'Reason' }).locator('input').fill('Test: spam reports');
    await main.locator('button', { hasText: 'Suspend account' }).click();
    await page.waitForTimeout(900);
    check('admin live: Suspend goes to the database with the reason', st.statusChanges.length === 1 && st.statusChanges[0].p_status === 'suspended' && st.statusChanges[0].p_reason === 'Test: spam reports' && st.statusChanges[0].p_user === ruth.uid);
    check('admin live: the profile then shows Suspended and Reactivate', (await main.locator('span', { hasText: /^Suspended$/ }).count()) >= 1 && (await main.locator('button', { hasText: /^Reactivate$/ }).count()) === 1);

    await aside.locator('button', { hasText: 'Engagement' }).click();
    await page.waitForTimeout(300);
    await page.waitForTimeout(600);
    { const txt = await main.innerText();
      check('admin live: Engagement shows the database totals', (await main.locator('text=No data yet').count()) === 0 && txt.includes('Chapters marked as read per day') && /Chapters marked read\s*7\b/.test(txt) && txt.includes('2 readers') && /Topic taps\s*5\b/.test(txt));
      check('admin live: Engagement charts use real topic and book names', txt.includes('Most-read books') && (await main.locator('text=John').count()) >= 1 && (await main.locator('text=Psalms').count()) >= 1); }
    // Screens with no backend yet say so instead of showing sample data.
    for (const [nav, title] of [['Recycle bin', 'The recycle bin isn’t connected yet']]) {
      await aside.locator('button', { hasText: nav }).click();
      await page.waitForTimeout(250);
      check(`admin live: ${nav} says "Not yet available"`, (await main.locator('text=Not yet available').count()) === 1 && (await main.locator(`text=${title}`).count()) === 1 && (await main.locator('table').count()) === 0);
    }
    await page.screenshot({ path: path.join(out, 'admin-live-soon.png') });

    // Content comes from the database; editing and Publish changes save it there.
    await aside.locator('button', { hasText: 'Content' }).click();
    await page.waitForTimeout(500);
    check('admin live: Content lists the database posts, drafts included', (await main.locator('text=Not yet available').count()) === 0 && (await main.locator('button', { hasText: 'Light for the Next Step' }).count()) === 1 && (await main.locator('button', { hasText: 'Stand-in teaching' }).count()) === 1);
    check('admin live: no Artwork tab or new categories until image storage exists', (await main.locator('[role="tab"]', { hasText: 'Artwork' }).count()) === 0 && (await main.locator('text=New category name').count()) === 0);
    await main.locator('button', { hasText: 'Light for the Next Step' }).click();
    await main.locator('label', { hasText: 'Title' }).locator('input').fill('Light for Today');
    await main.locator('button', { hasText: /^Done$/ }).click();
    await page.locator('button', { hasText: 'Publish changes' }).click();
    await page.waitForTimeout(1200);
    const saved = st.contentSaves.filter((x) => x.p_kind === 'post' && x.p_id === 'd1');
    check('admin live: Publish changes saves only what changed', st.contentSaves.length === 1 && saved.length === 1 && saved[0].p_data.title === 'Light for Today' && JSON.stringify(saved[0].p_data.ref) === '[18,119,105]' && saved[0].p_data.body.length === 2, JSON.stringify(st.contentSaves.map((x) => x.p_kind + ':' + x.p_id)));
    check('admin live: nothing is deleted by publishing an edit', st.contentDeletes.length === 0);
    await page.screenshot({ path: path.join(out, 'admin-live-content.png') });
    await aside.locator('button', { hasText: 'Activity log' }).click();
    await page.waitForTimeout(700);
    check('admin live: Activity log shows the database audit log', (await main.locator('text=Not yet available').count()) === 0 && (await main.locator('td', { hasText: 'Updated post' }).count()) === 1 && (await main.locator('td', { hasText: 'Suspended account' }).count()) >= 1 && (await main.locator('td', { hasText: 'Samuel Mensah' }).count()) >= 1);
    await page.screenshot({ path: path.join(out, 'admin-live-log.png') });

    await aside.locator('button', { hasText: 'Sign out' }).click();
    await page.waitForTimeout(800);
    check('admin live: Sign out returns to the sign-in screen', (await signInForm.count()) === 1 && !(await dashboardShown()));
    check('admin: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();

    // Signing in again later asks for the code, not setup.
    const ctx2 = await browser.newContext({ viewport: { width: 1366, height: 820 } });
    const page2 = await ctx2.newPage();
    const st2 = await installStandIn(page2, supabaseUrl, { accounts: { 'owner@example.com': { password: 'owner-pass-1', role: 'owner' } } });
    await page2.goto(BASE + '/admin.html', { waitUntil: 'networkidle' });
    await page2.waitForTimeout(600);
    const f2 = page2.locator('form[aria-label="Sign in"]');
    await f2.locator('label', { hasText: 'Email' }).locator('input').fill('owner@example.com');
    await f2.locator('label', { hasText: 'Password' }).locator('input').fill('owner-pass-1');
    await f2.locator('button[type="submit"]').click();
    await page2.waitForTimeout(900);
    // Simulate an Owner who already set up two-step sign-in before.
    const owner = [...st2.users.values()][0];
    owner.factors = [{ id: 'existing-factor', factor_type: 'totp', status: 'verified', friendly_name: 'RHEMA Admin' }];
    await page2.reload();
    await page2.waitForTimeout(1500);
    const verify = page2.locator('form[aria-label="Enter your code"]');
    check('admin: later sign-ins ask for the code (no setup)', (await verify.count()) === 1 && (await page2.locator('aside').count()) === 0);
    await page2.screenshot({ path: path.join(out, 'admin-gate-code.png') });
    await verify.locator('input[aria-label="6-digit code"]').fill('123456');
    await verify.locator('button[type="submit"]').click();
    await page2.waitForTimeout(1200);
    check('admin: the code opens the dashboard', (await page2.locator('aside').count()) > 0);
    await ctx2.close();
  }

  // 8. Account screens end to end, against a stand-in Supabase (needs .env.local
  // so the build knows the project URL to intercept; the real project is never called).
  {
    if (supabaseUrl) {
      await runAuthFlow({ browser, BASE, DEVICE: DEVICES.android, supabaseUrl, check, shot: (page, name) => page.screenshot({ path: path.join(out, name + '.png') }) });
    } else {
      console.log('SKIP  account flow tests (no .env.local)');
    }
  }
} finally {
  await browser.close();
  if (noSupabase) await noSupabase.close();
  server.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: tests/output/`);
process.exit(failed.length ? 1 : 0);
