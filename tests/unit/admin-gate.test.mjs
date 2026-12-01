// The admin sign-in gate (src/services/admin.js) against a pretend Supabase.
// Run: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAdmin } from '../../src/services/admin.js';

// A small stand-in for supabase-js: accounts, roles, sessions and TOTP factors.
function fakeSupabase({ accounts }) {
  let session = null;
  const factors = new Map(); // email -> [{ id, status }]
  const calls = [];
  const acct = () => session && accounts[session.user.email];
  const rpcs = {
    admin_me: () => ({ data: [{ role: acct() ? acct().role || null : null, mfa_verified: session && session.aal === 'aal2' }], error: null }),
    admin_users_list: () => {
      if (!acct() || !['owner', 'admin', 'analyst'].includes(acct().role)) return { data: null, error: { message: 'forbidden', code: '42501' } };
      if (session.aal !== 'aal2') return { data: null, error: { message: 'mfa_required', code: '42501' } };
      return { data: [{ user_id: 'u1', email: 'reader@example.com', is_guest: false }], error: null };
    },
    admin_set_user_status: () => ({ data: null, error: null }),
  };
  const client = {
    calls,
    schema: () => ({ rpc: async (name, args) => { calls.push(['rpc', name, args]); return rpcs[name](args); } }),
    auth: {
      getSession: async () => ({ data: { session } }),
      signInWithPassword: async ({ email, password }) => {
        const a = accounts[email];
        if (!a || a.password !== password) return { data: {}, error: { code: 'invalid_credentials', message: 'Invalid login credentials' } };
        session = { user: { email, is_anonymous: false }, aal: 'aal1' };
        return { data: { session }, error: null };
      },
      signOut: async () => { session = null; return { error: null }; },
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: session ? session.aal : null }, error: null }),
        listFactors: async () => {
          const list = factors.get(session.user.email) || [];
          return { data: { all: list.map((f) => ({ ...f, factor_type: 'totp' })), totp: list.filter((f) => f.status === 'verified') }, error: null };
        },
        enroll: async () => {
          const f = { id: 'f' + Math.random().toString(36).slice(2), status: 'unverified' };
          factors.set(session.user.email, [...(factors.get(session.user.email) || []), f]);
          calls.push(['enroll']);
          return { data: { id: f.id, totp: { qr_code: 'data:image/svg+xml;utf-8,<svg/>', secret: 'ABCDEFGHIJKLMNOP' } }, error: null };
        },
        unenroll: async ({ factorId }) => { factors.set(session.user.email, (factors.get(session.user.email) || []).filter((f) => f.id !== factorId)); calls.push(['unenroll']); return { error: null }; },
        challengeAndVerify: async ({ factorId, code }) => {
          if (code !== '123456') return { data: null, error: { code: 'mfa_verification_failed', message: 'Invalid TOTP code entered' } };
          const f = (factors.get(session.user.email) || []).find((x) => x.id === factorId);
          if (!f) return { data: null, error: { message: 'factor not found' } };
          f.status = 'verified'; session.aal = 'aal2';
          return { data: {}, error: null };
        },
      },
    },
  };
  return client;
}

const ACCOUNTS = {
  'owner@example.com': { password: 'owner-pass-1', role: 'owner' },
  'reader@example.com': { password: 'reader-pass-1', role: null },
};

test('nobody signed in: shows the sign-in screen', async () => {
  const admin = createAdmin(fakeSupabase({ accounts: ACCOUNTS }));
  assert.equal((await admin.start()).stage, 'signin');
});

test('wrong password: clear message, still signed out', async () => {
  const admin = createAdmin(fakeSupabase({ accounts: ACCOUNTS }));
  await admin.start();
  const r = await admin.signIn({ email: 'owner@example.com', password: 'nope' });
  assert.equal(r.ok, false);
  assert.match(r.message, /don’t match/);
  assert.equal(admin.state.stage, 'signin');
});

test('an ordinary RHEMA account gets "no admin access" and no data', async () => {
  const sb = fakeSupabase({ accounts: ACCOUNTS });
  const admin = createAdmin(sb);
  await admin.start();
  await admin.signIn({ email: 'reader@example.com', password: 'reader-pass-1' });
  assert.equal(admin.state.stage, 'no-access');
  const r = await admin.listUsers();
  assert.equal(r.ok, false);
  assert.ok(!sb.calls.some((c) => c[1] === 'admin_users_list'), 'no data request is even made');
});

test('Owner, first time: must set up two-step sign-in before anything loads', async () => {
  const sb = fakeSupabase({ accounts: ACCOUNTS });
  const admin = createAdmin(sb);
  await admin.start();
  await admin.signIn({ email: 'owner@example.com', password: 'owner-pass-1' });
  assert.equal(admin.state.stage, 'mfa-setup');
  assert.equal((await admin.listUsers()).ok, false, 'no data before two-step sign-in');
  const setup = await admin.beginSetup();
  assert.ok(setup.ok && setup.qrCode.startsWith('data:image/svg') && setup.secret.length >= 16);
  const wrong = await admin.verifyCode('000000');
  assert.equal(wrong.ok, false);
  assert.match(wrong.message, /didn’t work/);
  assert.equal(admin.state.stage, 'mfa-setup');
  const right = await admin.verifyCode('123 456');
  assert.equal(right.ok, true);
  assert.equal(admin.state.stage, 'ready');
  const users = await admin.listUsers();
  assert.ok(users.ok && users.users.length === 1);
});

test('starting setup again removes the half-finished earlier attempt', async () => {
  const sb = fakeSupabase({ accounts: ACCOUNTS });
  const admin = createAdmin(sb);
  await admin.start();
  await admin.signIn({ email: 'owner@example.com', password: 'owner-pass-1' });
  await admin.beginSetup();
  await admin.beginSetup();
  assert.equal(sb.calls.filter((c) => c[0] === 'unenroll').length, 1);
});

test('Owner, later sign-ins: asks for the code (not setup), then loads', async () => {
  const sb = fakeSupabase({ accounts: ACCOUNTS });
  const admin = createAdmin(sb);
  await admin.start();
  await admin.signIn({ email: 'owner@example.com', password: 'owner-pass-1' });
  await admin.beginSetup();
  await admin.verifyCode('123456');
  await admin.signOut();
  assert.equal(admin.state.stage, 'signin');
  await admin.signIn({ email: 'owner@example.com', password: 'owner-pass-1' });
  assert.equal(admin.state.stage, 'mfa-verify');
  assert.equal((await admin.listUsers()).ok, false);
  assert.equal((await admin.verifyCode('123456')).ok, true);
  assert.equal(admin.state.stage, 'ready');
});

test('a code must be 6 digits before anything is sent', async () => {
  const sb = fakeSupabase({ accounts: ACCOUNTS });
  const admin = createAdmin(sb);
  await admin.start();
  await admin.signIn({ email: 'owner@example.com', password: 'owner-pass-1' });
  const r = await admin.verifyCode('12');
  assert.equal(r.ok, false);
  assert.match(r.message, /6-digit/);
});

test('changing a user status needs a reason', async () => {
  const admin = createAdmin(fakeSupabase({ accounts: ACCOUNTS }));
  await admin.start();
  await admin.signIn({ email: 'owner@example.com', password: 'owner-pass-1' });
  await admin.beginSetup();
  await admin.verifyCode('123456');
  assert.equal((await admin.setUserStatus('u1', 'suspended', '  ')).ok, false);
  assert.equal((await admin.setUserStatus('u1', 'suspended', 'Spam')).ok, true);
});

test('the QR code from Supabase is turned into an image every browser shows', async () => {
  const { qrImage } = await import('../../src/services/admin.js');
  const raw = 'data:image/svg+xml;utf-8,<svg xmlns="http://www.w3.org/2000/svg"><path fill="#000" d="M0 0h1v1H0z"/></svg>';
  const out = qrImage(raw);
  assert.ok(out.startsWith('data:image/svg+xml;charset=utf-8,%3Csvg'));
  assert.ok(!out.includes('#') && !out.includes('<'), 'special characters are encoded');
  assert.equal(decodeURIComponent(out.split(',')[1]), raw.split(',')[1]);
  assert.equal(qrImage('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
});
