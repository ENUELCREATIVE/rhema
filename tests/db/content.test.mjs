// Database tests for Admin-managed content and the Activity log.
// Run: npm run test:db
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createUser, as, refused } from './harness.mjs';

let db;
before(async () => { ({ db } = await createDb()); });
const rows = async (tx, sql, params) => (await tx.query(sql, params)).rows;

async function staff(role, email) {
  const id = await createUser(db, { email, name: role });
  await db.query(`insert into admin.admin_users (user_id, email, role) values ($1, $2, $3)`, [id, email, role]);
  return id;
}
const published = async (who) => (await as(db, who, (tx) => rows(tx, 'select api.content_published() c')))[0].c;

test('the built-in content is copied in and anyone can read it', async () => {
  const c = await published('anon');
  const count = (k) => c.filter((x) => x.kind === k).length;
  assert.equal(count('post'), 4);
  assert.equal(count('plan'), 8);
  assert.equal(count('collection'), 21);
  assert.equal(count('season'), 3);
  const d1 = c.find((x) => x.kind === 'post' && x.id === 'd1');
  assert.equal(d1.data.title, 'Light for the Next Step');
  assert.deepEqual(d1.data.ref, [18, 119, 105]);
  const guest = await createUser(db);
  assert.equal((await published({ id: guest, anonymous: true })).length, c.length);
});

test('nobody reads or writes the content table directly', async () => {
  const a = await createUser(db, { email: 'direct@example.com' });
  assert.ok(await refused(as(db, 'anon', (tx) => tx.query('select * from app.content_items'))));
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query('select * from app.content_items'))));
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query(`insert into app.content_items (kind, id) values ('post', 'x')`))));
});

test('only owners, admins and editors with two-step sign-in can change content', async () => {
  const plain = await createUser(db, { email: 'plain-c@example.com' });
  const analyst = await staff('analyst', 'analyst-c@example.com');
  const editor = await staff('editor', 'editor-c@example.com');
  const save = (who) => as(db, who, (tx) => tx.query(`select api.admin_content_save('post', 'p-x', '{"title":"X"}'::jsonb, true, 0)`));
  assert.ok(await refused(save('anon')));
  assert.ok(await refused(save({ id: plain, aal: 'aal2' })));
  assert.ok(await refused(save({ id: analyst, aal: 'aal2' })));
  await assert.rejects(save({ id: editor, aal: 'aal1' }), /mfa_required/);
  await save({ id: editor, aal: 'aal2' });
  assert.ok((await published('anon')).some((x) => x.id === 'p-x'));
});

test('drafts stay out of the app; the admin list shows them', async () => {
  const o = await staff('owner', 'owner-c1@example.com');
  await as(db, { id: o, aal: 'aal2' }, (tx) => tx.query(`select api.admin_content_save('post', 'draft-1', '{"title":"Draft"}'::jsonb, false, 0)`));
  assert.ok(!(await published('anon')).some((x) => x.id === 'draft-1'));
  const all = (await as(db, { id: o, aal: 'aal2' }, (tx) => rows(tx, 'select api.admin_content_list() c')))[0].c;
  const d = all.find((x) => x.id === 'draft-1');
  assert.equal(d.published, false);
  const analyst = await staff('analyst', 'analyst-c2@example.com');
  assert.ok(await refused(as(db, { id: analyst, aal: 'aal2' }, (tx) => tx.query('select api.admin_content_list()'))));
});

test('editing keeps the place; deleting keeps a copy in the audit log', async () => {
  const o = await staff('owner', 'owner-c2@example.com');
  const run = (sql) => as(db, { id: o, aal: 'aal2' }, (tx) => tx.query(sql));
  await run(`select api.admin_content_save('plan', 'p1', '{"title":"John, renamed","days":[[42,1]]}'::jsonb, true)`);
  const p1 = (await db.query(`select data, position from app.content_items where kind = 'plan' and id = 'p1'`)).rows[0];
  assert.equal(p1.data.title, 'John, renamed');
  assert.equal(p1.position, 0);
  await run(`select api.admin_content_delete('plan', 'p1')`);
  assert.equal((await db.query(`select count(*)::int n from app.content_items where kind = 'plan' and id = 'p1'`)).rows[0].n, 0);
  const log = (await db.query(`select action, details from admin.audit_log where target = 'plan:p1' order by id`)).rows;
  assert.deepEqual(log.map((l) => l.action), ['content.update', 'content.delete']);
  assert.equal(log[1].details.data.title, 'John, renamed');
});

test('Verse of the Day: dated ids only, and the app gets the days around today', async () => {
  const o = await staff('owner', 'owner-c3@example.com');
  const run = (sql) => as(db, { id: o, aal: 'aal2' }, (tx) => tx.query(sql));
  assert.ok(await refused(run(`select api.admin_content_save('votd', 'tomorrow', '{"ref":[42,3,16]}'::jsonb)`)));
  assert.ok(await refused(run(`select api.admin_content_save('votd', '2026-12-25', '{"ref":"John 3:16"}'::jsonb)`)));
  const today = (await db.query(`select to_char((now() at time zone 'utc')::date, 'YYYY-MM-DD') d`)).rows[0].d;
  await run(`select api.admin_content_save('votd', '${today}', '{"ref":[42,3,16]}'::jsonb)`);
  await run(`select api.admin_content_save('votd', '2001-01-01', '{"ref":[0,1,1]}'::jsonb)`);
  const v = (await published('anon')).filter((x) => x.kind === 'votd').map((x) => x.id);
  assert.deepEqual(v, [today]);
});

test('Activity log: owners and admins only, newest first, with names for account changes', async () => {
  const o = await staff('owner', 'owner-c4@example.com');
  const editor = await staff('editor', 'editor-c4@example.com');
  const u = await createUser(db, { email: 'target-c4@example.com', name: 'Tabitha' });
  await as(db, { id: o, aal: 'aal2' }, (tx) => tx.query(`select api.admin_set_user_status($1, 'suspended', 'Spam')`, [u]));
  await as(db, { id: o, aal: 'aal2' }, (tx) => tx.query(`select api.admin_content_save('post', 'log-1', '{"title":"Logged"}'::jsonb)`));
  const log = await as(db, { id: o, aal: 'aal2' }, (tx) => rows(tx, 'select * from api.admin_audit_log(50)'));
  assert.equal(log[0].action, 'content.create');
  assert.equal(log[0].admin_email, 'owner-c4@example.com');
  assert.equal(log[0].details.title, 'Logged');
  const s = log.find((l) => l.action === 'user.set_status' && l.target === u);
  assert.equal(s.target_name, 'Tabitha');
  assert.equal(s.reason, 'Spam');
  assert.ok(await refused(as(db, { id: editor, aal: 'aal2' }, (tx) => tx.query('select * from api.admin_audit_log()'))));
  assert.ok(await refused(as(db, { id: o, aal: 'aal1' }, (tx) => tx.query('select * from api.admin_audit_log()'))));
});
