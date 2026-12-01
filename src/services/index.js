// The services bridge: everything the design logic may call that needs the
// real browser or the backend. Entry files pass this object to the generated
// components as the `services` prop. On the design canvas there is no such
// prop, and the design keeps its simulated behaviour.
//
// Phase 0 provides: backend status (no data calls yet), back navigation,
// notifications and platform info. Later phases add auth, sync, events,
// content and Rabbi here, without changing how components receive it.
import { supabase, backendStatus, checkConnection } from './supabase.js';
import { createNav } from './nav.js';
import { notify } from './notify.js';
import { detectPlatform } from './platform.js';

// Runs the read-only connection check once per page load and records the
// result as <html data-backend="connected | unavailable | not-configured">,
// for diagnostics and tests. No keys or URLs are written to the page.
function reportBackend() {
  const root = document.documentElement;
  root.dataset.backend = 'checking';
  checkConnection().then((r) => {
    root.dataset.backend = r.ok ? 'connected' : r.reason === 'not-configured' ? 'not-configured' : 'unavailable';
    if (!r.ok && r.reason !== 'not-configured') console.warn('RHEMA: backend not reachable', r.reason, r.status || '');
  });
}

export function createServices() {
  reportBackend();
  return {
    supabase,
    backend: { ...backendStatus(), check: checkConnection },
    platform: detectPlatform(),
    nav: createNav(),
    notify,
  };
}
