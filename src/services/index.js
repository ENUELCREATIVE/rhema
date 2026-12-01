// The services bridge: everything the design logic may call that needs the
// real browser or the backend. Entry files pass this object to the generated
// components as the `services` prop. On the design canvas there is no such
// prop, and the design keeps its simulated behaviour.
//
// Phase 0 provides: backend status (no data calls yet), back navigation,
// notifications and platform info. Later phases add auth, sync, events,
// content and Rabbi here, without changing how components receive it.
import { supabase, backendStatus } from './supabase.js';
import { createNav } from './nav.js';
import { notify } from './notify.js';
import { detectPlatform } from './platform.js';

export function createServices() {
  return {
    supabase,
    backend: backendStatus(),
    platform: detectPlatform(),
    nav: createNav(),
    notify,
  };
}
