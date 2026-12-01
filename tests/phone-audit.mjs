// Phone layout audit: opens each main screen at several real phone sizes
// (Android Chrome emulation) and reports anything cut off at the screen edge,
// sideways page scrolling, and tap targets smaller than 40 px.
// Run: npm run build && npm run audit:phones
// Uses a stand-in Supabase (no real accounts are created).
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { installStandIn } from './auth-flow.mjs';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'tests', 'output', 'phones');
fs.mkdirSync(out, { recursive: true });
const PORT = 4181, BASE = `http://127.0.0.1:${PORT}`;
const envFile = path.join(root, '.env.local');
const supabaseUrl = fs.existsSync(envFile) ? ((fs.readFileSync(envFile, 'utf8').match(/^VITE_SUPABASE_URL=(\S+)/m) || [])[1] || '').replace(/\/+$/, '') : '';

const UA = 'Mozilla/5.0 (Linux; Android 13; Infinix X6528) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
export const PHONES = {
  'infinix-hot-40i': { width: 360, height: 800, dpr: 2 },
  'small-320': { width: 320, height: 640, dpr: 2 },
  'compact-360x640': { width: 360, height: 640, dpr: 2 },
  'mid-393': { width: 393, height: 873, dpr: 2.75 },
  'large-412': { width: 412, height: 915, dpr: 2.625 },
  'xl-430': { width: 430, height: 932, dpr: 3 },
  'infinix-landscape': { width: 800, height: 360, dpr: 2 },
};

// Screens reached by tapping the bottom tabs, plus two overlays.
const SCREENS = [
  { name: 'home', go: async () => {} },
  { name: 'bible', go: async (p) => tab(p, 'Bible') },
  { name: 'discover', go: async (p) => tab(p, 'Discover') },
  { name: 'library', go: async (p) => tab(p, 'Library') },
  { name: 'profile', go: async (p) => tab(p, 'Profile') },
  { name: 'rabbi', go: async (p) => { await tab(p, 'Home'); await p.locator('button[aria-label="Ask Rabbi"]').first().click(); } },
  { name: 'create-account', go: async (p) => { await tab(p, 'Profile'); await p.locator('button', { hasText: 'Create account' }).first().click(); } },
];
async function tab(page, label) { await page.locator('nav[aria-label="Main"] button', { hasText: label }).click(); }

// Elements whose box sticks out past the screen, ignoring those inside a
// horizontal scroller (carousels and chip rails scroll sideways on purpose).
const AUDIT = () => {
  const scr = document.querySelector('[data-screen]').getBoundingClientRect();
  const issues = { overflow: [], smallTargets: [] };
  const inHScroll = (el) => { for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) { const cs = getComputedStyle(n); if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'hidden') && n.scrollWidth > n.clientWidth + 1) return true; } return false; };
  // Touch area includes the invisible extension of .rh-hit buttons (--hx / --hy).
  const ext = (el, v) => el.classList.contains('rh-hit') ? Math.abs(parseFloat(getComputedStyle(el).getPropertyValue(v)) || 0) * 2 : 0;
  const hitW = (el, r) => r.width + ext(el, '--hx'), hitH = (el, r) => r.height + ext(el, '--hy');
  const label = (el) => (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
  for (const el of document.querySelectorAll('[data-screen] *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    if (r.right > scr.right + 1.5 && r.left < scr.right && !inHScroll(el)) issues.overflow.push(`${el.tagName.toLowerCase()} "${label(el)}" ends ${Math.round(r.right - scr.right)}px past the edge`);
    if ((el.tagName === 'BUTTON' || el.tagName === 'A' || el.getAttribute('role') === 'button') && r.top < scr.bottom && r.bottom > scr.top && (hitW(el, r) < 44 || hitH(el, r) < 44) && !inHScroll(el)) issues.smallTargets.push(`"${label(el)}" ${Math.round(r.width)}×${Math.round(r.height)}`);
  }
  issues.pageScrollsSideways = document.documentElement.scrollWidth > innerWidth + 1;
  issues.overflow = [...new Set(issues.overflow)].slice(0, 12);
  issues.smallTargets = [...new Set(issues.smallTargets)].slice(0, 12);
  return issues;
};

const server = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: root, stdio: 'pipe' });
await new Promise((res) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) res(); }));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = {};
try {
  for (const [phone, v] of Object.entries(PHONES)) {
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, deviceScaleFactor: v.dpr, isMobile: true, hasTouch: true, userAgent: UA });
    const page = await ctx.newPage();
    if (supabaseUrl) await installStandIn(page, supabaseUrl);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    report[phone] = {};
    for (const s of SCREENS) {
      try {
        await s.go(page);
        await page.waitForTimeout(450);
        report[phone][s.name] = await page.evaluate(AUDIT);
        await page.screenshot({ path: path.join(out, `${phone}-${s.name}.png`) });
        // Close overlays before the next screen.
        if (s.name === 'rabbi' || s.name === 'create-account') { await page.goBack(); await page.waitForTimeout(300); }
      } catch (e) {
        report[phone][s.name] = { error: e.message.split('\n')[0] };
      }
    }
    report[phone].errors = errors;
    await ctx.close();
  }
} finally {
  await browser.close();
  server.kill();
}
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
for (const [phone, screens] of Object.entries(report)) {
  console.log(`\n== ${phone} (${PHONES[phone].width}×${PHONES[phone].height})${screens.errors.length ? '  PAGE ERRORS: ' + screens.errors.join(' | ') : ''}`);
  for (const [name, r] of Object.entries(screens)) {
    if (name === 'errors') continue;
    if (r.error) { console.log(`  ${name}: could not open (${r.error})`); continue; }
    const bad = r.overflow.length || r.pageScrollsSideways;
    console.log(`  ${name.padEnd(15)} ${bad ? 'CUT OFF' : 'fits   '}  taps under 44px: ${r.smallTargets.length}${r.pageScrollsSideways ? '  (page scrolls sideways)' : ''}`);
    for (const o of r.overflow) console.log(`      ↳ ${o}`);
  }
}
