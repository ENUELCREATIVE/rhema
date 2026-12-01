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
try {
  async function open(device, url) {
    const ctx = await browser.newContext(DEVICES[device]);
    const page = await ctx.newPage();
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
} finally {
  await browser.close();
  server.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: tests/output/`);
process.exit(failed.length ? 1 : 0);
