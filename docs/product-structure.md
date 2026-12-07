# RHEMA product structure: website, app and admin

Status: **approved 1 December 2026.** This extends
[backend-architecture.md](backend-architecture.md) (accounts, database,
security) and replaces its single-site hosting assumption.

## Decisions

| Topic | Decision |
| --- | --- |
| Experiences | **One site** (7 December 2026, replaces three separate sites): landing page, app (installable PWA) and admin (private dashboard) |
| Code | One repository. A build setting (`RHEMA_SITE`) builds one site at a time; `design/` stays the source of truth for every screen |
| Hosting | **One Vercel project** (`rhema`) connected to the GitHub repository; the old `rhema-admin` project is deleted once the domain works |
| Addresses | Domain **rhema-app.online**: `rhema-app.online` landing page, `rhema-app.online/app` app, `admin.rhema-app.online` admin (all one project) |
| Backend | One Supabase backend shared by all three sites; permissions enforced in the database. A clean production Supabase project (Ireland) is still recommended before the public launch |
| Sign-up | Standard sign-up with an emailed one-time code (approved separately); guests stay independent |

## Admin decisions (2 December 2026)

- **One admin: the developer, as Owner.** No invitations, role granting or
  role preview in the dashboard; the other roles stay in the database, unused.
- **A dedicated admin account** (its own email), separate from any everyday
  RHEMA account.
- **Hosted as its own Vercel project** (`rhema-admin`, `RHEMA_SITE=admin`) with
  its own address, used from the developer's laptop. Protection is the
  database's role + two-step (aal2) check; the address is kept private and
  the page shows nothing before sign-in. Running it only locally remains an
  option.
- **Screens:** Sign in · Enter your code · Set up two-step sign-in (first time)
  · No admin access. Designs shown 2 December 2026, awaiting approval.

## Why separate sites

- Admin code is never downloaded by app or website visitors.
- Each address has its own browser storage, so the app's guest session and an
  admin's session can never mix.
- Each site has its own security headers, search-engine rules and deployment
  settings.

## Building one site

| `RHEMA_SITE` | Builds | Served at `/` |
| --- | --- | --- |
| `site` | the landing page (`index.html`) | the website |
| `app` | the app (`app.html`) | the app |
| `admin` | the dashboard (`admin.html`) | the dashboard |
| not set | everything (local development and tests) | developer launcher |

On Vercel, when `RHEMA_SITE` is not set, the app is built, so the existing
project keeps working unchanged.

## Sequence

1. Connect the live app to Supabase (Vercel environment variables, redeploy).
2. Choose and buy a domain.
3. Three-site build setting (done in code); create the **Admin** and **Website**
   Vercel projects only when each has something safe to publish (admin after
   step 4, website after step 7).
4. Admin protection: sign-in and two-step code screens (design first), Owner
   bootstrap, role granting.
5. Admin with real data: Users and Overview first; the app records "last
   active".
6. Installable app: manifest, icons, service worker, install guidance, update
   prompt, self-hosted fonts.
7. Landing page: design, build (pre-rendered for search engines), privacy,
   terms, support and account-deletion pages.
8. Domain go-live, branded email, production Supabase project.
9. Content management (Phase 3), analytics (Phase 4), settings.
10. Pre-launch checklist, public launch.

## One site (7 December 2026)

| Address | Shows | How |
| --- | --- | --- |
| `rhema-app.online` (and `www.`) | landing page | `index.html` |
| `rhema-app.online/app` | the app | rewrite to `app.html` (vercel.json) |
| `admin.rhema-app.online` | the admin | redirect to `/admin.html` on that address (vercel.json) |

- `RHEMA_SITE` is not set on Vercel: everything is built. The single-site
  values (`site`, `app`, `admin`) still work but are no longer used.
- The app's offline support and home-screen install cover `/app` only
  (service worker scope and manifest), never the landing page.
- The admin keeps its own sign-in storage because it has its own address
  (`admin.`); search engines are told not to list it.
- Vercel settings: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`.
  Supabase (Authentication → URL Configuration): Site URL
  `https://rhema-app.online/app`; redirect URLs `https://rhema-app.online/**`
  and `https://admin.rhema-app.online/**`.
