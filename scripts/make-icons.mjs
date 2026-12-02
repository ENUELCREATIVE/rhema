// Makes the home-screen icons for the installable app from the RHEMA mark.
// Run: node scripts/make-icons.mjs   (uses the installed Chrome, like the tests)
//
//   public/icons/icon-192.png, icon-512.png      standard icons (Android, desktop)
//   public/icons/maskable-512.png                 Android adaptive icon: the mark
//                                                 sits inside the central safe zone
//   public/icons/apple-touch-icon.png (180)       iPhone / iPad home screen
//
// Light mark on the RHEMA ink background, so the icon reads on any wallpaper.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'public', 'icons');
fs.mkdirSync(out, { recursive: true });
const mark = 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'public', 'brand', 'rhema-mark-light.png')).toString('base64');
const INK = '#20232B';

// `markWidth`: share of the icon's width the mark takes up.
const ICONS = [
  { file: 'icon-192.png', size: 192, markWidth: 0.68 },
  { file: 'icon-512.png', size: 512, markWidth: 0.68 },
  { file: 'maskable-512.png', size: 512, markWidth: 0.56 },
  { file: 'apple-touch-icon.png', size: 180, markWidth: 0.66 },
];

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage();
  for (const ic of ICONS) {
    await page.setViewportSize({ width: ic.size, height: ic.size });
    await page.setContent(`<!doctype html><html><body style="margin:0">
      <div style="width:${ic.size}px;height:${ic.size}px;background:${INK};display:flex;align-items:center;justify-content:center">
        <img src="${mark}" style="width:${Math.round(ic.size * ic.markWidth)}px;height:auto;display:block;margin-top:-${Math.round(ic.size * 0.02)}px">
      </div></body></html>`);
    await page.waitForFunction(() => document.images[0].complete);
    await page.screenshot({ path: path.join(out, ic.file), omitBackground: false });
    console.log('made', ic.file);
  }
} finally {
  await browser.close();
}
