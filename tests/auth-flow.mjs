// End-to-end test of the app's account screens against a stand-in for
// Supabase Auth and the Data API. Every request to the Supabase project URL is
// intercepted, so the real project is never contacted and no emails are sent.
// Exported for tests/run.mjs.
import { randomUUID } from 'node:crypto';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (user, aal = 'aal1') => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, role: 'authenticated', aal, amr: aal === 'aal2' ? [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }, { method: 'password', timestamp: Math.floor(Date.now() / 1000) }] : [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }], session_id: 's-' + user.id, is_anonymous: user.is_anonymous, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;

// Stand-in for Supabase Auth and the Data API on one page. With liveHealth,
// only the read-only health check reaches the real project.
// `anonDelayMs` makes guest sign-in answer slowly, to test what happens while
// it is still in progress. `st.anonSignups` counts guest accounts created.
// `accounts` (email → { password, role }) lets the stand-in play password
// sign-in, the admin role and two-step (TOTP) setup; the correct code is 123456.
export async function installStandIn(page, supabaseUrl, { liveHealth = false, anonDelayMs = 0, accounts = {} } = {}) {
  const st = { users: new Map(), profiles: new Map(), log: [], current: null, anonSignups: 0, aal: 'aal1', statusChanges: [] };
  // Accounts the admin dashboard sees (same shape as api.admin_dashboard()).
  const ago = (d) => new Date(Date.now() - d * 86400000).toISOString();
  st.dash = [
    { uid: randomUUID(), name: 'Ruth Reader', username: 'ruth', email: 'ruth@example.com', status: 'active', is_guest: false, verified: true, created_at: ago(2), last_active_at: ago(0), device: 'Android phone', act: [0, 1, 2] },
    { uid: randomUUID(), name: 'Guest', username: null, email: '', status: 'active', is_guest: true, verified: false, created_at: ago(1), last_active_at: ago(1), device: 'iPhone or iPad', act: [1] },
    { uid: randomUUID(), name: 'Samuel Mensah', username: 'samuel', email: 'samuel@example.com', status: 'active', is_guest: false, verified: false, created_at: ago(40), last_active_at: ago(9), device: 'Computer', act: [9, 20, 39] },
  ];
  st.dashboard = () => ({ generated_at: new Date().toISOString(), today: new Date().toISOString().slice(0, 10), days: 180, truncated: false,
    totals: { users: st.dash.length, registered: st.dash.filter((u) => !u.is_guest).length, guests: st.dash.filter((u) => u.is_guest).length, verified: st.dash.filter((u) => u.verified && !u.is_guest).length, suspended: st.dash.filter((u) => u.status !== 'active').length },
    users: st.dash.map((u) => ({ ...u })) });
  const newSession = (user, aal = 'aal1') => ({ access_token: jwt(user, aal), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: randomUUID(), user });
  const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: body === undefined ? '' : JSON.stringify(body) });

  await page.route(supabaseUrl + '/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const body = req.postData() ? JSON.parse(req.postData()) : {};
    st.log.push({ method: req.method(), path: p, body });
    if (p === '/auth/v1/health') return liveHealth ? route.continue() : json(route, 200, { name: 'GoTrue' });
    if (p === '/auth/v1/signup' && !body.email) { // anonymous sign-in
      st.anonSignups++;
      if (anonDelayMs) await new Promise((r) => setTimeout(r, anonDelayMs));
      const user = { id: randomUUID(), aud: 'authenticated', role: 'authenticated', email: '', is_anonymous: true, user_metadata: {}, app_metadata: {}, created_at: new Date().toISOString() };
      st.users.set(user.id, user); st.profiles.set(user.id, { user_id: user.id, display_name: null, status: 'active', is_guest: true });
      st.current = user;
      return json(route, 200, newSession(user));
    }
    if (p === '/auth/v1/user' && req.method() === 'PUT') {
      if (body.email) { st.current.new_email = body.email; st.current.user_metadata = { ...st.current.user_metadata, ...(body.data || {}) }; }
      if (body.password) { if (st.current.is_anonymous) return json(route, 422, { code: 'email_not_confirmed', msg: 'Email not confirmed' }); st.current.has_password = true; }
      return json(route, 200, st.current);
    }
    if (p === '/auth/v1/user' && req.method() === 'GET') return json(route, 200, st.current);
    if (p === '/auth/v1/verify') {
      if (body.token !== '123456') return json(route, 403, { code: 'otp_expired', msg: 'Token has expired or is invalid' });
      st.current.email = st.current.new_email; delete st.current.new_email; st.current.is_anonymous = false; st.current.email_confirmed_at = new Date().toISOString();
      st.profiles.get(st.current.id).is_guest = false;
      return json(route, 200, newSession(st.current));
    }
    if (p === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      const a = accounts[body.email];
      if (a && a.password === body.password) {
        let user = [...st.users.values()].find((u) => u.email === body.email);
        if (!user) { user = { id: randomUUID(), aud: 'authenticated', role: 'authenticated', email: body.email, email_confirmed_at: new Date().toISOString(), is_anonymous: false, has_password: true, factors: [], user_metadata: {}, app_metadata: { provider: 'email' }, created_at: new Date().toISOString() }; st.users.set(user.id, user); }
        st.current = user; st.aal = 'aal1';
        return json(route, 200, newSession(user, 'aal1'));
      }
      return json(route, 400, { code: 'invalid_credentials', error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
    }
    if (p === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') return st.current ? json(route, 200, newSession(st.current, st.aal)) : json(route, 400, { code: 'refresh_token_not_found' });
    // Two-step sign-in (TOTP)
    const fm = p.match(/^\/auth\/v1\/factors(?:\/([^/]+))?(?:\/(challenge|verify))?$/);
    if (fm && st.current) {
      const u = st.current; u.factors = u.factors || [];
      if (!fm[1] && req.method() === 'POST') {
        const fct = { id: randomUUID(), factor_type: 'totp', status: 'unverified', friendly_name: body.friendly_name, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        u.factors.push(fct); st.enrolls = (st.enrolls || 0) + 1;
        // Like Supabase's server: bare SVG; supabase-js adds the data: prefix.
        return json(route, 200, { id: fct.id, type: 'totp', friendly_name: fct.friendly_name, totp: { qr_code: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#ffffff"/><rect width="3" height="3"/><rect x="5" width="3" height="3"/><rect y="5" width="3" height="3"/><rect x="4" y="4" width="2" height="2"/></svg>', secret: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://totp/RHEMA' } });
      }
      if (fm[1] && !fm[2] && req.method() === 'DELETE') { u.factors = u.factors.filter((x) => x.id !== fm[1]); return json(route, 200, { id: fm[1] }); }
      if (fm[1] && fm[2] === 'challenge') return json(route, 200, { id: randomUUID(), type: 'totp', expires_at: Math.floor(Date.now() / 1000) + 300 });
      if (fm[1] && fm[2] === 'verify') {
        if (body.code !== '123456') return json(route, 422, { code: 'mfa_verification_failed', error_code: 'mfa_verification_failed', msg: 'Invalid TOTP code entered' });
        const fct = u.factors.find((x) => x.id === fm[1]); if (fct) fct.status = 'verified';
        st.aal = 'aal2';
        return json(route, 200, newSession(u, 'aal2'));
      }
    }
    if (p === '/rest/v1/rpc/admin_me') {
      const a = st.current && accounts[st.current.email];
      return json(route, 200, [{ role: a ? a.role || null : null, mfa_verified: st.aal === 'aal2' }]);
    }
    // Stage 2: daily activity (the app) and the admin dashboard data.
    if (p === '/rest/v1/rpc/record_activity') { st.activity = (st.activity || 0) + 1; return route.fulfill({ status: 204, body: '' }); }
    if (p === '/rest/v1/rpc/admin_dashboard') {
      const a = st.current && accounts[st.current.email];
      if (!a || !a.role) return json(route, 403, { code: '42501', message: 'not_authorized' });
      if (st.aal !== 'aal2') return json(route, 403, { code: '42501', message: 'mfa_required' });
      return json(route, 200, st.dashboard());
    }
    if (p === '/rest/v1/rpc/admin_set_user_status') {
      const u = st.dash.find((x) => x.uid === body.p_user);
      if (!u || st.aal !== 'aal2') return json(route, 400, { message: 'not_found' });
      u.status = body.p_status; st.statusChanges.push(body);
      return route.fulfill({ status: 204, body: '' });
    }
    if (p === '/auth/v1/logout') { st.current = null; st.aal = 'aal1'; return route.fulfill({ status: 204, body: '' }); }
    if (p === '/rest/v1/rpc/my_account_status') {
      const u = st.current;
      return json(route, 200, u ? [{ has_password: !!u.has_password, email_confirmed: !!u.email && !u.is_anonymous, is_guest: !!u.is_anonymous }] : []);
    }
    if (p === '/rest/v1/my_profile') {
      const uid = st.current && st.current.id;
      if (req.method() === 'GET') return json(route, 200, uid ? st.profiles.get(uid) : null);
      if (req.method() === 'PATCH') { Object.assign(st.profiles.get(uid), body); return route.fulfill({ status: 204, body: '' }); }
    }
    return json(route, 404, { message: 'not mocked: ' + p });
  });

  // What Supabase does when the emailed link is tapped (in any browser or device).
  st.confirmByLink = () => {
    const u = st.current;
    u.email = u.new_email; delete u.new_email; u.is_anonymous = false; u.email_confirmed_at = new Date().toISOString();
    const p = st.profiles.get(u.id); if (p) p.is_guest = false;
  };
  // Start a page already signed in as `user` (as after following an email link).
  st.signInAs = async (user) => {
    st.users.set(user.id, user);
    st.profiles.set(user.id, { user_id: user.id, display_name: null, status: 'active', is_guest: !!user.is_anonymous });
    st.current = user;
    const ref = new URL(supabaseUrl).hostname.split('.')[0];
    await page.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [`sb-${ref}-auth-token`, JSON.stringify(newSession(user))]);
  };
  return st;
}

export async function runAuthFlow({ browser, BASE, DEVICE, supabaseUrl, check, shot }) {
  const ctx = await browser.newContext(DEVICE);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  const st = await installStandIn(page, supabaseUrl);
  const { users, profiles, log } = st;

  await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1600);

  const guestId = st.current && st.current.id;
  check('auth: a guest gets a real (anonymous) account on first launch', !!guestId && users.get(guestId).is_anonymous);
  check('activity: the app records today\'s visit once', st.activity === 1, `${st.activity || 0} calls`);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  check('activity: reopening the same day sends nothing more', st.activity === 1, `${st.activity} calls`);

  // Create an account from the Profile tab.
  await page.locator('nav[aria-label="Main"] button', { hasText: 'Profile' }).click();
  await page.waitForTimeout(400);
  await page.locator('button', { hasText: 'Create account' }).first().click();
  await page.waitForTimeout(300);
  const simulatedNote = await page.locator('text=Prototype: accounts are simulated').count();
  check('auth: the "accounts are simulated" note is hidden when connected', simulatedNote === 0);
  const form = page.locator('form[aria-label="Create your account"]');
  await form.locator('label', { hasText: 'Name' }).locator('input').fill('Grace');
  await form.locator('label', { hasText: 'Email' }).locator('input').fill('grace@example.com');
  const passInput = form.locator('label', { hasText: 'Password' }).locator('input');
  await passInput.fill('correct-horse-9');
  // Eye button: show, then hide again.
  const hiddenAtStart = (await passInput.getAttribute('type')) === 'password';
  await form.locator('button[aria-label="Show password"]').click();
  const shown = (await passInput.getAttribute('type')) === 'text' && (await form.locator('button[aria-label="Hide password"][aria-pressed="true"]').count()) === 1;
  await shot(page, 'auth-password-shown');
  await form.locator('button[aria-label="Hide password"]').click();
  const hiddenAgain = (await passInput.getAttribute('type')) === 'password';
  check('auth: the eye button shows and hides the password', hiddenAtStart && shown && hiddenAgain);
  check('auth: pressing the eye button does not submit the form', (await form.count()) === 1 && !st.log.some((r) => r.path === '/auth/v1/user' && r.method === 'PUT'));
  await form.locator('button[type="submit"]').click();
  await page.waitForTimeout(600);
  const verify = page.locator('form[aria-label="Check your email"]');
  check('auth: creating an account shows the "check your email" step', await verify.count() === 1);
  await shot(page, 'auth-confirm-code');
  const sentPasswordEarly = log.some((r) => r.body && r.body.password && users.get(guestId).is_anonymous && r.path === '/auth/v1/user' && !log.some((x) => x.path === '/auth/v1/verify'));
  check('auth: the password is not sent before the email is confirmed', !sentPasswordEarly);

  // Wrong code first, then the right one.
  await verify.locator('label', { hasText: 'Confirmation code' }).locator('input').fill('000000');
  await verify.locator('button[type="submit"]').click();
  await page.waitForTimeout(500);
  check('auth: a wrong code shows a clear message', await page.locator('[role="alert"]', { hasText: 'code is wrong or has expired' }).count() === 1);
  await verify.locator('label', { hasText: 'Confirmation code' }).locator('input').fill('123456');
  await verify.locator('button[type="submit"]').click();
  await page.waitForTimeout(900);
  const u = users.get(guestId);
  check('auth: the guest became a registered account with the SAME user id', u.email === 'grace@example.com' && !u.is_anonymous && u.has_password === true);
  check('auth: the name is saved to the profile', profiles.get(guestId).display_name === 'Grace' || (u.user_metadata || {}).display_name === 'Grace');
  const stored = await page.evaluate(() => JSON.stringify(Object.fromEntries(Object.entries(localStorage))));
  check('auth: the password is never stored on the device', !stored.includes('correct-horse-9'));
  const appState = await page.evaluate(() => JSON.parse(localStorage.getItem('rhema-proto-v1') || '{}').acct || {});
  check('auth: the Profile shows the signed-in account', appState.status === 'signed' && appState.email === 'grace@example.com' && appState.name === 'Grace');
  await shot(page, 'auth-signed-in');

  // Sign out → fresh guest; local Library stays.
  await page.locator('button', { hasText: 'Account and security' }).first().click();
  await page.waitForTimeout(300);
  await page.locator('button', { hasText: 'Sign out' }).first().click();
  await page.waitForTimeout(200);
  await page.locator('button', { hasText: 'Sign out' }).last().click();
  await page.waitForTimeout(900);
  const afterOut = await page.evaluate(() => JSON.parse(localStorage.getItem('rhema-proto-v1') || '{}').acct || {});
  check('auth: signing out returns to guest mode with a new guest session', afterOut.status === 'guest' && !!st.current && st.current.id !== guestId && st.current.is_anonymous);

  // Wrong password on sign-in.
  await page.locator('nav[aria-label="Main"] button', { hasText: 'Profile' }).click();
  await page.waitForTimeout(300);
  const signInBtn = page.locator('button', { hasText: /^Sign in$/ }).first();
  if (await signInBtn.count()) {
    await signInBtn.click();
    await page.waitForTimeout(300);
    const f = page.locator('form[aria-label="Welcome back"]');
    await f.locator('label', { hasText: 'Email' }).locator('input').fill('grace@example.com');
    await f.locator('label', { hasText: 'Password' }).locator('input').fill('wrong-password');
    await f.locator('button[type="submit"]').click();
    await page.waitForTimeout(600);
    check('auth: a wrong password shows a clear message', await page.locator('[role="alert"]', { hasText: 'don’t match an account' }).count() === 1);
  } else {
    check('auth: a wrong password shows a clear message', false, 'Sign in button not found');
  }
  check('auth: no page errors during the account flows', errors.length === 0, errors.join(' | '));
  await ctx.close();
}
