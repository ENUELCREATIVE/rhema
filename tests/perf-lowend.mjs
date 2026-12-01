// Speed on a simulated entry-level Android phone (Chrome CPU throttled 6×,
// 360×800 like an Infinix Hot 40i). Measures what people feel:
//   - start-up: page open → Home visible
//   - tab switch: tap → new screen painted
//   - typing: keystroke → letter on screen, in the Rabbi box
//   - background work: main-thread time per second while audio plays
// Run: npm run build && npm run perf:lowend
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { installStandIn } from './auth-flow.mjs';

const root = path.resolve(import.meta.dirname, '..');
const PORT = 4183, BASE = `http://127.0.0.1:${PORT}`;
const envFile = path.join(root, '.env.local');
const supabaseUrl = fs.existsSync(envFile) ? ((fs.readFileSync(envFile, 'utf8').match(/^VITE_SUPABASE_URL=(\S+)/m) || [])[1] || '').replace(/\/+$/, '') : '';
const THROTTLE = 6;
const median = (a) => { const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.floor(s.length / 2)]); };

const server = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: root, stdio: 'pipe' });
await new Promise((res) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) res(); }));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = {};
try {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 13; Infinix X6528) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' });
  const page = await ctx.newPage();
  if (supabaseUrl) await installStandIn(page, supabaseUrl);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });

  // Start-up
  const t0 = Date.now();
  await page.goto(BASE + '/app.html');
  await page.locator('nav[aria-label="Main"]').waitFor();
  results.startupMs = Date.now() - t0;
  await page.waitForTimeout(2500);

  // Tab switches: time from tap to the next frame being painted.
  const tabTimes = [];
  for (const label of ['Bible', 'Discover', 'Library', 'Profile', 'Home', 'Bible', 'Discover', 'Home']) {
    const ms = await page.evaluate(async (label) => {
      const btn = [...document.querySelectorAll('nav[aria-label="Main"] button')].find((b) => b.textContent.includes(label));
      const s = performance.now(); btn.click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return performance.now() - s;
    }, label);
    tabTimes.push(ms);
    await page.waitForTimeout(300);
  }
  results.tabSwitchMedianMs = median(tabTimes);
  results.tabSwitchWorstMs = Math.round(Math.max(...tabTimes));

  // Typing in Rabbi: keystroke → painted.
  await page.locator('button[aria-label="Ask Rabbi"]').first().click();
  await page.waitForTimeout(600);
  const input = page.locator('input[placeholder^="Ask about a verse"]').first();
  await input.click();
  const keyTimes = await page.evaluate(async () => {
    const el = document.activeElement, out = [];
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const ch of 'What does grace mean') {
      const s = performance.now();
      setter.call(el, el.value + ch);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      out.push(performance.now() - s);
    }
    return out;
  });
  results.keystrokeMedianMs = median(keyTimes);
  results.keystrokeWorstMs = Math.round(Math.max(...keyTimes));
  await page.goBack();
  await page.waitForTimeout(500);

  // Background work while the audio player runs (1-second tick).
  await page.locator('nav[aria-label="Main"] button', { hasText: 'Bible' }).click();
  await page.waitForTimeout(800);
  const play = page.locator('button[aria-label^="Play narration"]').first();
  if (await play.count()) {
    await play.click();
    await cdp.send('Performance.enable');
    const before = await cdp.send('Performance.getMetrics');
    await page.waitForTimeout(5000);
    const after = await cdp.send('Performance.getMetrics');
    const get = (m, n) => (m.metrics.find((x) => x.name === n) || {}).value || 0;
    results.busyMsPerSecondWhilePlaying = Math.round(((get(after, 'ScriptDuration') + get(after, 'LayoutDuration') + get(after, 'RecalcStyleDuration')) - (get(before, 'ScriptDuration') + get(before, 'LayoutDuration') + get(before, 'RecalcStyleDuration'))) * 1000 / 5);
    const pause = page.locator('button[aria-label^="Pause"]').first();
    if (await pause.count()) await pause.click();
  }
  // localStorage writes during the typing test.
  results.storageBytes = await page.evaluate(() => (localStorage.getItem('rhema-proto-v1') || '').length);
} finally {
  await browser.close();
  server.kill();
}
console.log(JSON.stringify(results, null, 2));
const outFile = path.join(root, 'tests', 'output', 'perf-lowend.json');
fs.writeFileSync(outFile, JSON.stringify({ at: new Date().toISOString(), throttle: THROTTLE, ...results }, null, 2));
