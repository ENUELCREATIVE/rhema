# RHEMA

The RHEMA mobile app and admin dashboard, built with Vite and React from the
RHEMA design canvas (Ink & Silver).

| Page | Path | What it is |
| --- | --- | --- |
| Launcher | `/` | Links to the three pages below |
| Mobile app | `/app.html` | Home, Bible, Rabbi, Discover, You. In the device frame on desktop; full screen at phone width |
| Admin dashboard | `/admin.html` | Users, analytics, content, settings (sample data, no backend) |
| Architecture | `/architecture.html` | How the admin dashboard and backend fit together |

## Run it

```powershell
npm install
npm run dev
```

## How the code is organised

- `design/` holds the design's source files (`*.dc.html`, `canvas.json`), copied from the canvas.
- `scripts/convert-design.mjs` turns each design file into a React component in
  `src/generated/` (`npm run convert`). The design's logic class is kept as is;
  its template becomes JSX. Don't edit `src/generated/` by hand: change the
  design file and convert again.
- `src/dc/runtime.js` is the small base class (`DCLogic`) and inline-style helper the generated components use.
- `src/entries/` mounts each page; `src/styles/device.css` sizes the phone frame.
- `public/brand/` has the RHEMA and Rabbi logos; `public/bibles/` the Bible text.

## Bible text

The app reads `public/bibles/<ID>.json` for KJV, ASV, BBE and YLT, all public domain:

- KJV: built from the KJV data in the SEED Bible App.
- ASV, BBE, YLT: built from [scrollmapper/bible_databases](https://github.com/scrollmapper/bible_databases) (`formats/json/<ID>.json`).

ASV and BBE leave 16 verses empty (for example Matthew 17:21 and 18:11). Those
translations omit them, so the reader shows the verse number with no text.

To rebuild one, pass a single scrollmapper-style file or a folder of
one-JSON-file-per-book data:

```powershell
npm run bibles -- ASV "C:\path\to\ASV.json"
```
