// Database tests for Phase 1: accounts, user isolation and admin access.
// Run: npm run test:db
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createUser, as, refused } from './harness.mjs';

let db;
before(async () => { ({ db } = await createDb()); });

const one = async (tx, sql, params) => (await tx.query(sql, params)).rows;

test('every new user (guest or registered) gets a profile and settings row', async () => {
  const guest = await createUser(db);
  const reg = await createUser(db, { email: 'ruth@example.com', name: 'Ruth' });
  const rows = (await db.query('select user_id, is_guest, display_name from app.profiles where user_id = any($1)', [[guest, reg]])).rows;
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.user_id === guest).is_guest, true);
  const r = rows.find((x) => x.user_id === reg);
  assert.equal(r.is_guest, false);
  assert.equal(r.display_name, 'Ruth');
  const s = (await db.query('select count(*)::int n from app.user_settings where user_id = any($1)', [[guest, reg]])).rows[0].n;
  assert.equal(s, 2);
});

test('a guest who registers keeps the same user id and becomes registered', async () => {
  const id = await createUser(db);
  await as(db, { id, anonymous: true }, (tx) => tx.query(`update api.my_profile set display_name = 'Tunde'`));
  await db.query('update auth.users set is_anonymous = false, email = $2 where id = $1', [id, 'tunde@example.com']);
  const p = (await db.query('select is_guest, display_name from app.profiles where user_id = $1', [id])).rows[0];
  assert.deepEqual(p, { is_guest: false, display_name: 'Tunde' });
});

test('users see only their own profile and settings', async () => {
  const a = await createUser(db, { email: 'a@example.com', name: 'A' });
  const b = await createUser(db, { email: 'b@example.com', name: 'B' });
  const seen = await as(db, { id: a }, (tx) => one(tx, 'select user_id from app.profiles'));
  assert.deepEqual(seen.map((r) => r.user_id), [a]);
  const viaApi = await as(db, { id: a }, (tx) => one(tx, 'select user_id from api.my_profile'));
  assert.deepEqual(viaApi.map((r) => r.user_id), [a]);
  const settings = await as(db, { id: a }, (tx) => one(tx, 'select user_id from api.my_settings'));
  assert.deepEqual(settings.map((r) => r.user_id), [a]);
  // Selecting B directly returns nothing.
  const bRows = await as(db, { id: a }, (tx) => one(tx, 'select * from app.profiles where user_id = $1', [b]));
  assert.equal(bRows.length, 0);
});

test("users can't change someone else's profile", async () => {
  const a = await createUser(db, { email: 'c@example.com', name: 'C' });
  const b = await createUser(db, { email: 'd@example.com', name: 'D' });
  await as(db, { id: a }, (tx) => tx.query(`update app.profiles set display_name = 'hacked' where user_id = $1`, [b]));
  const name = (await db.query('select display_name from app.profiles where user_id = $1', [b])).rows[0].display_name;
  assert.equal(name, 'D');
});

test('users can edit their own name, but not their status or guest flag', async () => {
  const a = await createUser(db, { email: 'e@example.com', name: 'E' });
  await as(db, { id: a }, (tx) => tx.query(`update api.my_profile set display_name = 'Esther'`));
  assert.equal((await db.query('select display_name from app.profiles where user_id = $1', [a])).rows[0].display_name, 'Esther');
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query(`update app.profiles set status = 'active' where user_id = $1`, [a]))));
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query(`update api.my_profile set is_guest = false`))));
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query(`insert into app.profiles (user_id) values (gen_random_uuid())`))));
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query(`delete from app.profiles where user_id = $1`, [a]))));
});

test('database limits match the app (name ≤ 40, settings must be objects)', async () => {
  const a = await createUser(db, { email: 'f@example.com' });
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query(`update api.my_profile set display_name = $1`, ['x'.repeat(41)]))));
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query(`update api.my_settings set reader = '[1,2]'::jsonb`))));
  await as(db, { id: a }, (tx) => tx.query(`update api.my_settings set reader = '{"size":20}'::jsonb`));
  const r = (await db.query('select reader from app.user_settings where user_id = $1', [a])).rows[0].reader;
  assert.deepEqual(r, { size: 20 });
});

test('signed-out visitors (anon) can read nothing', async () => {
  await createUser(db, { email: 'g@example.com' });
  assert.ok(await refused(as(db, 'anon', (tx) => tx.query('select * from api.my_profile'))));
  assert.ok(await refused(as(db, 'anon', (tx) => tx.query('select * from app.profiles'))));
  assert.ok(await refused(as(db, 'anon', (tx) => tx.query('select * from admin.admin_users'))));
  assert.ok(await refused(as(db, 'anon', (tx) => tx.query('select api.delete_my_account()'))));
});

test('app users cannot reach the admin schema at all', async () => {
  const a = await createUser(db, { email: 'h@example.com' });
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query('select * from admin.admin_users'))));
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query('select * from admin.audit_log'))));
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query(`insert into admin.admin_users (user_id, email, role) values ($1, 'x', 'owner')`, [a]))));
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query('select admin.current_admin_role()'))));
});

async function makeAdmin(role, email) {
  const id = await createUser(db, { email, name: role });
  await db.query('insert into admin.admin_users (user_id, email, role) values ($1, $2, $3)', [id, email, role]);
  return id;
}

test('admins have no access to private user rows', async () => {
  const owner = await makeAdmin('owner', 'owner@example.com');
  const user = await createUser(db, { email: 'private@example.com', name: 'Private' });
  // Even with MFA, an owner sees only their own profile and settings rows.
  const profiles = await as(db, { id: owner, aal: 'aal2' }, (tx) => one(tx, 'select user_id from app.profiles'));
  assert.deepEqual(profiles.map((r) => r.user_id), [owner]);
  const settings = await as(db, { id: owner, aal: 'aal2' }, (tx) => one(tx, 'select user_id from app.user_settings where user_id = $1', [user]));
  assert.equal(settings.length, 0);
});

test('admin functions require an admin role AND two-factor (aal2)', async () => {
  const admin = await makeAdmin('admin', 'admin1@example.com');
  const user = await createUser(db, { email: 'plain@example.com' });
  // Not an admin: refused.
  assert.ok(await refused(as(db, { id: user, aal: 'aal2' }, (tx) => tx.query('select * from api.admin_users_list()'))));
  // Admin without MFA: refused.
  await assert.rejects(as(db, { id: admin, aal: 'aal1' }, (tx) => tx.query('select * from api.admin_users_list()')), /mfa_required/);
  // Admin with MFA: allowed, and only account columns come back.
  const rows = await as(db, { id: admin, aal: 'aal2' }, (tx) => tx.query('select * from api.admin_users_list()'));
  assert.ok(rows.rows.length > 0);
  assert.deepEqual(rows.fields.map((f) => f.name).sort(),
    ['created_at', 'display_name', 'email', 'is_guest', 'last_active_at', 'status', 'user_id', 'username']);
});

test('admin_me tells the dashboard the role and MFA state, and nothing else', async () => {
  const analyst = await makeAdmin('analyst', 'analyst@example.com');
  const plain = await createUser(db, { email: 'plain2@example.com' });
  const me = await as(db, { id: analyst, aal: 'aal1' }, (tx) => one(tx, 'select * from api.admin_me()'));
  assert.deepEqual(me, [{ role: 'analyst', mfa_verified: false }]);
  const notAdmin = await as(db, { id: plain }, (tx) => one(tx, 'select * from api.admin_me()'));
  assert.deepEqual(notAdmin, [{ role: null, mfa_verified: false }]);
});

test('only Owner/Admin can change account status; every change is audited', async () => {
  const admin = await makeAdmin('admin', 'admin2@example.com');
  const analyst = await makeAdmin('analyst', 'analyst2@example.com');
  const user = await createUser(db, { email: 'target@example.com' });
  await assert.rejects(as(db, { id: analyst, aal: 'aal2' }, (tx) => tx.query(`select api.admin_set_user_status($1, 'suspended', 'spam')`, [user])), /forbidden/);
  await assert.rejects(as(db, { id: admin, aal: 'aal2' }, (tx) => tx.query(`select api.admin_set_user_status($1, 'suspended', '')`, [user])), /reason_required/);
  await as(db, { id: admin, aal: 'aal2' }, (tx) => tx.query(`select api.admin_set_user_status($1, 'suspended', 'Reported spam')`, [user]));
  assert.equal((await db.query('select status from app.profiles where user_id = $1', [user])).rows[0].status, 'suspended');
  const log = (await db.query(`select admin_id, action, target, reason, details from admin.audit_log where target = $1`, [user])).rows;
  assert.equal(log.length, 1);
  assert.equal(log[0].admin_id, admin);
  assert.deepEqual(log[0].details, { from: 'active', to: 'suspended' });
});

test('the audit log cannot be edited or deleted, even by the database owner', async () => {
  await db.query(`insert into admin.audit_log (action) values ('test.entry')`);
  await assert.rejects(db.query(`update admin.audit_log set action = 'changed'`), /insert-only/);
  await assert.rejects(db.query(`delete from admin.audit_log`), /insert-only/);
});

test('a disabled admin loses access', async () => {
  const admin = await makeAdmin('owner', 'gone@example.com');
  await db.query('update admin.admin_users set disabled_at = now() where user_id = $1', [admin]);
  assert.ok(await refused(as(db, { id: admin, aal: 'aal2' }, (tx) => tx.query('select * from api.admin_users_list()'))));
});

test('deleting my account removes the user and all their rows; others untouched', async () => {
  const a = await createUser(db, { email: 'leave@example.com' });
  const b = await createUser(db, { email: 'stay@example.com' });
  await as(db, { id: a }, (tx) => tx.query('select api.delete_my_account()'));
  assert.equal((await db.query('select count(*)::int n from auth.users where id = $1', [a])).rows[0].n, 0);
  assert.equal((await db.query('select count(*)::int n from app.profiles where user_id = $1', [a])).rows[0].n, 0);
  assert.equal((await db.query('select count(*)::int n from app.user_settings where user_id = $1', [a])).rows[0].n, 0);
  assert.equal((await db.query('select count(*)::int n from app.profiles where user_id = $1', [b])).rows[0].n, 1);
});

test('users who existed before the migrations get profiles too (existing project)', async () => {
  const { db: fresh } = await createDb({
    beforeMigrations: (d) => d.exec(`
      insert into auth.users (id, email, is_anonymous, raw_user_meta_data) values
        ('11111111-1111-1111-1111-111111111111', 'early@example.com', false, '{"display_name":"Early"}'),
        ('22222222-2222-2222-2222-222222222222', null, true, '{}');`),
  });
  const rows = (await fresh.query('select user_id, display_name, is_guest from app.profiles order by user_id')).rows;
  assert.deepEqual(rows, [
    { user_id: '11111111-1111-1111-1111-111111111111', display_name: 'Early', is_guest: false },
    { user_id: '22222222-2222-2222-2222-222222222222', display_name: null, is_guest: true },
  ]);
  assert.equal((await fresh.query('select count(*)::int n from app.user_settings')).rows[0].n, 2);
  await fresh.close();
});

test('account status: each user learns only whether THEY have a password', async () => {
  const noPass = await createUser(db, { email: 'linkonly@example.com' });
  await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [noPass]);
  const withPass = await createUser(db, { email: 'haspass@example.com' });
  await db.query(`update auth.users set email_confirmed_at = now(), encrypted_password = '$2a$10$fakehashfakehashfakehash' where id = $1`, [withPass]);
  const guest = await createUser(db);
  const status = (who) => as(db, who, (tx) => one(tx, 'select * from api.my_account_status()'));
  assert.deepEqual(await status({ id: noPass }), [{ has_password: false, email_confirmed: true, is_guest: false }]);
  assert.deepEqual(await status({ id: withPass }), [{ has_password: true, email_confirmed: true, is_guest: false }]);
  assert.deepEqual(await status({ id: guest, anonymous: true }), [{ has_password: false, email_confirmed: false, is_guest: true }]);
  // Exactly one row, always the caller's; the hash itself is never returned.
  const cols = await as(db, { id: withPass }, (tx) => tx.query('select * from api.my_account_status()'));
  assert.deepEqual(cols.fields.map((f) => f.name).sort(), ['email_confirmed', 'has_password', 'is_guest']);
  assert.ok(await refused(as(db, 'anon', (tx) => tx.query('select * from api.my_account_status()'))));
});

test('every table in app and admin has Row Level Security enabled', async () => {
  const rows = (await db.query(`
    select n.nspname || '.' || c.relname as t, c.relrowsecurity as rls
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'r' and n.nspname in ('app', 'admin', 'api')`)).rows;
  assert.ok(rows.length >= 4);
  for (const r of rows) assert.equal(r.rls, true, `${r.t} must have RLS enabled`);
});

test('api functions run with a fixed, empty search_path (no hijacking)', async () => {
  const rows = (await db.query(`
    select p.proname, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('api', 'app', 'admin')`)).rows;
  for (const r of rows) {
    assert.ok((r.proconfig || []).includes('search_path=""'), `${r.proname} must set search_path`);
  }
});
