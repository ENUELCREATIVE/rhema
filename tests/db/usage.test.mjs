// Database tests for usage counts and the Engagement totals.
// Run: npm run test:db
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createUser, as, refused } from './harness.mjs';

let db;
before(async () => { ({ db } = await createDb()); });

const today = async () => (await db.query(`select (now() at time zone 'utc')::date::text d`)).rows[0].d;
const ago = async (n) => (await db.query(`select ((now() at time zone 'utc')::date - $1::int)::text d`, [n])).rows[0].d;
const send = (who, events) => as(db, who, (tx) => tx.query('select api.record_usage($1::jsonb) n', [JSON.stringify(events)])).then((r) => r.rows[0].n);
async function staff(role, email) {
  const id = await createUser(db, { email, name: role });
  await db.query(`insert into admin.admin_users (user_id, email, role) values ($1, $2, $3)`, [id, email, role]);
  return id;
}
const engagement = (who, days = 30) => as(db, who, (tx) => tx.query('select api.admin_engagement($1) e', [days])).then((r) => r.rows[0].e);

test('a signed-in reader (guest too) records counts; repeated sends add up', async () => {
  const g = await createUser(db);
  const d = await today();
  assert.equal(await send({ id: g, anonymous: true }, [{ day: d, kind: 'chapter', key: '42', n: 1 }, { day: d, kind: 'chapter', key: '42', n: 1 }, { day: d, kind: 'prayer_min', key: '', n: 5 }]), 3);
  const rows = (await db.query(`select kind, key, n from analytics.usage where user_id = $1 order by kind`, [g])).rows;
  assert.deepEqual(rows, [{ kind: 'chapter', key: '42', n: 2 }, { kind: 'prayer_min', key: '', n: 5 }]);
});

test('visitors who are not signed in are refused; nobody reads the table directly', async () => {
  const d = await today();
  assert.ok(await refused(send('anon', [{ day: d, kind: 'chapter', key: '1', n: 1 }])));
  const a = await createUser(db, { email: 'usage-a@example.com' });
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query('select * from analytics.usage'))));
  assert.ok(await refused(as(db, { id: a }, (tx) => tx.query(`insert into analytics.usage (user_id, day, kind, n) values ($1, now(), 'chapter', 1)`, [a]))));
});

test('bad, old, future or unknown events are skipped; ceilings and unread are applied', async () => {
  const a = await createUser(db, { email: 'usage-b@example.com' });
  const d = await today();
  const saved = await send({ id: a }, [
    { day: await ago(30), kind: 'chapter', key: '1', n: 1 },     // too old
    { day: '2999-01-01', kind: 'chapter', key: '1', n: 1 },        // future
    { day: d, kind: 'notes', key: 'x', n: 1 },                     // unknown kind
    { day: 'yesterday', kind: 'chapter', key: '1', n: 1 },         // not a date
    { day: d, kind: 'badge', key: 'first-light', n: -1 },          // negative only for chapters
    { day: d, kind: 'chapter', key: '18', n: 5000 },               // capped at 300
    { day: await ago(3), kind: 'topic', key: 'peace', n: 1 },      // kept offline for 3 days: fine
  ]);
  assert.equal(saved, 2);
  assert.equal((await db.query(`select n from analytics.usage where user_id = $1 and kind = 'chapter'`, [a])).rows[0].n, 300);
  await send({ id: a }, [{ day: d, kind: 'chapter', key: '18', n: -1 }]);
  assert.equal((await db.query(`select n from analytics.usage where user_id = $1 and kind = 'chapter'`, [a])).rows[0].n, 299);
  assert.ok(await refused(send({ id: a }, Array.from({ length: 201 }, () => ({ day: d, kind: 'topic', key: 'joy', n: 1 })))));
});

test('Engagement: Owner, Admin and Analyst with two-step sign-in only', async () => {
  const o = await staff('owner', 'eng-owner@example.com');
  const an = await staff('analyst', 'eng-analyst@example.com');
  const ed = await staff('editor', 'eng-editor@example.com');
  const plain = await createUser(db, { email: 'eng-plain@example.com' });
  assert.ok(await engagement({ id: o, aal: 'aal2' }));
  assert.ok(await engagement({ id: an, aal: 'aal2' }));
  assert.ok(await refused(engagement({ id: ed, aal: 'aal2' })));
  assert.ok(await refused(engagement({ id: plain, aal: 'aal2' })));
  await assert.rejects(engagement({ id: o, aal: 'aal1' }), /mfa_required/);
  assert.ok(await refused(engagement('anon')));
});

test('Engagement totals, series, topics, books and streaks; no user ids', async () => {
  const fresh = await createDb();
  const fdb = fresh.db;
  const id = await createUser(fdb, { email: 'eng2-owner@example.com' });
  await fdb.query(`insert into admin.admin_users (user_id, email, role) values ($1, 'eng2-owner@example.com', 'owner')`, [id]);
  const r1 = await createUser(fdb, { email: 'r1@example.com' });
  const r2 = await createUser(fdb);
  const day = async (n) => (await fdb.query(`select ((now() at time zone 'utc')::date - $1::int)::text d`, [n])).rows[0].d;
  // Reader 1 has read on each of the last 8 days (streak 8); reader 2 read 5 days ago only (no current streak).
  for (let i = 0; i < 8; i++) await fdb.query(`insert into analytics.usage values ($1, $2::date, 'chapter', '42', 1)`, [r1, await day(i)]);
  await fdb.query(`insert into analytics.usage values ($1, $2::date, 'chapter', '18', 3)`, [r2, await day(5)]);
  await fdb.query(`insert into analytics.usage values ($1, $2::date, 'topic', 'peace', 4), ($1, $2::date, 'topic', 'joy', 1), ($1, $2::date, 'prayer', '', 2), ($1, $2::date, 'prayer_min', '', 15), ($1, $2::date, 'audio_sec', 'KJV', 600), ($1, $2::date, 'badge', 'first-light', 1)`, [r2, await day(0)]);
  const e = await as(fdb, { id, aal: 'aal2' }, (tx) => tx.query('select api.admin_engagement(30) e')).then((r) => r.rows[0].e);
  assert.equal(e.series.length, 30);
  assert.equal(e.totals.chapters, 11);
  assert.equal(e.totals.readers, 2);
  assert.equal(e.totals.prayer_min, 15);
  assert.equal(e.totals.audio_sec, 600);
  assert.equal(e.totals.badges, 1);
  assert.deepEqual(e.topics.map((t) => t.id), ['peace', 'joy']);
  assert.deepEqual(e.books, [{ book: 42, n: 8 }, { book: 18, n: 3 }]);
  assert.equal(e.streaks['7-13'], 1);
  assert.equal(Object.values(e.streaks).reduce((a, b) => a + b, 0), 1);
  assert.equal(e.series[e.series.length - 1].prayer_min, 15);
  assert.ok(!JSON.stringify(e).includes(r1) && !JSON.stringify(e).includes(r2), 'no user ids in the result');
});

test('deleting an account deletes its counts', async () => {
  const a = await createUser(db, { email: 'usage-del@example.com' });
  await send({ id: a }, [{ day: await today(), kind: 'listen', key: 'KJV', n: 1 }]);
  await db.query('delete from auth.users where id = $1', [a]);
  assert.equal((await db.query('select count(*)::int n from analytics.usage where user_id = $1', [a])).rows[0].n, 0);
});
