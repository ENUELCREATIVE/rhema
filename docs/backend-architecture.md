# RHEMA backend and cross-platform architecture

Status: **approved architecture. Phase 0 done; Phase 1 (accounts) in progress.** Decisions approved on
1 December 2026 are in [§0](#0-approved-decisions). The app is connected to the
existing development project (EU West, Ireland); no tables, policies or functions
exist yet. Each phase in
[§12](#12-implementation-sequence) ends with a review before the next starts.

This builds on the approved *Implementation architecture* board in the design
(`design/Architecture.dc.html`): one shared backend, a separate admin surface,
privacy-safe activity events, role-based admin permissions.

---

## 0. Approved decisions

| # | Topic | Decision |
| --- | --- | --- |
| 1 | Guest access | Supabase **anonymous sign-in**. Guests have real user ids; their data syncs and is kept when they create an account. |
| 2 | Design source of truth | The repository's **`design/`** folder. Change the design there, run `npm run convert`; never edit `src/generated/` by hand. |
| 3 | Private text | Standard private access controls for the first release: strict Row Level Security. Admin dashboard users have **no** access to notes, prayer entries, highlights or Rabbi conversations. No client-side encryption for now. |
| 4 | Admin hosting | Same deployment, at **`/admin.html`**. Same Supabase backend, separate permissions. |
| 5 | Native apps | **PWA first.** Native Android/iOS considered after the web app is stable and tested. |
| 6 | Rabbi access | Guests and registered users, with different daily limits ([§7](#7-rabbi-integration)). |
| 7 | Supabase region | **EU West (Ireland)** (`eu-west-1`), the region of the existing RHEMA project. Approved on 1 December 2026, replacing the earlier London proposal. An existing project is never recreated or migrated without discussion. |
| 8 | iPhone testing | No iPhone or Mac available. Android and desktop are tested; iOS only through browser emulation. **Real iPhone Safari testing remains outstanding** and nothing is described as iPhone-verified until it's done. |

---

## 1. Where the project stands today

| Area | Today (in the code) | What the backend replaces |
| --- | --- | --- |
| Accounts | Simulated. `acct` in localStorage (`status: guest/signed`, name, email, photo as a 240 px data URL). Sign-in, sign-out and delete only change local state. | Supabase Auth + `profiles` |
| Personal data | One localStorage key `rhema-proto-v1`: highlights `hl`/`hlAt`, bookmarks `bm`, notes `notes`/`notesAt`, collections `colls`, saved resources `saved`, reading history `history` (last 60), reading log `readDays`/`readCh`, plan progress `plansState`, prayer log `prLog`, prayer reminders `prRem`, settings (`set`, `audioP`, `rabbiPrefs`, `notif`, `prSet`, `focus`), Rabbi conversations `convs`/`messages` | Synced tables, owner-only |
| Content | Hard-coded: `DEVOS` (4), `PLANS` (5), `TEACH` (6), `COLLS` (6), Verse of the Day, featured carousel | Content tables + admin publishing |
| Bible text | Static JSON in `public/bibles/` (KJV, ASV, BBE, YLT; ~4 MB each) | Stays static; catalogue in the database |
| Rabbi | Simulated replies in two places (bottom sheet and full-screen chat), with length / references / saving preferences | Edge Function calling Claude |
| Reminders | Checked every 20 s while the app is open, shown with `new Notification()` | Web Push from the server |
| Admin dashboard | All users, numbers and charts come from a seeded sample generator (`buildSample()`) with the same shapes the API will return. Roles are a preview switch. | Admin auth + aggregate functions |

---

## 2. System overview

```
 RHEMA app (/app.html)                 Admin dashboard (/admin.html)
   user or guest session                 admin session (password + authenticator code)
          │   supabase-js, publishable key only   │
          ▼                                       ▼
 ┌───────────── Supabase project (EU West, Ireland, eu-west-1) ─────────┐
 │ Auth: email/password, anonymous guests, TOTP MFA (required for admins)│
 │ Data API exposes ONE schema: api (views + functions)                  │
 │ Private schemas, never exposed directly:                              │
 │   app ........ user-owned data (owner-only RLS)                       │
 │   content .... editorial content (published = readable)              │
 │   analytics .. events + daily rollups                                 │
 │   admin ...... admin_users, audit_log, rabbi_config, settings         │
 │ Storage: avatars (private), content-media (public read), audio (signed)│
 │ Edge Functions: rabbi-ask, push-send, account-delete, admin-invite    │
 │ pg_cron: rollups, reminder dispatch, retention, cleanup               │
 └───────────────────────────────────────────────────────────────────────┘
          │                                       │
   Anthropic API (Rabbi, server only)      Web Push (VAPID)
```

Browsers only ever hold the **publishable (anon) key**. The secret /
service-role key and the Anthropic API key exist only as Edge Function secrets.

---

## 3. Authentication

### 3.1 App users and guests

- **Guests (approved): anonymous sign-in.** On first launch the app signs in
  anonymously and gets a real user id. Everything the guest saves syncs under that
  id, and their Rabbi allowance is counted server-side.
- **Creating an account** links an email and password to the *same* anonymous
  user (Supabase identity linking), so the id doesn't change and no data moves.
- **Abuse protection:** anonymous sign-in is a free way to mint new ids (and new
  guest Rabbi allowances), so it is protected by CAPTCHA (Cloudflare Turnstile),
  Supabase's sign-in rate limits, and Rabbi's global safeguard ([§7.4](#74-cost-controls)).
  A scheduled job deletes anonymous users inactive for 90 days (with their data).
- **Email + password** through Supabase Auth, matching the existing sign-in and
  create-account sheets. Google sign-in later (needs a Google Cloud OAuth client).
- **Email confirmation and password reset** use Supabase's hosted flows. The
  built-in email sender is rate-limited and meant for testing; production needs an
  SMTP provider (Resend, Postmark, SES…).
- **Sign out** keeps the current promise in the UI ("Everything you've saved stays
  on this device"): the local copy stays; the session ends; the app then starts a
  fresh guest session.
- **Signing in to an existing account on a device that has guest data**: the two
  accounts have different ids, so guest data must be merged into the account. How
  to ask the user is an open product question ([§13](#13-open-questions)).
- **Delete account**: an Edge Function deletes the auth user; every user table
  cascades on `user_id`; the avatar folder is removed; analytics rows are
  anonymised. Google Play also requires a web page for deletion requests.

### 3.2 Admins

- Admins are Supabase Auth users **plus** a row in `admin.admin_users`
  (`role`: owner, admin, analyst, editor). Being an admin grants nothing in `app`.
- **Invite-only**: an Owner invites by email (Edge Function `admin-invite`).
- **Authenticator-app MFA required.** Every admin function checks, in the
  database, both the role and that the session is at assurance level `aal2`
  (`auth.jwt() ->> 'aal'`). A stolen password alone reads nothing. The dashboard
  only hides what the server already refuses.
- The Supabase CLI's settings file describes MFA as a Pro-plan feature. **Check
  which MFA options your plan includes before Phase 1**; admin access depends on it.

---

## 4. Database design

### 4.1 Schemas, exposure and grants

| Schema | Exposed to the Data API? | Who can touch it |
| --- | --- | --- |
| `api` | **Yes, the only one** | Views (`security_invoker = on`, so the caller's RLS applies) and functions the apps call |
| `app` | No | `authenticated` has table privileges so `api` views and invoker functions work; **RLS limits every row to its owner**. `anon` gets nothing. |
| `content` | No | `anon` and `authenticated`: `SELECT` only, RLS shows published rows only. Writes only through `api` functions that check the admin role. |
| `analytics` | No | No grants to `anon` or `authenticated`. Events enter only through `api.log_events` (security definer); admins read only through admin functions. |
| `admin` | No | No grants to `anon` or `authenticated` at all. Reached only through security-definer functions that check role + MFA. |
| `public` | No (removed from exposed schemas) | Unused; default privileges revoked. |

Rules applied in every migration:
- `alter table … enable row level security` on **every** table, including in
  `content`, `analytics` and `admin`, even where no grant exists (defence in depth).
- Explicit `revoke all … from public, anon, authenticated`, then explicit grants
  only where the table above says so. Default privileges are revoked so new
  tables start closed.
- Every security-definer function sets `search_path = ''` and uses fully
  qualified names; `execute` is revoked from `public` and granted only to the
  roles that need it.
- The service-role key bypasses RLS, so it is used only inside Edge Functions,
  never in admin code paths that could return private rows.

Supabase setting: **Project Settings → Data API → Exposed schemas = `api` only**
(`supabase/config.jsonc` already says this for local development).

### 4.2 `app`: user-owned, owner-only

Policy on every table: `user_id = (select auth.uid())` for select / insert /
update / delete. There is **no admin policy**, so no dashboard user can read these
rows. Every row has a client-generated UUID or natural key, `updated_at`,
`deleted_at` (tombstone) and a `version` integer for sync ([§5](#5-sync-model)).

| Table | Key columns | Replaces local key |
| --- | --- | --- |
| `profiles` | `user_id` (pk), `display_name`, `username` (unique), `avatar_path`, `timezone`, `status`, `is_guest`, `created_at`, `last_active_at` | `acct` |
| `user_settings` | `user_id`, one jsonb per group (`reader`, `audio`, `rabbi`, `notifications`, `prayer`, `focus`, `position`), plus `field_updated_at` jsonb | `set`, `tr/bk/ch`, `audioP`, `rabbiPrefs`, `notif`, `prSet`, `focus` |
| `highlights` | pk (`user_id`, `book`, `chapter`, `verse`), `color` | `hl`, `hlAt` |
| `bookmarks` | pk (`user_id`, `book`, `chapter`, `verse`) | `bm` |
| `notes` | `id`, `user_id`, `book`, `chapter`, `verse`, `body`, `version` | `notes`, `notesAt` |
| `note_revisions` | `note_id`, `body`, `saved_at`, `reason` (`conflict`, `edit`) | new: nothing is lost on conflict |
| `collections` | `id`, `user_id`, `name` (≤40), `description` (≤120), `version` | `colls` |
| `collection_items` | pk (`collection_id`, `item_key`), `sort_key` (text, fractional ordering) | `colls[].items` |
| `saved_items` | pk (`user_id`, `item_key`) e.g. `dev:d1` | `saved` |
| `reading_log` | pk (`user_id`, `local_day`, `book`, `chapter`), `first_read_at` | `readDays`, `readCh` |
| `reading_history` | pk (`user_id`, `item_key`), `book`, `chapter`, `verse`, `visited_at` | `history` |
| `plan_enrollments` | pk (`user_id`, `plan_id`), `started_at` | `plansState[p].started` |
| `plan_day_completions` | pk (`user_id`, `plan_id`, `day`), `completed_at`, `deleted_at` | `plansState[p].done` |
| `prayer_sessions` | `id`, `user_id`, `started_at`, `minutes`, `theme`, `ended_early` | `prLog` |
| `prayer_reminders` | `id`, `user_id`, `time_local`, `days` smallint[], `enabled`, `version` | `prRem` |
| `rabbi_conversations` | `id`, `user_id`, `title`, `context_ref`, `version` | `convs` |
| `rabbi_messages` | `id`, `conversation_id`, `role`, `body`, `refs` jsonb, `created_at` | `messages` (only when "Save conversations" is on) |
| `push_subscriptions` | `id`, `user_id`, `endpoint`, `keys`, `user_agent` | new |

**Plan progress (refined).** The earlier `completed_days int[]` column is replaced
by one row per completed day (`plan_day_completions`). Two devices completing
different days at the same time simply insert two rows; nothing overwrites
anything. Un-ticking a day sets `deleted_at`. Progress and "plans completed" are
counted from these rows.

Streaks and "chapters read" stay **derived** from `reading_log`, as the app
computes them today. Verse keys keep the app's numbering (book 0–65 · chapter ·
verse), so local data maps one-to-one.

### 4.3 `content`: editorial content

Read policy: `status = 'published' and publish_at <= now()`. Writes only through
`api` functions that check the admin role and write `audit_log`.

| Table | Purpose |
| --- | --- |
| `translations` | `code`, name, language, licence, `enabled`, `text_url`, `version`, `sort` |
| `audio_sources` | translation, kind (voice/recorded), coverage, storage prefix |
| `devotionals` | slug (keeps `d1`…), title, series, minutes, key verse, body, image, status, publish_at |
| `reading_plans` + `plan_days` | slug (keeps `p1`…), title, description; day n → book, chapter |
| `teachings` | slug (`t1`…), kind, title, speaker, minutes, media path, key passages |
| `scripture_collections` + items | slug (`faith`…), name, verse refs |
| `editorial_calendar` | date, slot (`votd`, `devotional`, `featured_1..3`), item |
| `announcements` | title, body, audience, schedule, status |
| `content_versions` | snapshot per publish, for history and rollback |

Status flow `draft → in_review → published → archived`; Content editors draft and
submit, Admin or Owner publishes. Today's hard-coded items are seeded as the first
published versions, so the app looks identical on day one.

### 4.4 `analytics`

| Table | Purpose |
| --- | --- |
| `activity_events` | `id`, `user_id`, `event`, `occurred_at`, `session_id`, `app_version`, `platform`, `props` jsonb. Partitioned by month, kept 13 months. |
| `user_daily_stats` | user, day, chapters, audio_s, prayer_min, rabbi_q, sessions |
| `platform_daily_stats` | day, dau, wau, mau, signups, guests, per-feature totals |
| `cohort_retention` | signup week, week n, active share |

`api.log_events(batch)` validates each event name against the board's list,
**keeps only the allowed property keys** for that event (so note bodies, prayer
text and Rabbi messages can't be stored even by mistake), stamps `user_id` from
the session, and limits batch size and rate. pg_cron rolls up hourly and nightly
and deletes expired events. Guests and registered users are counted separately.

### 4.5 `admin`

| Table | Purpose |
| --- | --- |
| `admin_users` | user_id, email, role, invited_by, created_at, disabled_at |
| `audit_log` | admin_id, action, target, reason, before/after summary, at. Insert-only. |
| `rabbi_config` | see [§7.3](#73-configuration-rabbi_config) |
| `platform_settings` | quiet hours, feature flags, support contacts |

The dashboard reads through security-definer functions in `api`
(`admin_overview`, `admin_users_list`, `admin_user_summary`,
`admin_set_user_status`, …). Each checks role + `aal2`, returns the shapes
`buildSample()` returns today, and writes `audit_log` for every change. A user's
profile shows **summaries only** (chapters, streak, plans, minutes, Rabbi
question count) from `user_daily_stats`, never notes, highlights, prayers or
conversations.

---

## 5. Sync model

Local-first: the app keeps working offline and stays as fast as today.

**Mechanics.** localStorage (later IndexedDB) remains the working copy. Every
change is also written to an **outbox** with a unique `op_id`. When online, the
app pushes the outbox through `api.sync_push` (security invoker, so RLS applies),
then pulls rows changed since its last cursor through `api.sync_pull`. Pushing the
same `op_id` twice has no effect (safe retries). Creates use client-generated
UUIDs, so offline devices never collide. Deletes are tombstones (`deleted_at`),
purged after 90 days.

**Conflict rules, by kind of data** (instead of last-write-wins everywhere):

| Data | Rule | Why |
| --- | --- | --- |
| Highlights, bookmarks, saved items | Per verse / item key: the newest change wins (add, recolour or remove) | One small value per key; nothing to merge |
| Notes | Compare-and-set on `version`. If the note changed on another device since this one last saw it, the server keeps the newer text as the note and stores the other text in `note_revisions` (`reason = conflict`). **No text is ever discarded.** | Free text that users care about |
| Collections | Name and description: compare-and-set, newest wins. Items: separate rows, so additions from two devices both survive; removals are tombstones; order uses fractional `sort_key`s so moves don't renumber everything | Concurrent adds are common |
| Reading log, prayer sessions, Rabbi messages | Append-only; duplicates ignored by key | Facts that happened; never conflict |
| Plan progress | Day completions are rows (union); un-ticking is a tombstone; earliest `started_at` wins | Replaces the array that could overwrite |
| Reading history | Union, newest visit per item, trimmed to 60 | Recent list |
| Reminders, conversation titles | Compare-and-set on `version`, newest wins | Single small records |
| Settings | Per field: each group carries its own timestamp; newest per field wins | Changing font on one device shouldn't undo a theme change on another |

**Preserving existing local data.**
1. The first time a device runs with the backend, it signs in anonymously and
   **copies** its localStorage data into the outbox. The local copy is **not**
   removed; it stays the working copy, and a `migratedAt` marker prevents a second
   upload.
2. Creating an account links the identity to the same user id: nothing moves.
3. Signing in to a *different*, existing account on a device with guest data
   merges the guest's records into the account using the rules above, after the
   user confirms (open question in [§13](#13-open-questions)).
4. Until the server confirms each batch, the outbox keeps it; a failed sync loses
   nothing.

---

## 6. Storage

| Bucket | Access | Contents |
| --- | --- | --- |
| `avatars` | Private. Path `user_id/avatar.jpg`; owner writes; read by short-lived signed URL | Profile photos (already resized to 240 px) |
| `content-media` | Public read; write by Owner/Admin/Editor (policy checks role + `aal2`) | Devotional and teaching images, featured artwork |
| `audio` | Private; signed URLs from the server | Licensed narration, teaching audio |

Public-domain Bible JSON stays a static file on the web host, cached for offline
use in Phase 6. Licensed translations (NIV, ESV, NKJV, NLT, YBCV) would be served
by chapter through an Edge Function under each licence; that waits on licences.

---

## 7. Rabbi integration

### 7.1 Flow

**Edge Function `rabbi-ask`** (Deno/TypeScript, Anthropic TypeScript SDK). The
browser never calls Anthropic; the API key is an Edge Function secret.

1. The app sends `{conversation_id?, question, context: {translation, book, chapter, verses}}`
   with the user's (or guest's) session.
2. The function calls `api.rabbi_reserve()` (security definer), which in **one
   transaction**: checks Rabbi is enabled and the global safeguard isn't tripped,
   checks the user isn't suspended, reads the user's tier (guest or registered),
   and increments today's counter **only if** it is below the limit. If not, it
   returns `quota_reached` with the reset time. Two quick taps can't both slip
   through, and nothing on the device can change the count.
3. It loads the passage and its chapter from the Bible text **on the server**
   (the client can't inject "scripture") and the conversation's recent turns.
4. It calls Claude with streaming and streams the answer to the app.
5. It records **usage only** in `admin.rabbi_usage` (user, day, model, input /
   output / cached tokens, estimated cost, latency, has_context, outcome), never
   the question or answer text. If the request fails before an answer is
   produced, the reserved question is refunded.
6. If "Save conversations" is on, the app saves the turn in `app.rabbi_messages`
   under the user's own RLS.

Each response includes `remaining` and `resets_at`, and `api.rabbi_status()`
returns them without asking a question, so the interface can always show how
many questions are left.

### 7.2 Limits (approved for the free plan)

| Tier | Questions per day |
| --- | --- |
| Guest (anonymous user) | **3** |
| Registered, free | **10** |
| Premium | Not decided. Stored in config as a tier with no value yet; nothing grants it until premium is designed |

The day resets at **midnight in the user's timezone** (from `profiles.timezone`,
falling back to UTC). This is a proposed default for your approval
([§13](#13-open-questions)).

### 7.3 Configuration (`rabbi_config`)

Editable from **Rabbi Management** by Owner/Admin (audited):

| Setting | Initial value |
| --- | --- |
| `enabled` | true (kill switch) |
| `model` | `claude-sonnet-5-5`, chosen from an allow-list in the same table |
| `limits` | `{ guest: 3, registered: 10, premium: null }` |
| `effort` | `low` (tune on real questions) |
| `max_question_chars` | 1,000 |
| `max_output_tokens` | by answer length: Brief 500, Balanced 1,000, Detailed 1,600 |
| `max_history_turns` | 6 (older turns are left out of the request) |
| `max_input_tokens` | 12,000 (request refused if the estimate is higher) |
| `global_daily_question_cap` | e.g. 2,000 (safeguard) |
| `global_daily_cost_cap_usd` | e.g. 20 (safeguard) |
| `prices` | per model: input, output and cache-read price per million tokens, used for the cost estimate (prices change, so they're data, not code) |

### 7.4 Cost controls

RHEMA's free allowance is free **to users**; every question still costs money on
the Anthropic API, billed to RHEMA's Anthropic account. Controls, from the
cheapest request to the whole platform:

- Per request: question length cap, history trimmed to the last few turns,
  passage limited to the selected chapter, input-token estimate refused above
  `max_input_tokens`, `max_tokens` capped by answer length, effort `low`.
- **Prompt caching** on the fixed system prompt (Scripture-centred guardrails,
  citation rules, tone) so repeat questions pay the cheaper cached rate for it.
- Per user: the daily limits above, enforced in the database.
- Platform-wide: `global_daily_question_cap` and `global_daily_cost_cap_usd`.
  When either is reached Rabbi pauses for everyone until the next day, with a
  clear message, and admins see it on the dashboard. Admins can also switch Rabbi
  off instantly.
- Guests: CAPTCHA on anonymous sign-in and per-IP rate limiting in the function,
  so creating fresh guests isn't a way around the limit.
- Monitoring: daily usage and estimated cost per model in Rabbi Management, and a
  spending limit set in the Anthropic Console as a final backstop.

### 7.5 Model choice

Proposed starting model: **Claude Sonnet 5.5** (`claude-sonnet-5-5`), configurable.

| Model | Price per million tokens (input / output) | Fit for Rabbi |
| --- | --- | --- |
| Claude Haiku 5.5 | $0.10 / $0.50 | Cheapest and fastest; worth testing as a cheaper option for Brief answers |
| **Claude Sonnet 5.5** | **$2 / $10** | Proposed: strong reasoning over Scripture, fast streaming, mid-range cost |
| Claude Opus 5.5 | $4 / $20 | Most capable; about twice Sonnet's cost |

Prices and identifiers come from Anthropic's model list as of November 2026.
Both are re-checked against Anthropic's live documentation before Phase 5, and
kept in `rabbi_config`, not hard-coded.

**Rough cost per question on Sonnet 5.5** (estimate, to be measured in Phase 5):
about 4,000 input tokens (system prompt mostly cached, the chapter, a few turns)
and 400–900 output tokens comes to roughly **$0.01–0.02 per question**. At the
free limits that is at most about $0.06 per guest and $0.20 per registered user
per day, which is why the global safeguards exist.

Technical notes for Phase 5: stream the response; set effort explicitly (Sonnet
5.5's default is `high`, too costly for chat); handle refusals (`stop_reason:
"refusal"`) with Anthropic's server-side fallback option and a gentle "Rabbi
can't help with that" message; send the chapter as a document with one block per
verse and citations enabled, so every citation points at an exact verse and fills
the app's existing tappable references.

### 7.6 Interface states that need design first

The design doesn't yet include these, so they are designed and approved before
Phase 5 builds them: the **remaining-questions indicator**, the **quota-reached
state** (with when access returns, and for guests that an account raises the
limit), "Rabbi is paused" (safeguard or kill switch), connection errors, and
"report this answer".

Admin **Rabbi Management** shows and edits `rabbi_config` and shows usage and cost
aggregates. **Quality review** sees only answers a user explicitly reports, with
consent, copied into `rabbi_reports` at that moment.

---

## 8. Notifications

One server-side system for every platform, delivered as **Web Push**:

- Reminders (prayer, plan, devotional, streak) move server-side: pg_cron runs
  every minute, finds reminders due in each user's timezone, respects quiet hours,
  and calls `push-send` (VAPID keys as secrets).
- A service worker shows every notification. Phase 0 already routes the app's
  notifications through `services.notify`, which uses a service worker when one is
  registered (Phase 6) and otherwise falls back to the old method.
- Admin **Notifications** writes `announcements` with audience rules and reads
  delivery counts. Opening a notification logs `notification_opened`.

| Platform | Web Push | What RHEMA does |
| --- | --- | --- |
| Android, Chrome / Samsung Internet | In the browser and when installed | Ask after the user turns on a reminder |
| iPhone / iPad, Safari | **Only when added to the Home Screen** (iOS 16.4+), permission asked from a tap | In a Safari tab, reminder settings explain how to add RHEMA to the Home Screen |
| Desktop Chrome, Edge, Firefox, Safari | Yes, while the browser runs | As Android |
| Native apps (later) | Local notifications + FCM / APNs | Reliable reminders without a server round trip |

---

## 9. Security

- RLS on every table, default deny; explicit grants per [§4.1](#41-schemas-exposure-and-grants);
  only the `api` schema is exposed.
- Automated SQL tests (Supabase's test runner / pgTAP) in every phase that adds
  tables: user A can't read or change user B's rows; a guest can't read
  registered users' data; **an admin with any role and MFA can't read any `app`
  table**; `anon` can read only published content; admin functions refuse
  sessions without `aal2`.
- Admin: invite-only, MFA enforced in the database, every change in the
  insert-only `audit_log`.
- Secrets: only the publishable key in the browser (the app refuses to connect if
  given a secret key); service-role, Anthropic and VAPID keys only as Edge
  Function secrets; `.env.local` and `supabase/functions/.env` are git-ignored.
- Abuse: CAPTCHA on sign-up and anonymous sign-in; rate limits on
  `log_events`, `sync_push` and `rabbi-ask`; Rabbi quotas and global caps.
- Input limits in the database match the app's (name ≤ 40, description ≤ 120,
  note length cap, question ≤ 1,000 characters).
- **Honest limit:** project owners and the service role can technically read all
  rows in Postgres. The approved release protects private text with RLS and by
  never giving admins a path to it; client-side encryption remains a later option.
- Two Supabase projects, **dev** (the existing one) then **prod**, both in EU West (Ireland). Schema changes only
  as migration files in `supabase/migrations/`, reviewed before they're applied,
  and never destructive without a separate approval.
- Backups: free projects get daily backups; point-in-time recovery is paid. Decide
  before launch.

---

## 10. How the backend plugs into the existing code

Built in Phase 0:

- `src/services/` holds everything that needs the browser or the backend:
  `supabase.js` (the one client, publishable key only), `nav.js` (back button),
  `notify.js`, `platform.js` (device capabilities), and `index.js`, which assembles
  them. Later phases add `auth.js`, `sync.js`, `events.js`, `content.js`,
  `rabbi.js`, `push.js` and `admin.js` there.
- The entry files create the services once and pass them as a prop:
  `<Main services={services} />`, `<Admin services={services} />`.
- The design logic calls them through a guarded bridge (`this.svc()` returns
  `this.props.services` or `null`). On the design canvas there are no services,
  and the simulated behaviour runs exactly as before. With services but no
  Supabase keys, the app also runs on its simulated data.
- Design changes are made in `design/*.dc.html` and converted with
  `npm run convert`.

New screens or states the backend needs that **aren't in the design yet**, to be
designed and approved in the phase that needs them: admin sign-in, MFA set-up
and code entry, invite acceptance (Phase 1); email confirmation, password reset,
sign-in errors, guest-to-account merge prompt (Phase 1–2); sync status and
offline indicator (Phase 2); content editor (Phase 3); Rabbi states from
[§7.6](#76-interface-states-that-need-design-first) (Phase 5); install guide and
notification permission states (Phase 6).

---

## 11. Cross-platform experience

One codebase for Android phones, iPhones, tablets and desktop browsers.
Differences are handled by feature detection and small adaptations.

### 11.1 Testing status

| Platform | How it's tested | Status |
| --- | --- | --- |
| Desktop Chrome | Automated (`npm test`) | Tested in Phase 0 |
| Android phones (360–412 px wide), Android landscape, tablet | Automated in Chrome with Android device emulation; your own Android phone | Emulation tested in Phase 0; your phone test pending |
| iPhone sizes | Chrome with iPhone screen size and user agent only | **Preliminary only. Real iPhone Safari testing is outstanding.** Emulation doesn't reproduce Safari's engine, the notch or home indicator, the keyboard, audio rules or install behaviour. |
| Desktop Safari, Firefox, Edge | Not yet | Planned before launch |

### 11.2 Layout and screen sizes

| # | Issue | Fix | Phase 0 status |
| --- | --- | --- | --- |
| L1 | Fixed 390×844 canvas scaled to fit; shrinks when the keyboard opens | Phones, tablets and small windows use a **fluid** layout at real size; desktop keeps the approved framed view. The design reads `--rh-*` CSS variables that default to the framed values | **Done**, tested in emulation |
| L2 | Hard-coded status-bar (44 px) and home-indicator (18 px) space | Two variables, `--rh-top` and `--rh-bot`, from `env(safe-area-inset-*)` with minimums of 16 px and 8 px; framed view keeps 44/18 exactly | **Done**; notch and Dynamic Island not verifiable without an iPhone |
| L3 | Keyboard covering the Rabbi composer and fields | Android: viewport `interactive-widget=resizes-content`. Both: the app follows `visualViewport`, so it shrinks to the visible area above the keyboard | **Done in code; not testable in emulation.** Check on your Android phone; iPhone outstanding |
| L4 | iPhone zooms into fields under 16 px (three were 15 px) | Set to 16 px | **Done** (automated check added) |
| L5 | Landscape phones | Centred phone-width column (max 480 px), side safe areas | **Done** |
| L6 | Tablets | Same centred column; a two-pane tablet layout would be new design work | **Done** (centred column) |
| L7 | Admin dashboard on smaller screens | No sideways scrolling at desktop, tablet or phone width. On phones the side menu stacks above the content, as the design specifies; a collapsible menu would be a design change ([§13](#13-open-questions)) | **Checked**, no change |

### 11.3 Touch and navigation

| # | Issue | Fix | Phase 0 status |
| --- | --- | --- | --- |
| T1 | Android back button / gesture and browser Back left the app | `services.nav`: Back closes the top layer (drawer, sheet, verse selection, Rabbi, sub-page, then tab → Home), using the same actions as the on-screen Back/Close buttons. A running prayer session ignores Back, so it ends only from its own controls (as designed) | **Done**, tested in emulation |
| T2 | Pull-to-refresh / rubber-band dragging the whole app | `overscroll-behavior` on the page and scroll areas | **Done** |
| T3 | Sticky hover on touch | The app has no hover styles that matter; nothing needed | Checked |
| T4 | System long-press callout over verse selection | Turned off on verse text only (`-webkit-touch-callout: none`) | **Done** |
| T5 | Vibration unavailable on iPhone | Never relied on | Noted |

### 11.4 Audio and media

| Feature | iPhone (Safari) | Android (Chrome) | Plan | Phase 0 status |
| --- | --- | --- | --- | --- |
| Audio Bible (device voice) | Must start from a tap; stops when locked or backgrounded | Usually stops in background | Starts from a tap already; background listening needs recorded audio or native | Unchanged; documented |
| Focus sounds (Web Audio) | Starts suspended; muted by the silent switch; suspended in background | May pause in background | Resume on play (already) **and when returning to the app**; ask Safari to play through the silent switch (`navigator.audioSession`) where supported | **Done in code**; iPhone behaviour unverified |
| Recorded audio (future) | `<audio>` keeps playing when locked | Same | Use `<audio>` for all recorded media | Phase 5+ |
| Lock-screen controls | Media Session supported | Supported | Already used; check on devices | Android check pending |
| Keep screen awake (prayer) | Recent iOS, HTTPS only | HTTPS only | Use where available; `npm run dev:phone` gives HTTPS for testing | HTTPS testing mode added |
| Full screen (prayer) | Not available for pages on iPhone | Supported | Use where available | Unchanged |

### 11.5 Installable app and offline (Phase 6)

Manifest with standard and maskable icons, `apple-touch-icon`; install button
where the browser offers one (Chrome, Edge) and short "Share → Add to Home
Screen" steps in iPhone Safari; a service worker caching the app shell, fonts and
opened Bible text; RHEMA asks for persistent storage, because Safari may clear
stored data after about 7 days without a visit when RHEMA isn't installed.

### 11.6 Platform limits and proposed solutions

| Need | iPhone (web) | Android (web) | Solution |
| --- | --- | --- | --- |
| Reminders with the app closed | Push only when installed | Push in browser or installed | Server push; native later for local reminders |
| Prayer lockdown | Impossible on the web, and even native apps can't force it (Guided Access is user-enabled; Screen Time APIs need Apple approval) | Impossible on the web; native can use screen pinning | Web: full screen where possible, keep screen awake, leave detection (built). iPhone: guide users to Focus or Guided Access. Native Android later: screen pinning |
| Audio with screen off | Device voice stops; `<audio>` continues | Similar | Recorded narration, or native |

---

## 12. Implementation sequence

Every phase ends with: a clear deliverable, automated tests, your test on Android
and desktop, a written report, and **your approval before the next phase**.

| Phase | Deliverable | Tests | Review point |
| --- | --- | --- | --- |
| **0. Foundations and cross-platform layout** | Supabase CLI and migration folder; secure env setup; services bridge; fluid layout, safe areas, keyboard, back navigation, overscroll, audio resume, 16 px fields; HTTPS phone-testing mode | `npm test`: 45 layout / navigation / connection / error checks across desktop, Android, iPhone-size, landscape, tablet; admin at three widths | You test on Android and desktop. Done: the existing dev project (Ireland) is connected and verified |
| **1. Authentication and accounts** | Migrations for schemas, grants, `profiles`, `user_settings`, `admin_users`, `audit_log`; anonymous guest sign-in; email sign-up as identity linking; sign-in/out; delete account; avatars bucket; admin invite, MFA and sign-in gate | SQL policy tests (incl. "admin can't read `app`"); sign-up keeps the same user id; admin functions refuse without MFA | Designs for new auth screens approved first; you test guest → account on your phone |
| **2. Personal data synchronisation** | All `app` tables, outbox, `sync_push`/`sync_pull`, per-type conflict rules, local data migration, guest-to-account merge | Two simulated devices editing offline then syncing; note conflict keeps both texts; no local data lost | You test phone ↔ laptop |
| **3. Content management** | `content` schema seeded from today's items, app reads published content with offline fallback, admin content screens, media bucket | Publish → visible in app; drafts invisible to users; editor can't publish | Content editor designs approved first |
| **4. Analytics** | Event queue, `log_events` allow-list, rollups, admin functions replacing `buildSample()` | Events with text fields are rejected; dashboards match seeded test data | Dashboard figures reviewed |
| **5. Rabbi** | `rabbi-ask`, `rabbi_reserve`/`rabbi_status`, `rabbi_config`, usage and cost tracking, global safeguards, Rabbi Management | Limits enforced server-side (3 / 10), concurrent requests can't exceed limits, caps pause Rabbi, no text in usage logs | Rabbi interface states designed first; Anthropic key provided; guardrail wording approved |
| **6. PWA, offline and notifications** | Manifest, icons, install flows, service worker, offline Bible, push and reminders | Offline reading; reminders arrive with the app closed (Android) | Install guide designs approved |
| **7. Hardening and production** | Rate limits, retention jobs, anonymous-user cleanup, backups plan, prod project (EU West, Ireland), security review | Full policy test suite on prod schema | Launch readiness review |
| **8. Native apps (optional)** | Capacitor wrapper of the same code | Store builds | After the web app is stable |

---

### Phase 1 progress (1 December 2026)

Built and tested locally (`npm run test:db`, `npm test`):
- Migrations `20261201130000_foundation`, `…130100_accounts`, `…130200_admin`:
  schemas `api` / `app` / `admin` with explicit grants; `app.profiles` and
  `app.user_settings` (owner-only RLS, column-level update rights, rows created
  for new and existing users); `admin.admin_users`, insert-only
  `admin.audit_log`, role + MFA (`aal2`) checks; `api.my_profile`,
  `api.my_settings`, `api.delete_my_account`, `api.admin_me`,
  `api.admin_users_list`, `api.admin_set_user_status`.
- `src/services/auth.js`: guest (anonymous) session, registration by linking an
  email to the guest (code confirmation, then password), sign-in, sign-out to a
  fresh guest, delete account, profile name and email changes.
- The existing account sheet and profile use it. One addition needs design
  review: the **"Confirm your email" code step** in the same sheet (same title,
  field and button styles).

Not yet: migrations applied to the live project; admin sign-in and MFA screens
(need design); CAPTCHA on guest sign-in; avatars bucket (photos stay on the
device for now); merging guest data when signing in to a different existing
account (Phase 2, with sync).

## 13. Open questions

None of these block Phase 0.

1. **Rabbi daily reset**: midnight in the user's timezone (proposed) or a fixed time for everyone?
2. **Signing in to an existing account on a device with guest data**: merge automatically, or ask first (proposed: ask)? Needs a small design.
3. **Admin menu on phones**: keep the stacked menu as designed, or design a collapsible one?
4. **Premium**: limits and how premium is granted, when you're ready.
5. **MFA and plan**: confirm authenticator-app MFA on your Supabase plan before Phase 1.

## 14. Dependencies and credentials

| Dependency | Needed by | Status |
| --- | --- | --- |
| Supabase dev project (EU West, Ireland) | Phase 0 review / Phase 1 | **Connected**: URL and publishable key in `.env.local` (not committed); connection verified |
| Anonymous sign-ins enabled on the dev project | Phase 1 | **Currently off** in the project's Authentication settings; to be switched on at the start of Phase 1 |
| Supabase CLI | Phase 0 | Installed in the project (`npx supabase`) |
| `@supabase/supabase-js` | Phase 0 | Installed |
| HTTPS for phone testing | Phase 0 | `npm run dev:phone` (self-signed certificate) |
| An Android phone; desktop browsers | Every phase | Available |
| An iPhone (and ideally a Mac) | Before launch | **Not available**: iPhone testing outstanding |
| Cloudflare Turnstile site key | Phase 1 | Needed then (free) |
| SMTP email provider | Before launch | Needed then |
| Anthropic API key with billing and a spending limit | Phase 5 | Needed then (Edge Function secret only) |
| VAPID keys | Phase 6 | Generated then |
| Bible / audio licences | Optional | Per publisher |
| Privacy policy, support email, deletion page | Launch | Needed then |
