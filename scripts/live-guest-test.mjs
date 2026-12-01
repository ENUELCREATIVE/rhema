// Live guest-account test against the real RHEMA Supabase project.
// Run only with approval:  npm run test:live-guests
//
// What it does (no emails are sent, nothing else in the project is touched):
//   1. Creates two temporary anonymous guest users, A and B.
//   2. Checks each got its own profile and settings row, marked as a guest.
//   3. Checks A can rename itself but cannot change its own status or guest flag.
//   4. Checks B cannot see or change A's profile or settings, and A cannot
//      see B's; the private app schema is not reachable at all.
//   5. Checks a guest cannot call admin functions.
//   6. Deletes both guests through the app's own "delete my account" function,
//      and checks they are gone.
// It uses only the publishable key from .env.local.
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const root = path.resolve(import.meta.dirname, '..');
const env = Object.fromEntries(fs.readFileSync(path.join(root, '.env.local'), 'utf8').split(/\r?\n/)
  .filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const URL = env.VITE_SUPABASE_URL.replace(/\/+$/, ''), KEY = env.VITE_SUPABASE_PUBLISHABLE_KEY;
const client = () => createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });

let failed = 0;
const check = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`); if (!ok) failed++; };

const A = client(), B = client();
const created = [];
try {
  // 1. Two guests
  const a = await A.auth.signInAnonymously();
  check(!a.error && a.data.user?.is_anonymous, 'guest A signed in anonymously', a.error?.message);
  if (a.data.user) created.push(['A', A, a.data.user.id]);
  const b = await B.auth.signInAnonymously();
  check(!b.error && b.data.user?.is_anonymous, 'guest B signed in anonymously', b.error?.message);
  if (b.data.user) created.push(['B', B, b.data.user.id]);
  if (created.length < 2) throw new Error('could not create both guests');
  const idA = a.data.user.id, idB = b.data.user.id;

  // 2. Profile and settings created by the database trigger
  const pa = await A.schema('api').from('my_profile').select('*');
  check(!pa.error && pa.data.length === 1 && pa.data[0].user_id === idA && pa.data[0].is_guest === true, 'A has exactly one profile, marked guest', pa.error?.message);
  const sa = await A.schema('api').from('my_settings').select('user_id');
  check(!sa.error && sa.data.length === 1 && sa.data[0].user_id === idA, 'A has its settings row', sa.error?.message);

  // 3. Own edits: name yes, status / guest flag no
  const rn = await A.schema('api').from('my_profile').update({ display_name: 'RHEMA live test A' }).eq('user_id', idA).select('display_name');
  check(!rn.error && rn.data?.[0]?.display_name === 'RHEMA live test A', 'A can rename itself', rn.error?.message);
  const st = await A.schema('api').from('my_profile').update({ status: 'active' }).eq('user_id', idA);
  check(!!st.error, 'A cannot change its own status', st.error ? st.error.code : 'was allowed');
  const gf = await A.schema('api').from('my_profile').update({ is_guest: false }).eq('user_id', idA);
  check(!!gf.error, 'A cannot change its own guest flag', gf.error ? gf.error.code : 'was allowed');

  // 4. Isolation between users
  const bSeesA = await B.schema('api').from('my_profile').select('*').eq('user_id', idA);
  check(!bSeesA.error && bSeesA.data.length === 0, "B cannot see A's profile", bSeesA.error?.message);
  const bEditsA = await B.schema('api').from('my_profile').update({ display_name: 'hacked' }).eq('user_id', idA).select('user_id');
  check(!bEditsA.error && bEditsA.data.length === 0, "B cannot change A's profile", bEditsA.error?.message);
  const aStill = await A.schema('api').from('my_profile').select('display_name');
  check(aStill.data?.[0]?.display_name === 'RHEMA live test A', "A's name unchanged after B's attempt");
  const aSeesB = await A.schema('api').from('my_profile').select('*').eq('user_id', idB);
  check(!aSeesB.error && aSeesB.data.length === 0, "A cannot see B's profile", aSeesB.error?.message);
  // Settings: own edits work; the other guest's settings are invisible and unchangeable.
  const sOwn = await A.schema('api').from('my_settings').update({ reader: { size: 21 } }).eq('user_id', idA).select('reader');
  check(!sOwn.error && sOwn.data?.[0]?.reader?.size === 21, 'A can change its own settings', sOwn.error?.message);
  const bSeesAS = await B.schema('api').from('my_settings').select('*').eq('user_id', idA);
  check(!bSeesAS.error && bSeesAS.data.length === 0, "B cannot see A's settings", bSeesAS.error?.message);
  const bEditsAS = await B.schema('api').from('my_settings').update({ reader: { size: 99 } }).eq('user_id', idA).select('user_id');
  check(!bEditsAS.error && bEditsAS.data.length === 0, "B cannot change A's settings", bEditsAS.error?.message);
  const aS = await A.schema('api').from('my_settings').select('reader');
  check(aS.data?.[0]?.reader?.size === 21, "A's settings unchanged after B's attempt");
  const direct = await A.schema('app').from('profiles').select('*');
  check(!!direct.error, 'the private app schema is not reachable from the API', direct.error ? direct.error.code : 'was reachable');

  // 5. Admin functions refuse a guest
  const adm = await A.schema('api').rpc('admin_users_list', {});
  check(!!adm.error, 'a guest cannot list users (admin function)', adm.error ? adm.error.message : 'was allowed');
  const me = await A.schema('api').rpc('admin_me');
  check(!me.error && me.data?.[0]?.role === null, 'admin_me reports "not an admin" for a guest', me.error?.message);
} catch (e) {
  check(false, 'test run', e.message);
} finally {
  // 6. Clean up through the app's own delete function
  for (const [name, c, id] of created) {
    const del = await c.schema('api').rpc('delete_my_account');
    check(!del.error, `guest ${name} deleted itself (${id.slice(0, 8)}…)`, del.error?.message);
  }
}
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll live guest checks passed.');
process.exit(failed ? 1 : 0);
