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

// Backend connection state for the UI and for diagnostics. Phase 0 only checks
// configuration; nothing reads or writes data yet.
export function backendStatus() {
  if (client) return { configured: true, url };
  return { configured: false, reason: problem };
}
