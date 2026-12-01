# RHEMA

The RHEMA mobile app and admin dashboard, built with Vite and React from the
RHEMA design canvas (Ink & Silver).

| Page | Path | What it is |
| --- | --- | --- |
| Launcher | `/` | Links to the three pages below |
| Mobile app | `/app.html` | Home, Bible, Discover, Library, Profile, with Rabbi. In the device frame on desktop; full screen on phones and tablets |
| Admin dashboard | `/admin.html` | Users, analytics, content, settings (sample data, no backend) |
| Architecture | `/architecture.html` | How the admin dashboard and backend fit together |

## Run it

```powershell
npm install
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server on this computer only (http://localhost:5173) |
| `npm run dev:lan` | Same, reachable from phones on your Wi-Fi (http://YOUR-IP:5173) |
| `npm run dev:phone` | Reachable from phones over **https** (needed for notifications, screen wake lock and clipboard on phones). The certificate is self-signed: the phone warns once; choose to continue. |
| `npm run convert` | Regenerate `src/generated/` after changing anything in `design/` |
| `npm run build` | Production build into `dist/` |
| `npm test` | Build first, then run layout and navigation checks in Chrome (desktop, Android and iPhone sizes, tablet, landscape, admin). Screenshots in `tests/output/` |

## Backend (Supabase)

The backend plan is in [docs/backend-architecture.md](docs/backend-architecture.md).
Accounts (Phase 1) use Supabase Auth: guests get an anonymous account, and
creating an account keeps the same user id. Without keys, or while guest sign-in
is off in the project, the app runs on its built-in data exactly as before.

1. Copy `.env.example` to `.env.local` and fill in the development project's URL
   and **publishable** key. `.env.local` is never committed.
2. Never put the secret / service-role key or the Anthropic key in any `VITE_`
   variable: those go to Supabase Edge Function secrets only.
3. `supabase/config.jsonc` holds the project settings (EU West / Ireland project, only the
   `api` schema exposed, guest sign-in and admin MFA on). Use the CLI through `npx supabase …`.
4. Database changes live in `supabase/migrations/` and are applied with
   `npx supabase db push` after linking (`npx supabase login`, then
   `npx supabase link --project-ref <ref>`). Run `npm run db:push:dry` first.
5. `npm run check:supabase` checks the live project read-only: guest sign-in on,
   `api` schema exposed, migrations applied, private data refused to visitors.

| Test command | What it checks |
| --- | --- |
| `npm run test:db` | Migrations in a local Postgres (no Docker): user isolation, admin role + MFA rules, audit log, account deletion |
| `npm test` | Browser checks (build first), including sign-up, code confirmation, sign-in and sign-out against a stand-in Supabase; the real project is only asked whether it is reachable |

## How the code is organised

- `design/` is the **source of truth** for the screens (`*.dc.html`, `canvas.json`).
- `scripts/convert-design.mjs` turns each design file into a React component in
  `src/generated/` (`npm run convert`). The design's logic class is kept as is;
  its template becomes JSX. Don't edit `src/generated/` by hand: change the
  design file and convert again.
- `src/dc/runtime.js` is the small base class (`DCLogic`) and inline-style helper the generated components use.
- `src/services/` is the bridge between the design logic and the browser/backend
  (Supabase client, back button, notifications, device capabilities). Components
  receive it as the `services` prop; on the design canvas it's absent and the
  design keeps its simulated behaviour.
- `src/entries/` mounts each page; `src/styles/device.css` shows the app framed on
  desktop and full screen on phones and tablets, with safe areas.
- `public/brand/` has the RHEMA and Rabbi logos; `public/bibles/` the Bible text.
- `tests/run.mjs` is the automated check (`npm test`).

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
