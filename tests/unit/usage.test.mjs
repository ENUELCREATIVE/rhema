// Unit tests for the app's usage counter (src/services/usage.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUsage } from '../../src/services/usage.js';

function memStorage() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; }
function fakeClient({ session = true, fail = false } = {}) {
  const calls = [];
  return {
    calls,
    auth: { getSession: async () => ({ data: { session: session ? { user: { id: 'u' } } : null } }) },
    schema: () => ({ rpc: async (name, args) => { calls.push({ name, args }); if (fail) throw new Error('offline'); return { data: args.p_events.length, error: null }; } }),
  };
}

test('counts add up per day, kind and key, and are sent as one batch', async () => {
  const c = fakeClient(), st = memStorage();
  const u = createUsage(c, { storage: st, delay: 1e6 });
  u.track('chapter', 42); u.track('chapter', 42); u.track('chapter', 42, -1); u.track('prayer_min', '', 10); u.track('topic', 'peace');
  const r = await u.flush();
  assert.equal(r.ok, true);
  assert.equal(c.calls.length, 1);
  assert.equal(c.calls[0].name, 'record_usage');
  const ev = Object.fromEntries(c.calls[0].args.p_events.map((e) => [e.kind + ':' + e.key, e.n]));
  assert.deepEqual(ev, { 'chapter:42': 1, 'prayer_min:': 10, 'topic:peace': 1 });
  assert.deepEqual(u.pending, {});
});

test('unknown kinds and zero amounts are ignored', () => {
  const u = createUsage(fakeClient(), { storage: memStorage(), delay: 1e6 });
  u.track('notes', 'secret'); u.track('chapter', 1, 0);
  assert.deepEqual(u.pending, {});
});

test('counts are kept on the device while signed out or offline', async () => {
  const st = memStorage();
  const out = createUsage(fakeClient({ session: false }), { storage: st, delay: 1e6 });
  out.track('listen', 'KJV');
  assert.equal((await out.flush()).reason, 'signed-out');
  const off = createUsage(fakeClient({ fail: true }), { storage: st, delay: 1e6 });
  assert.equal((await off.flush()).reason, 'offline');
  const later = createUsage(fakeClient(), { storage: st, delay: 1e6 });
  assert.equal(Object.values(later.pending)[0], 1, 'kept after a reload');
  assert.equal((await later.flush()).sent, 1);
});

test('counts older than 7 days are dropped', async () => {
  const st = memStorage();
  st.setItem('rhema-usage-v1', JSON.stringify({ '2020-01-01|chapter|1': 3 }));
  const c = fakeClient();
  const u = createUsage(c, { storage: st, delay: 1e6 });
  assert.equal((await u.flush()).sent, 0);
  assert.equal(c.calls.length, 0);
});

test('no backend configured: tracking is harmless', async () => {
  const u = createUsage(null, { storage: memStorage() });
  u.track('chapter', 1);
  assert.equal((await u.flush()).ok, false);
});
