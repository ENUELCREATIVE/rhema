// The services bridge: everything the design logic may call that needs the
// real browser or the backend. Entry files pass this object to the generated
// components as the `services` prop. On the design canvas there is no such
// prop, and the design keeps its simulated behaviour.
//
// Provides: backend status, accounts (auth), back navigation,
// notifications, platform info, installation (offline app) and content published from the Admin. Later phases add sync, events,
// content and Rabbi here, without changing how components receive it.
import { supabase, backendStatus, checkConnection } from './supabase.js';
import { createNav } from './nav.js';
import { notify } from './notify.js';
import { createAuth } from './auth.js';
import { detectPlatform } from './platform.js';
import { createInstall } from './install.js';
import { createContent } from './content.js';
import { createUsage } from './usage.js';

// Runs the read-only connection check once per page load and records the
// result as <html data-backend="connected | unavailable | not-configured">,
// for diagnostics and tests. No keys or URLs are written to the page.
export function reportBackend() {
  const root = document.documentElement;
  root.dataset.backend = 'checking';
  checkConnection().then((r) => {
    root.dataset.backend = r.ok ? 'connected' : r.reason === 'not-configured' ? 'not-configured' : 'unavailable';
    if (!r.ok && r.reason !== 'not-configured') console.warn('RHEMA: backend not reachable', r.reason, r.status || '');
  });
}

export function createServices() {
  reportBackend();
  const platform = detectPlatform();
  return {
    supabase,
    backend: { ...backendStatus(), check: checkConnection },
    platform,
    install: createInstall({ platform }),
    nav: createNav(),
    // null when Supabase isn't configured: the app then keeps its simulated accounts.
    auth: createAuth(supabase),
    notify,
    // Content published from the Admin; the app keeps its built-in content until it arrives.
    content: createContent(supabase),
    // Counts for the Admin's Engagement screen (never what was read or written).
    usage: createUsage(supabase),
  };
}
