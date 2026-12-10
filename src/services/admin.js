// RHEMA Admin: sign-in gate and data access for the admin dashboard.
//
// Nothing in the dashboard may show until `stage` is 'ready':
//   'loading'     working out who is signed in
//   'signin'      no session: email + password
//   'no-access'   signed in, but this account is not an enabled admin
//   'mfa-setup'   an admin without two-step sign-in yet: scan the QR code, enter a code
//   'mfa-verify'  an admin with two-step sign-in: enter the 6-digit code
//   'ready'       admin role AND two-step verified (aal2): load the dashboard
//
// The database enforces the same rule on every admin request (role + aal2),
// so this gate decides what is shown; it is not the only lock.

const EMAIL_RE = /^\S+@\S+\.\S+$/;

function explain(error) {
  const m = String((error && error.message) || error || '').toLowerCase();
  const code = (error && error.code) || '';
  if (code === 'invalid_credentials' || m.includes('invalid login credentials')) return 'That email and password don’t match.';
  if (code === 'mfa_verification_failed' || m.includes('invalid totp') || (m.includes('invalid') && m.includes('code'))) return 'That code didn’t work. Check the app and try the current code.';
  if (code === 'mfa_challenge_expired' || m.includes('expired')) return 'That code expired. Enter the current one.';
  if (m.includes('rate limit') || code.startsWith('over_')) return 'Too many attempts. Wait a minute and try again.';
  if (m.includes('failed to fetch') || m.includes('network')) return 'No connection. Check your internet and try again.';
  if (code === 'mfa_totp_enroll_not_enabled' || m.includes('mfa') && m.includes('disabled')) return 'Two-step sign-in is turned off for this project. Turn on TOTP in Supabase: Authentication → Multi-Factor.';
  return 'Something went wrong. Try again.';
}

// Supabase returns the QR code as "data:image/svg+xml;utf-8,<svg …>", with the
// SVG unescaped. Re-encode it as a standard data URL so every browser shows it.
export function qrImage(raw) {
  const s = String(raw || '');
  const comma = s.indexOf(',');
  if (!s.startsWith('data:image/svg+xml') || comma < 0) return s;
  const head = s.slice(0, comma);
  if (/;base64$/i.test(head)) return s;
  let svg = s.slice(comma + 1);
  try { svg = decodeURIComponent(svg); } catch { /* already raw */ }
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

export function createAdmin(client) {
  if (!client) return null;
  const api = client.schema('api');
  const listeners = new Set();
  let state = { stage: 'loading', email: '', role: null, setup: null, error: null };
  const set = (patch) => { state = { ...state, ...patch }; listeners.forEach((fn) => { try { fn(state); } catch {} }); };

  // Decide the stage from the current session: role first, then two-step status.
  async function evaluate() {
    const { data: s } = await client.auth.getSession();
    const session = s.session;
    if (!session) return set({ stage: 'signin', email: '', role: null, setup: null });
    const email = session.user.email || '';
    if (session.user.is_anonymous) { await client.auth.signOut({ scope: 'local' }); return set({ stage: 'signin', email: '' }); }

    const me = await api.rpc('admin_me');
    const row = !me.error && (Array.isArray(me.data) ? me.data[0] : me.data);
    if (!row || !row.role) return set({ stage: 'no-access', email, role: null, setup: null });

    const aal = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    if (!aal.error && aal.data.currentLevel === 'aal2') return set({ stage: 'ready', email, role: row.role, setup: null });

    const factors = await client.auth.mfa.listFactors();
    const verified = (!factors.error && factors.data.totp) || [];
    if (verified.length) return set({ stage: 'mfa-verify', email, role: row.role, setup: null });
    return set({ stage: 'mfa-setup', email, role: row.role, setup: null });
  }

  return {
    get state() { return state; },
    subscribe(fn) { listeners.add(fn); fn(state); return () => listeners.delete(fn); },

    async start() {
      try { await evaluate(); } catch (e) { set({ stage: 'signin', error: explain(e) }); }
      return state;
    },

    async signIn({ email, password }) {
      email = (email || '').trim();
      if (!EMAIL_RE.test(email)) return { ok: false, message: 'Enter your email address.' };
      if (!password) return { ok: false, message: 'Enter your password.' };
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) return { ok: false, message: explain(error) };
      await evaluate();
      return { ok: true };
    },

    // First-time setup: returns the QR code (an SVG image) and the key to type in.
    async beginSetup() {
      const all = await client.auth.mfa.listFactors();
      // Remove half-finished setups from earlier attempts, so a fresh one can start.
      for (const f of ((!all.error && all.data.all) || [])) {
        if (f.factor_type === 'totp' && f.status !== 'verified') await client.auth.mfa.unenroll({ factorId: f.id });
      }
      const { data, error } = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'RHEMA Admin' });
      if (error) return { ok: false, message: explain(error) };
      const setup = { factorId: data.id, qrCode: qrImage(data.totp.qr_code), secret: data.totp.secret };
      set({ setup });
      return { ok: true, ...setup };
    },

    // Confirms setup (stage 'mfa-setup') or signs in with the code (stage 'mfa-verify').
    async verifyCode(code) {
      const clean = String(code || '').replace(/\s+/g, '');
      if (!/^\d{6}$/.test(clean)) return { ok: false, message: 'Enter the 6-digit code from your authenticator app.' };
      let factorId = state.setup && state.setup.factorId;
      if (!factorId) {
        const f = await client.auth.mfa.listFactors();
        factorId = !f.error && f.data.totp && f.data.totp[0] && f.data.totp[0].id;
      }
      if (!factorId) return { ok: false, message: 'Set up two-step sign-in first.' };
      const { error } = await client.auth.mfa.challengeAndVerify({ factorId, code: clean });
      if (error) return { ok: false, message: explain(error) };
      await evaluate();
      return { ok: state.stage === 'ready' };
    },

    async signOut() {
      await client.auth.signOut({ scope: 'local' });
      set({ stage: 'signin', email: '', role: null, setup: null });
    },

    // ---- Data (each call is checked by the database: Owner/Admin role + aal2) ----
    // Everything the Overview, Users and user profile screens need: accounts,
    // activity days and devices (no private content). `days` of history.
    async dashboard(days = 180) {
      if (state.stage !== 'ready') return { ok: false, message: 'Sign in first.' };
      const { data, error } = await api.rpc('admin_dashboard', { p_days: days });
      if (error) {
        if (String(error.message || '').includes('mfa_required')) { await evaluate(); return { ok: false, message: 'Your two-step sign-in expired. Sign in again.' }; }
        return { ok: false, message: explain(error) };
      }
      return { ok: true, data };
    },

    async listUsers({ search = '', status = null, limit = 50, offset = 0 } = {}) {
      if (state.stage !== 'ready') return { ok: false, message: 'Sign in first.' };
      const { data, error } = await api.rpc('admin_users_list', { p_search: search || null, p_status: status, p_limit: limit, p_offset: offset });
      if (error) return { ok: false, message: error.message && error.message.includes('mfa_required') ? 'Your two-step sign-in expired. Sign in again.' : explain(error) };
      return { ok: true, users: data || [] };
    },

    // ---- Engagement totals (Owner, Admin or Analyst + two-step sign-in) ----
    // Per-day series and totals of counts the app reports; no per-user rows.
    async engagement(days = 30) {
      if (state.stage !== 'ready') return { ok: false, message: 'Sign in first.' };
      const { data, error } = await api.rpc('admin_engagement', { p_days: days });
      if (error) return { ok: false, message: String(error.message || '').includes('mfa_required') ? 'Your two-step sign-in expired. Sign in again.' : explain(error) };
      return { ok: true, data };
    },

    // ---- Content (Owner, Admin or Editor + two-step sign-in) ----
    // Everything, drafts included: [{ kind, id, data, published, position }].
    async contentList() {
      if (state.stage !== 'ready') return { ok: false, message: 'Sign in first.' };
      const { data, error } = await api.rpc('admin_content_list');
      if (error) return { ok: false, message: String(error.message || '').includes('mfa_required') ? 'Your two-step sign-in expired. Sign in again.' : explain(error) };
      return { ok: true, items: Array.isArray(data) ? data : [] };
    },

    // Publishes a set of changes: `save` items are created or updated, `remove`
    // items ({ kind, id }) deleted. Stops at the first failure and says which.
    async contentPublish({ save = [], remove = [] } = {}) {
      if (state.stage !== 'ready') return { ok: false, message: 'Sign in first.' };
      let done = 0;
      for (const it of save) {
        const { error } = await api.rpc('admin_content_save', { p_kind: it.kind, p_id: it.id, p_data: it.data, p_published: it.published !== false, p_position: it.position ?? null });
        if (error) return { ok: false, done, message: explain(error) };
        done++;
      }
      for (const it of remove) {
        const { error } = await api.rpc('admin_content_delete', { p_kind: it.kind, p_id: it.id });
        if (error) return { ok: false, done, message: explain(error) };
        done++;
      }
      return { ok: true, done };
    },

    // ---- Activity log (Owner or Admin + two-step sign-in), newest first ----
    async auditLog(limit = 200) {
      if (state.stage !== 'ready') return { ok: false, message: 'Sign in first.' };
      const { data, error } = await api.rpc('admin_audit_log', { p_limit: limit });
      if (error) return { ok: false, message: explain(error) };
      return { ok: true, entries: data || [] };
    },

    async setUserStatus(userId, status, reason) {
      if (state.stage !== 'ready') return { ok: false, message: 'Sign in first.' };
      if (!String(reason || '').trim()) return { ok: false, message: 'Give a reason; it is kept in the audit log.' };
      const { error } = await api.rpc('admin_set_user_status', { p_user: userId, p_status: status, p_reason: reason });
      return error ? { ok: false, message: explain(error) } : { ok: true };
    },
  };
}
