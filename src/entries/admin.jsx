import React from 'react';
import { mount } from './mount.js';
import Admin from '../generated/Admin.jsx';
import { createAdminClient } from '../services/supabase.js';
import { createAdmin } from '../services/admin.js';
import { notify } from '../services/notify.js';
import { detectPlatform } from '../services/platform.js';
import { reportBackend } from '../services/index.js';

// The admin dashboard gets its own services: its own Supabase sign-in store
// (never the app's guest session) and the sign-in gate (services.admin).
// Without Supabase settings there is no gate and the dashboard shows its
// sample view, as on the design canvas. Admin permissions are enforced by the
// database (Owner role + two-step sign-in), not only by this page.
const services = {
  admin: createAdmin(createAdminClient()),
  platform: detectPlatform(),
  notify,
};

reportBackend();
mount(<Admin services={services} />);
