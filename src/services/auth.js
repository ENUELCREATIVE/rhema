// RHEMA accounts on Supabase Auth.
//
// - Guests: an anonymous session is started automatically, so a guest has a
//   real user id. If anonymous sign-in is turned off in the project, the app
//   carries on as a local guest (exactly as the prototype did).
// - Registering as a guest links an email to the SAME user (Supabase identity
//   linking): set the email → the person confirms it with the 6-digit code from
//   the email → set the password. Nothing moves, so nothing is lost.
// - Without a guest session, registering is a normal sign-up confirmed the same way.
// - Passwords are never stored: a password typed before the code step is kept
//   only in memory until the code is confirmed.
//
// The app talks to this through `services.auth`; see design/Main.dc.html.

const EMAIL_RE = /^\S+@\S+\.\S+$/;

// Friendly messages for the errors people can actually hit.
function explain(error) {
  const m = String((error && (error.message || error.error_description)) || error || '').toLowerCase();
  const code = (error && error.code) || '';
  if (code === 'invalid_credentials' || m.includes('invalid login credentials')) return 'That email and password don’t match an account.';
  if (code === 'email_not_confirmed' || m.includes('email not confirmed')) return 'Confirm your email first: use the code we sent you.';
  if (code === 'email_exists' || code === 'user_already_exists' || m.includes('already been registered') || m.includes('already registered')) return 'An account with this email already exists. Sign in instead.';
  if (code === 'weak_password' || m.includes('password should')) return 'Choose a stronger password (at least 8 characters).';
  if (code === 'otp_expired' || m.includes('expired') || m.includes('invalid') && m.includes('token')) return 'That code is wrong or has expired. Check the latest email, or send a new code.';
  if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit' || m.includes('rate limit')) return 'Too many attempts. Please wait a minute and try again.';
  if (m.includes('failed to fetch') || m.includes('network')) return 'No connection. Check your internet and try again.';
  return 'Something went wrong. Please try again.';
}

export function createAuth(supabase) {
  if (!supabase) return null;
  const api = supabase.schema('api');
  const listeners = new Set();
  let pending = null; // { kind: 'link' | 'signup', email, password, name }
  // accountStatus: { has_password, email_confirmed, is_guest } for the signed-in
  // user, from api.my_account_status(); null when unknown (then nothing is asked).
  let state = { ready: false, user: null, profile: null, accountStatus: null, guestMode: 'local', error: null };

  const emit = () => listeners.forEach((fn) => { try { fn(snapshot()); } catch {} });

  function snapshot() {
    const u = state.user;
    const registered = !!(u && !u.is_anonymous && u.email);
    const p = state.profile || {};
    const meta = (u && u.user_metadata) || {};
    return {
      ready: state.ready,
      connected: !!u,
      registered,
      guest: !registered,
      userId: u ? u.id : null,
      email: registered ? u.email : '',
      name: p.display_name || meta.display_name || '',
      status: p.status || 'active',
      pendingEmail: pending ? pending.email : '',
      confirmedAt: state.confirmedAt || 0,
      // A registered account with no password yet (for example confirmed through
      // the email link instead of the code): the app asks the person to choose one.
      needsPassword: registered && !pending && !!state.accountStatus && state.accountStatus.has_password === false,
      error: state.error,
    };
  }

  async function loadProfile() {
    if (!state.user) { state.profile = null; state.accountStatus = null; return; }
    const { data, error } = await api.from('my_profile').select('*').maybeSingle();
    // If the api schema isn't exposed yet, the account still works; names fall back to user metadata.
    state.profile = error ? null : data;
    state.accountStatus = null;
    if (!state.user.is_anonymous) {
      const res = await api.rpc('my_account_status');
      const row = !res.error && (Array.isArray(res.data) ? res.data[0] : res.data);
      state.accountStatus = row || null;
    }
  }

  async function refresh(session) {
    state.user = session ? session.user : null;
    await loadProfile();
    emit();
    recordActivity();
    // A session arriving from another tab (the email link opened there) may be
    // the confirmation we are waiting for.
    if (pending && !completing) completeIfConfirmed();
  }

  // Tell RHEMA "this person used the app today" (for the admin's active-user
  // counts and "last active"). Only the fact of a visit is sent, never what was
  // read or written; at most once a day per device and account.
  let recordedKey = null;
  function recordActivity() {
    const u = state.user;
    if (!u) return;
    const key = u.id + ':' + new Date().toISOString().slice(0, 10);
    if (recordedKey === key) return;
    try { if (localStorage.getItem('rhema-activity') === key) { recordedKey = key; return; } } catch {}
    recordedKey = key;
    api.rpc('record_activity').then(({ error }) => {
      if (error) { recordedKey = null; return; } // try again on the next visit
      try { localStorage.setItem('rhema-activity', key); } catch {}
    });
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') recordActivity(); });
  }

  // ---- Waiting for the emailed confirmation link -------------------------------
  // Supabase's standard email has a link, not a code. While a sign-up waits,
  // check every few seconds and whenever the app comes back into view; once
  // the email is confirmed, finish the account here (for a guest, save the
  // password typed on the first screen, kept in memory only).
  const redirectUrl = () => (typeof window !== 'undefined' ? window.location.origin + window.location.pathname : undefined);
  let completing = false, watchTimer = null;
  const onVisible = () => { if (document.visibilityState === 'visible') completeIfConfirmed(); };
  function startWatching() {
    stopWatching();
    watchTimer = setInterval(() => completeIfConfirmed(), 4000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
  }
  function stopWatching() {
    clearInterval(watchTimer); watchTimer = null;
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', onVisible);
  }
  const sameEmail = (u) => !!(u && u.email && pending && u.email.toLowerCase() === pending.email.toLowerCase());

  async function completeIfConfirmed() {
    if (!pending || completing) return false;
    completing = true;
    try {
      let user = null;
      if (pending.kind === 'link') {
        // Ask the server for the account's current state (this tab still holds the guest session).
        const { data, error } = await supabase.auth.getUser();
        if (error || !data.user) return false;
        user = data.user;
      } else {
        // A new sign-up has no session here until the link signs it in (another tab shares it).
        const { data } = await supabase.auth.getSession();
        user = data.session && data.session.user;
      }
      if (!user || user.is_anonymous || !sameEmail(user) || !user.email_confirmed_at) return false;
      if (pending.kind === 'link') {
        await supabase.auth.refreshSession(); // new token: no longer a guest
        if (pending.password) {
          const res = await supabase.auth.updateUser({ password: pending.password });
          if (res.error) state.error = { code: 'password_not_saved', message: explain(res.error) };
        }
      }
      const name = pending.name;
      pending = null;
      stopWatching();
      const { data: s } = await supabase.auth.getSession();
      state.user = s.session ? s.session.user : user;
      if (name) await api.from('my_profile').update({ display_name: name }).eq('user_id', state.user.id);
      await loadProfile();
      state.confirmedAt = Date.now();
      emit();
      return true;
    } catch {
      return false;
    } finally {
      completing = false;
    }
  }

  // Make sure there is a session: the stored one, or a new anonymous guest.
  // Single-flight: while one guest sign-in is in progress, every other caller
  // waits for it instead of creating a second guest.
  let ensuring = null;
  function ensureSession() {
    if (ensuring) return ensuring;
    ensuring = (async () => {
      const { data } = await supabase.auth.getSession();
      if (data.session) return data.session;
      const res = await supabase.auth.signInAnonymously();
      if (res.error) {
        state.guestMode = 'local';
        state.error = { code: 'guest_unavailable', message: res.error.message };
        return null;
      }
      state.guestMode = 'server';
      state.error = null;
      return res.data.session;
    })().finally(() => { ensuring = null; });
    return ensuring;
  }

  let starting = null;
  return {
    // Start once per page: restore or create the session, then keep listening.
    // Safe to call repeatedly (for example if the app is re-mounted): every
    // call shares the first one, so only one listener and one guest exist.
    start() {
      if (starting) return starting.then(() => { emit(); return snapshot(); });
      supabase.auth.onAuthStateChange((_event, session) => {
        // Defer: supabase-js advises not to await other calls inside this callback.
        setTimeout(() => refresh(session), 0);
      });
      starting = (async () => {
        const session = await ensureSession();
        state.ready = true;
        await refresh(session);
        return snapshot();
      })();
      return starting;
    },

    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    current: snapshot,

    // Step 1 of creating an account. Returns { ok, needsCode } or { ok: false, message }.
    async register({ name, email, password }) {
      email = (email || '').trim();
      name = (name || '').trim().slice(0, 40);
      if (!EMAIL_RE.test(email)) return { ok: false, message: 'Enter a valid email address.' };
      if ((password || '').length < 8) return { ok: false, message: 'Password must be at least 8 characters.' };
      const u = state.user;
      if (u && u.is_anonymous) {
        const { error } = await supabase.auth.updateUser({ email, data: { display_name: name } }, { emailRedirectTo: redirectUrl() });
        if (error) return { ok: false, message: explain(error) };
        pending = { kind: 'link', email, password, name };
        startWatching();
        emit();
        return { ok: true, needsCode: true };
      }
      const { data, error } = await supabase.auth.signUp({ email, password, options: { data: { display_name: name }, emailRedirectTo: redirectUrl() } });
      if (error) return { ok: false, message: explain(error) };
      if (data.session) { pending = null; await refresh(data.session); return { ok: true, needsCode: false }; }
      pending = { kind: 'signup', email, password: null, name };
      startWatching();
      emit();
      return { ok: true, needsCode: true };
    },

    // Step 2: the 6-digit code from the email.
    async confirmCode(code) {
      if (!pending) return { ok: false, message: 'Start again: enter your email and password.' };
      const token = String(code || '').replace(/\s+/g, '');
      if (!/^\d{6,10}$/.test(token)) return { ok: false, message: 'Enter the code from the email.' };
      const type = pending.kind === 'link' ? 'email_change' : 'signup';
      const { data, error } = await supabase.auth.verifyOtp({ email: pending.email, token, type });
      if (error) return { ok: false, message: explain(error) };
      if (pending.kind === 'link') {
        const res = await supabase.auth.updateUser({ password: pending.password });
        if (res.error) return { ok: false, message: explain(res.error) };
      }
      const name = pending.name;
      pending = null;
      stopWatching();
      const { data: s } = await supabase.auth.getSession();
      await refresh(s.session || data.session);
      if (name) await api.from('my_profile').update({ display_name: name }).eq('user_id', state.user.id);
      await loadProfile();
      emit();
      return { ok: true };
    },

    async resendCode() {
      if (!pending) return { ok: false, message: 'Start again: enter your email and password.' };
      const res = pending.kind === 'link'
        ? await supabase.auth.updateUser({ email: pending.email }, { emailRedirectTo: redirectUrl() })
        : await supabase.auth.resend({ type: 'signup', email: pending.email, options: { emailRedirectTo: redirectUrl() } });
      return res.error ? { ok: false, message: explain(res.error) } : { ok: true };
    },

    // "Continue" on the waiting screen without a code: has the link been tapped yet?
    async checkConfirmed() {
      if (!pending) return { ok: true, confirmed: true };
      const done = await completeIfConfirmed();
      return done ? { ok: true, confirmed: true } : { ok: false, message: 'Not confirmed yet. Open the email, tap the link, then come back here.' };
    },

    // Re-read the account's status from the server (used before asking for a password).
    async refreshStatus() { await loadProfile(); emit(); return snapshot(); },

    cancelPending() { pending = null; stopWatching(); emit(); },

    async signIn({ email, password }) {
      email = (email || '').trim();
      if (!EMAIL_RE.test(email)) return { ok: false, message: 'Enter a valid email address.' };
      if (!password) return { ok: false, message: 'Enter your password.' };
      // Signing in replaces the guest session. The guest's data on this device
      // stays here (localStorage); merging it into the account comes with sync.
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) return { ok: false, message: explain(error) };
      pending = null;
      stopWatching();
      await refresh(data.session);
      return { ok: true };
    },

    // Sign out, then continue as a fresh guest (the app's local data stays on the device).
    async signOut() {
      await supabase.auth.signOut({ scope: 'local' });
      pending = null;
      stopWatching();
      const session = await ensureSession();
      await refresh(session);
      return { ok: true };
    },

    async deleteAccount() {
      const { error } = await api.rpc('delete_my_account');
      if (error) return { ok: false, message: explain(error) };
      await supabase.auth.signOut({ scope: 'local' });
      const session = await ensureSession();
      await refresh(session);
      return { ok: true };
    },

    async updateProfile({ name }) {
      if (!state.user) return { ok: false, message: 'Not connected.' };
      const display_name = (name || '').trim().slice(0, 40) || null;
      const { error } = await api.from('my_profile').update({ display_name }).eq('user_id', state.user.id);
      if (error) {
        // Fall back to the account's metadata if the api schema isn't exposed yet.
        const res = await supabase.auth.updateUser({ data: { display_name } });
        if (res.error) return { ok: false, message: explain(res.error) };
      }
      await loadProfile();
      emit();
      return { ok: true };
    },

    // Choose a password for a registered account that has none yet.
    async setPassword(password) {
      if (!state.user || state.user.is_anonymous) return { ok: false, message: 'Sign in first.' };
      if ((password || '').length < 8) return { ok: false, message: 'Password must be at least 8 characters.' };
      const { error } = await supabase.auth.updateUser({ password });
      if (error) return { ok: false, message: explain(error) };
      await loadProfile();
      emit();
      return { ok: true };
    },

    // Registered users changing their email: Supabase emails a confirmation first.
    async changeEmail(email) {
      email = (email || '').trim();
      if (!EMAIL_RE.test(email)) return { ok: false, message: 'Enter a valid email address.' };
      const { error } = await supabase.auth.updateUser({ email });
      return error ? { ok: false, message: explain(error) } : { ok: true, needsConfirm: true };
    },
  };
}
