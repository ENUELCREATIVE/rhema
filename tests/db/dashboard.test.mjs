// Database tests for the admin dashboard data (stage 2).
// Run: npm run test:db
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createUser, as, refused } from './harness.mjs';

let db;
before(async () => { ({ db } = await createDb()); });
const rows = async (tx, sql, params) => (await tx.query(sql, params)).rows;

async function owner(email = 'owner@example.com') {
  const id = await createUser(db, { email, name: 'Owner' });
  await db.query(`insert into admin.admin_users (user_id, email, role) values ($1, $2, 'owner')`, [id, email]);
  return id;
}

test('record_activity: one row per day, last active updated, guests included', async () => {
  const guest = await createUser(db);
  await as(db, { id: guest, anonymous: true }, (tx) => tx.query('select api.record_activity()'));
  await as(db, { id: guest, anonymous: true }, (tx) => tx.query('select api.record_activity()'));
  const days = (await db.query('select count(*)::int n from analytics.user_days where user_id = $1', [guest])).rows[0].n;
  assert.equal(days, 1, 'calling twice on one day keeps one row');
  const last = (await db.query('select last_active_at from app.profiles where user_id = $1', [guest])).rows[0].last_active_at;
  assert.ok(last, 'last_active_at is set');
});

test('record_activity: only for the caller; visitors not signed in are refused', async () => {
  const a = await createUser(db, { email: 'act-a@example.com' });
  const b = await createUser(db, { email: 'act-b@example.com' });
  await as(db, { id: a }, (tx) => tx.query('select api.record_activity()'));
  assert.equal((await db.query('select count(*)::int n from analytics.user_days where user_id = $1', [b])).rows[0].n, 0);
  assert.ok(await refused(as(db, 'anon', (tx) => tx.query('select api.record_activity()'))));
});

test('app users cannot read the activity log directly', async () => {
  const a = await createUser(db, { email: 'act-c@example.com' });
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query('select * from analytics.user_days'))));
  assert.ok(await refused(as(db, 'anon', (tx) => tx.query('select * from analytics.user_days'))));
});

test('admin_dashboard needs an admin role AND two-step sign-in', async () => {
  const o = await owner('dash-owner1@example.com');
  const plain = await createUser(db, { email: 'dash-plain@example.com' });
  assert.ok(await refused(as(db, { id: plain, aal: 'aal2' }, (tx) => tx.query('select api.admin_dashboard()'))));
  await assert.rejects(as(db, { id: o, aal: 'aal1' }, (tx) => tx.query('select api.admin_dashboard()')), /mfa_required/);
  assert.ok(await refused(as(db, 'anon', (tx) => tx.query('select api.admin_dashboard()'))));
  const r = await as(db, { id: o, aal: 'aal2' }, (tx) => rows(tx, 'select api.admin_dashboard() d'));
  assert.ok(r[0].d.users.length > 0);
});

test('admin_dashboard returns real accounts, activity days and devices, and nothing private', async () => {
  const o = await owner('dash-owner2@example.com');
  const reader = await createUser(db, { email: 'reader2@example.com', name: 'Ruth Reader' });
  await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [reader]);
  const guest = await createUser(db);
  // Activity: today and 3 days ago for the reader; a phone session.
  await db.query(`insert into analytics.user_days (user_id, day) values ($1, (now() at time zone 'utc')::date), ($1, (now() at time zone 'utc')::date - 3)`, [reader]);
  await db.query(`insert into auth.sessions (user_id, user_agent) values ($1, 'Mozilla/5.0 (Linux; Android 14; Infinix X6528) Chrome/131 Mobile')`, [reader]);
  // Private content the dashboard must never include.
  await db.query(`update app.user_settings set reader = '{"secretNote":"do not show"}' where user_id = $1`, [reader]);

  const d = (await as(db, { id: o, aal: 'aal2' }, (tx) => rows(tx, 'select api.admin_dashboard(30) d')))[0].d;
  const r = d.users.find((u) => u.uid === reader);
  assert.equal(r.name, 'Ruth Reader');
  assert.equal(r.email, 'reader2@example.com');
  assert.equal(r.verified, true);
  assert.equal(r.is_guest, false);
  assert.equal(r.device, 'Android phone');
  assert.deepEqual(r.act, [0, 3]);
  const g = d.users.find((u) => u.uid === guest);
  assert.equal(g.is_guest, true);
  assert.equal(g.email, '', 'guests show no email');
  assert.equal(g.name, 'Guest');
  // Exactly these fields per user: account facts and activity days only.
  assert.deepEqual(Object.keys(r).sort(), ['act', 'created_at', 'device', 'email', 'is_guest', 'last_active_at', 'name', 'status', 'uid', 'username', 'verified']);
  assert.ok(!JSON.stringify(d).includes('do not show'), 'settings and private content never included');
  assert.ok(d.totals.users >= 3 && d.totals.guests >= 1 && d.totals.registered >= 2);
});

test('activity older than the requested window is left out', async () => {
  const o = await owner('dash-owner3@example.com');
  const u = await createUser(db, { email: 'old-activity@example.com' });
  await db.query(`insert into analytics.user_days (user_id, day) values ($1, (now() at time zone 'utc')::date - 40), ($1, (now() at time zone 'utc')::date - 5)`, [u]);
  const d = (await as(db, { id: o, aal: 'aal2' }, (tx) => rows(tx, 'select api.admin_dashboard(30) d')))[0].d;
  assert.deepEqual(d.users.find((x) => x.uid === u).act, [5]);
});

test('deleting an account removes its activity rows too', async () => {
  const u = await createUser(db, { email: 'leaving@example.com' });
  await as(db, { id: u }, (tx) => tx.query('select api.record_activity()'));
  await as(db, { id: u }, (tx) => tx.query('select api.delete_my_account()'));
  assert.equal((await db.query('select count(*)::int n from analytics.user_days where user_id = $1', [u])).rows[0].n, 0);
});

test('every table in the analytics schema has Row Level Security enabled', async () => {
  const r = (await db.query(`select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'analytics' and c.relkind = 'r'`)).rows;
  assert.ok(r.length >= 1);
  for (const t of r) assert.equal(t.relrowsecurity, true, t.relname);
});
