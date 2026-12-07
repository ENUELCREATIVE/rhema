// Phone layout audit: opens the website (landing page) and each main app
// screen at real phone sizes, in light and dark mode, and reports:
//   - sideways page scrolling and anything cut off at the screen edge
//   - tap targets smaller than 44 px
//   - text clipped by its box
//   - app controls under the status bar / notch, or under the home indicator
//     (tab bar, sheets and dialogs must sit above it)
// Chrome on a computer reports no safe areas, so iPhone sizes get the real
// iPhone insets set directly (notch or Dynamic Island on top, home indicator
// at the bottom). This is an emulation: it is not a test on a real iPhone.
// Run: npm run build && npm run audit:phones   (exits 1 when anything fails)
// Uses a stand-in Supabase (no real accounts are created).
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { installStandIn } from './auth-flow.mjs';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'tests', 'output', 'phones');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const PORT = 4181, BASE = `http://127.0.0.1:${PORT}`;
const envFile = path.join(root, '.env.local');
const supabaseUrl = fs.existsSync(envFile) ? ((fs.readFileSync(envFile, 'utf8').match(/^VITE_SUPABASE_URL=(\S+)/m) || [])[1] || '').replace(/\/+$/, '') : '';

const ANDROID = 'Mozilla/5.0 (Linux; Android 13; Infinix X6528) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
// inset: [top, bottom] safe areas in portrait (iPhone only; Android Chrome reports none).
export const PHONES = {
  'iphone-se': { width: 375, height: 667, dpr: 2, ua: IPHONE, inset: [20, 0] },
  'iphone-11-xr': { width: 414, height: 896, dpr: 2, ua: IPHONE, inset: [48, 34] },
  'iphone-12-14': { width: 390, height: 844, dpr: 3, ua: IPHONE, inset: [47, 34] },
  'iphone-15-17': { width: 393, height: 852, dpr: 3, ua: IPHONE, inset: [59, 34] },
  'iphone-pro-max': { width: 430, height: 932, dpr: 3, ua: IPHONE, inset: [59, 34] },
  'iphone-17-pro-max': { width: 440, height: 956, dpr: 3, ua: IPHONE, inset: [62, 34] },
  'android-small': { width: 360, height: 640, dpr: 2, ua: ANDROID },
  'android-common': { width: 360, height: 800, dpr: 2, ua: ANDROID },
  'pixel-samsung': { width: 412, height: 915, dpr: 2.625, ua: ANDROID },
};
const MODES = ['light', 'dark'];

// App screens: the bottom tabs, the audio player, a sheet and two overlays.
// "fresh" screens reload the app afterwards so the next one starts clean.
const SCREENS = [
  { name: 'home', go: async () => {} },
  { name: 'bible', go: async (p) => tab(p, 'Bible') },
  { name: 'bible-listen', go: async (p) => { await tab(p, 'Bible'); await p.locator('button[aria-label^="Listen to"]').first().click(); }, fresh: true },
  { name: 'discover', go: async (p) => tab(p, 'Discover') },
  { name: 'library', go: async (p) => tab(p, 'Library') },
  { name: 'profile', go: async (p) => tab(p, 'Profile') },
  { name: 'rabbi', go: async (p) => { await tab(p, 'Home'); await p.locator('button[aria-label="Ask Rabbi"]').first().click(); }, fresh: true },
  { name: 'create-account', go: async (p) => { await tab(p, 'Profile'); await p.locator('button', { hasText: 'Create account' }).first().click(); }, fresh: true },
  { name: 'install-sheet', iphoneOnly: true, go: async (p) => { await tab(p, 'Profile'); await p.locator('button', { hasText: 'Install RHEMA' }).first().click(); }, fresh: true },
];
async function tab(page, label) { await page.locator('nav[aria-label="Main"] button', { hasText: label }).click(); }

// Runs in the page. scope: '[data-screen]' for the app, null for the website.
const AUDIT = ({ scope, inset }) => {
  const rootEl = scope ? document.querySelector(scope) : document.body;
  const box = scope ? rootEl.getBoundingClientRect() : { left: 0, right: innerWidth, top: 0, bottom: innerHeight };
  const issues = { overflow: [], smallTargets: [], clipped: [], safeArea: [] };
  const hScroller = (el) => { for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) { const cs = getComputedStyle(n); if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'hidden') && n.scrollWidth > n.clientWidth + 1) return true; } return false; };
  const inScroller = (el) => { for (let n = el.parentElement; n && n !== rootEl; n = n.parentElement) { const cs = getComputedStyle(n); if (cs.overflowY === 'auto' || cs.overflowY === 'scroll') return true; } return false; };
  // Touch area includes the invisible extension of .rh-hit buttons (--hx / --hy).
  const ext = (el, v) => el.classList.contains('rh-hit') ? Math.abs(parseFloat(getComputedStyle(el).getPropertyValue(v)) || 0) * 2 : 0;
  const label = (el) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('alt') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
  const shown = (el, cs) => cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) > 0.05;
  const [top, bot] = inset;
  for (const el of rootEl.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el);
    if (!shown(el, cs)) continue;
    if (r.right > box.right + 1.5 && r.left < box.right && !hScroller(el)) issues.overflow.push(`${el.tagName.toLowerCase()} "${label(el)}" ends ${Math.round(r.right - box.right)}px past the edge`);
    const tappable = el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'SELECT' || el.getAttribute('role') === 'button' || el.getAttribute('role') === 'tab';
    const onScreen = scope ? r.top < box.bottom && r.bottom > box.top : true;
    if (tappable && onScreen && !hScroller(el) && (r.width + ext(el, '--hx') < 44 || r.height + ext(el, '--hy') < 44)) issues.smallTargets.push(`"${label(el)}" ${Math.round(r.width)}×${Math.round(r.height)}`);
    // Text cut off by its own box (not "…" on purpose, not a line clamp).
    // (Measures the text itself, so decorative layers inside the box don't count.)
    if (/(hidden|clip)/.test(cs.overflowX + cs.overflowY) && cs.textOverflow !== 'ellipsis' && !/\d/.test(cs.webkitLineClamp || '')) {
      for (const n of el.childNodes) {
        if (n.nodeType !== 3 || !n.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        const t = range.getBoundingClientRect();
        if (t.left < r.left - 1 || t.right > r.right + 1 || t.top < r.top - 2 || t.bottom > r.bottom + 2) { issues.clipped.push(`"${label(el)}"`); break; }
      }
    }
    // App only: fixed controls must clear the status bar and the home indicator.
    // (A full-screen backdrop that closes a sheet is not a control.)
    if (scope && tappable && onScreen && !inScroller(el) && r.height < (box.bottom - box.top) * 0.9) {
      if (r.top < box.top + top - 0.5) issues.safeArea.push(`"${label(el)}" is under the status bar (${Math.round(box.top + top - r.top)}px)`);
      if (r.bottom > box.bottom - bot + 0.5) issues.safeArea.push(`"${label(el)}" is under the home indicator (${Math.round(r.bottom - (box.bottom - bot))}px)`);
    }
  }
  issues.pageScrollsSideways = document.documentElement.scrollWidth > innerWidth + 1;
  for (const k of ['overflow', 'smallTargets', 'clipped', 'safeArea']) issues[k] = [...new Set(issues[k])].slice(0, 12);
  return issues;
};

const server = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: root, stdio: 'pipe' });
await new Promise((res) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) res(); }));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = {};

async function openApp(page, phone) {
  await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
  if (phone.inset) {
    // What an iPhone reports as safe areas (Chrome on a computer reports none).
    await page.addStyleTag({ content: `.fluid__screen{--rh-top:max(${phone.inset[0]}px,16px)!important;--rh-bot:max(${phone.inset[1]}px,8px)!important}` });
  }
  await page.waitForTimeout(1200);
}

// One job per phone and mode; four run at the same time.
async function auditOne(name, phone, mode) {
      const key = `${name}-${mode}`;
      const ctx = await browser.newContext({ viewport: { width: phone.width, height: phone.height }, deviceScaleFactor: phone.dpr, isMobile: true, hasTouch: true, userAgent: phone.ua, colorScheme: mode, reducedMotion: 'reduce' });
      // The app's theme setting: dark, or its default (light).
      await ctx.addInitScript((m) => { try { if (m === 'dark' && !localStorage.getItem('rhema-proto-v1')) localStorage.setItem('rhema-proto-v1', JSON.stringify({ set: { theme: 'dark', v2: 1 } })); } catch {} }, mode);
      const page = await ctx.newPage();
      if (supabaseUrl) await installStandIn(page, supabaseUrl);
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e).split('\n')[0]));
      report[key] = {};

      // Website.
      await page.goto(BASE + '/', { waitUntil: 'networkidle' });
      await page.waitForTimeout(700);
      report[key].landing = await page.evaluate(AUDIT, { scope: null, inset: [0, 0] });
      await page.screenshot({ path: path.join(out, `${key}-landing.png`), fullPage: true });

      // App.
      await openApp(page, phone);
      for (const s of SCREENS) {
        if (s.iphoneOnly && !phone.inset) continue;
        try {
          await s.go(page);
          await page.waitForTimeout(500);
          report[key][s.name] = await page.evaluate(AUDIT, { scope: '[data-screen]', inset: phone.inset || [0, 0] });
          await page.screenshot({ path: path.join(out, `${key}-${s.name}.png`) });
        } catch (e) {
          report[key][s.name] = { error: e.message.split('\n')[0] };
        }
        if (s.fresh) await openApp(page, phone);
      }
      report[key].errors = errors;
      await ctx.close();
}
try {
  const jobs = Object.entries(PHONES).flatMap(([name, phone]) => MODES.map((mode) => [name, phone, mode]));
  const run = async () => { for (let j = jobs.shift(); j; j = jobs.shift()) await auditOne(...j); };
  await Promise.all([run(), run(), run(), run()]);
} finally {
  await browser.close();
  server.kill();
}

const ordered = Object.fromEntries(Object.keys(PHONES).flatMap((n) => MODES.map((m) => [n + '-' + m, report[n + '-' + m]])).filter(([, v]) => v));
for (const k of Object.keys(report)) delete report[k];
Object.assign(report, ordered);
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
let failures = 0;
for (const [key, screens] of Object.entries(report)) {
  const p = PHONES[key.replace(/-(light|dark)$/, '')];
  console.log(`\n== ${key} (${p.width}×${p.height})${screens.errors.length ? '  PAGE ERRORS: ' + screens.errors.join(' | ') : ''}`);
  failures += screens.errors.length;
  for (const [name, r] of Object.entries(screens)) {
    if (name === 'errors') continue;
    if (r.error) { failures++; console.log(`  ${name.padEnd(15)} could not open (${r.error})`); continue; }
    const bad = r.overflow.length + r.smallTargets.length + r.clipped.length + r.safeArea.length + (r.pageScrollsSideways ? 1 : 0);
    failures += bad;
    console.log(`  ${name.padEnd(15)} ${bad ? 'PROBLEMS' : 'ok      '}${r.pageScrollsSideways ? '  page scrolls sideways' : ''}`);
    for (const o of r.overflow) console.log(`      cut off: ${o}`);
    for (const o of r.smallTargets) console.log(`      tap under 44px: ${o}`);
    for (const o of r.clipped) console.log(`      text clipped: ${o}`);
    for (const o of r.safeArea) console.log(`      safe area: ${o}`);
  }
}
console.log(failures ? `\n${failures} problem(s). Screenshots: tests/output/phones/` : '\nAll sizes fit. Screenshots: tests/output/phones/');
process.exit(failures ? 1 : 0);
