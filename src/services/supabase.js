// The one Supabase client for the browser. It only ever uses the PUBLIC
// (publishable / anon) key: what a user can do is decided by Row Level
// Security on the server, never by this key. Secret / service-role keys must
// never be given to Vite (anything named VITE_* ends up in the browser bundle).
import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL || '';
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '';

// Refuse keys that would grant full database access if they reached a browser.
function looksSecret(k) {
  if (k.startsWith('sb_secret_')) return true;
  const parts = k.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      return payload.role === 'service_role';
    } catch {
      return false;
    }
  }
  return false;
}

let client = null;
let problem = null;

if (!url || !key) {
  problem = 'not-configured';
} else if (looksSecret(key)) {
  problem = 'secret-key-refused';
  console.error('RHEMA: VITE_SUPABASE_PUBLISHABLE_KEY is a secret/service-role key. Use the publishable (anon) key; the backend stays disconnected.');
} else {
  client = createClient(url, key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
}

export const supabase = client;

// The admin dashboard's own client: a separate sign-in store, no guest
// sessions and no sign-in links in the URL, so an admin session can never mix
// with the app's guest session (even on localhost, where both share an origin).
let adminClient = null;
export function createAdminClient() {
  if (!client) return null;
  if (!adminClient) {
    adminClient = createClient(url, key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'rhema-admin-auth' },
    });
  }
  return adminClient;
}

// Backend connection state for the UI and for diagnostics. Phase 0 only checks
// configuration; nothing reads or writes data yet.
export function backendStatus() {
  if (client) return { configured: true, url };
  return { configured: false, reason: problem };
}

// Read-only reachability check: asks Supabase Auth whether it is up and
// whether it accepts this project's key. Creates nothing and reads no data.
export async function checkConnection() {
  if (!client) return { ok: false, reason: problem };
  try {
    const res = await fetch(`${url}/auth/v1/health`, { headers: { apikey: key } });
    if (res.ok) return { ok: true, status: res.status };
    return { ok: false, status: res.status, reason: res.status === 401 ? 'key-rejected' : 'unavailable' };
  } catch (e) {
    return { ok: false, reason: 'network', detail: String(e) };
  }
}
