// Usage counts for the Admin's Engagement screen.
//
// The app calls track(kind, key, n) when the reader does something worth
// counting: marks a chapter read (key = book number), ticks a plan day, unlocks
// a badge, taps Listen, listens (seconds), finishes a prayer (sessions and
// minutes), taps a Discover topic, shares or saves the Verse of the Day.
// Only counts are sent, never what was written, highlighted or prayed.
//
// Counts are kept on the device and added together per day, so the app works
// offline; they are sent a few seconds later, when the app is hidden, or when
// the connection comes back. Nothing is sent until someone is signed in
// (guests included). Counts older than 7 days are dropped, as the database
// would refuse them anyway.
const KEY = 'rhema-usage-v1';
const KINDS = new Set(['chapter', 'plan_day', 'badge', 'listen', 'audio_sec', 'prayer', 'prayer_min', 'topic', 'votd']);
const DELAY_MS = 4000;
const MAX_AGE_DAYS = 7;

const dayKey = (d = new Date()) => {
  const z = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate());
};

export function createUsage(client, { storage = globalThis.localStorage, delay = DELAY_MS } = {}) {
  let queue = {};
  let timer = null;
  let sending = null;

  try { const saved = JSON.parse(storage.getItem(KEY) || 'null'); if (saved && typeof saved === 'object') queue = saved; } catch { /* nothing saved */ }
  const save = () => { try { storage.setItem(KEY, JSON.stringify(queue)); } catch { /* storage full or blocked */ } };

  function prune() {
    const oldest = dayKey(new Date(Date.now() - MAX_AGE_DAYS * 864e5));
    Object.keys(queue).forEach((k) => { if (k.slice(0, 10) < oldest || !queue[k]) delete queue[k]; });
  }

  function schedule() {
    if (!client || timer) return;
    timer = setTimeout(() => { timer = null; flush(); }, delay);
    if (timer && typeof timer.unref === 'function') timer.unref(); // Node (tests): don't keep the process open
  }

  async function flush() {
    if (!client) return { ok: false, reason: 'not-configured' };
    if (sending) return sending;
    prune();
    const keys = Object.keys(queue);
    if (!keys.length) return { ok: true, sent: 0 };
    sending = (async () => {
      try {
        const { data } = await client.auth.getSession();
        if (!data || !data.session) return { ok: false, reason: 'signed-out' };
        const batch = keys.slice(0, 200);
        const events = batch.map((k) => { const [day, kind, ...rest] = k.split('|'); return { day, kind, key: rest.join('|'), n: queue[k] }; });
        const { error } = await client.schema('api').rpc('record_usage', { p_events: events });
        if (error) return { ok: false, reason: 'error' };
        batch.forEach((k) => { delete queue[k]; });
        save();
        if (Object.keys(queue).length) schedule();
        return { ok: true, sent: events.length };
      } catch {
        return { ok: false, reason: 'offline' }; // keep the counts and try later
      } finally {
        sending = null;
      }
    })();
    return sending;
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  }
  if (typeof window !== 'undefined') window.addEventListener('online', () => flush());
  if (client && client.auth && typeof client.auth.onAuthStateChange === 'function') {
    try { client.auth.onAuthStateChange((event, session) => { if (session) schedule(); }); } catch { /* ignore */ }
  }
  if (Object.keys(queue).length) schedule();

  return {
    track(kind, key = '', n = 1) {
      if (!KINDS.has(kind)) return;
      const amount = Math.round(Number(n) || 0);
      if (!amount) return;
      const k = dayKey() + '|' + kind + '|' + String(key == null ? '' : key).slice(0, 40);
      queue[k] = (queue[k] || 0) + amount;
      save();
      schedule();
    },
    flush,
    get pending() { return { ...queue }; },
  };
}
