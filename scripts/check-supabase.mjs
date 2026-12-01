// Read-only readiness check of the live Supabase project (npm run check:supabase).
// Uses only the publishable key from .env.local. It creates no users and
// changes nothing: it reads public settings and makes requests that a
// correctly configured project must refuse.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const envFile = path.join(root, '.env.local');
if (!fs.existsSync(envFile)) {
  console.log('No .env.local: copy .env.example and fill in the project URL and publishable key.');
  process.exit(1);
}
const env = Object.fromEntries(fs.readFileSync(envFile, 'utf8').split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const url = (env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
const key = env.VITE_SUPABASE_PUBLISHABLE_KEY || '';
const H = { apikey: key };

let failed = 0;
const report = (ok, label, fix) => {
  console.log(`${ok ? 'OK  ' : 'TODO'}  ${label}`);
  if (!ok) { failed++; if (fix) console.log(`      → ${fix}`); }
};

const health = await fetch(`${url}/auth/v1/health`, { headers: H });
report(health.ok, 'Project reachable and key accepted', 'Check VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.local.');

const settings = await (await fetch(`${url}/auth/v1/settings`, { headers: H })).json();
report(settings.external?.email === true, 'Email sign-in enabled', 'Authentication → Sign In / Providers → Email: enable.');
report(settings.external?.anonymous_users === true || settings.anonymous_users === true,
  'Anonymous (guest) sign-ins enabled', 'Authentication → Sign In / Providers → enable "Allow anonymous sign-ins".');

// The api schema must be exposed and the migrations applied. Asking for a
// profile WITHOUT signing in must be refused by permissions (not "schema not
// exposed", not "table missing").
const r = await fetch(`${url}/rest/v1/my_profile?select=user_id`, { headers: { ...H, 'Accept-Profile': 'api' } });
const body = await r.json().catch(() => ({}));
const code = body.code || '';
const exposed = code !== 'PGRST106';
report(exposed, 'Data API exposes the "api" schema', 'Project Settings → Data API → Exposed schemas: add "api" (and remove "public"). ' + (body.hint || ''));
if (!exposed) {
  console.log('SKIP  Migrations and access checks need the "api" schema exposed first.');
  failed++;
} else {
  report(code !== 'PGRST205' && code !== '42P01', 'RHEMA migrations applied (api.my_profile exists)', 'Run: npx supabase db push');
  report(r.status === 401 || r.status === 403 || code === '42501', 'Profiles refuse visitors who are not signed in', `Unexpected response ${r.status} ${code}: do not continue; report this.`);
}

// Admin functions must refuse visitors who are not signed in.
if (exposed) {
const a = await fetch(`${url}/rest/v1/rpc/admin_users_list`, { method: 'POST', headers: { ...H, 'Content-Profile': 'api', 'Content-Type': 'application/json' }, body: '{}' });
const ab = await a.json().catch(() => ({}));
report(a.status === 401 || a.status === 403 || ab.code === '42501', 'Admin functions refuse visitors who are not signed in', `Unexpected response ${a.status} ${ab.code || ''}`);
}

// The public schema should no longer be served.
const p = await fetch(`${url}/rest/v1/rhema_probe`, { headers: { ...H, 'Accept-Profile': 'public' } });
const pb = await p.json().catch(() => ({}));
report(pb.code === 'PGRST106', '"public" schema not exposed (hardening)', 'Project Settings → Data API → Exposed schemas: remove "public".');

console.log(failed ? `\n${failed} item(s) to do.` : '\nAll checks passed.');
process.exit(failed ? 1 : 0);
