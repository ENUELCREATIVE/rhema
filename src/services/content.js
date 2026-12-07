// RHEMA content published from the Admin (devotionals, teachings, reading
// plans, collections, seasons, Verse of the Day).
//
// The app starts with its built-in content. This service hands it the
// published content: first the copy kept on this device from the last visit
// (so it works offline), then a fresh copy from the database. Read-only: the
// app can never change content.
const KEY = 'rhema-content-v1';
const REFRESH_MS = 10 * 60 * 1000;

export function createContent(client, { storage = globalThis.localStorage } = {}) {
  const listeners = new Set();
  let items = null;
  let lastFetch = 0;
  let inFlight = null;

  try { const saved = JSON.parse(storage.getItem(KEY) || 'null'); if (saved && Array.isArray(saved.items)) items = saved.items; } catch { /* no saved copy */ }
  const emit = () => listeners.forEach((fn) => { try { fn(items); } catch { /* a listener's problem */ } });

  async function refresh() {
    if (!client) return items;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const { data, error } = await client.schema('api').rpc('content_published');
        if (error || !Array.isArray(data)) return items;
        lastFetch = Date.now();
        if (JSON.stringify(data) === JSON.stringify(items)) return items;
        items = data;
        try { storage.setItem(KEY, JSON.stringify({ at: lastFetch, items })); } catch { /* storage full or blocked */ }
        emit();
        return items;
      } catch {
        return items; // offline: keep what we have
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetch > REFRESH_MS) refresh();
    });
  }

  return {
    get items() { return items; },
    // Calls fn with the current content (if any) straight away, then on every change.
    subscribe(fn) {
      listeners.add(fn);
      if (items) { try { fn(items); } catch { /* ignore */ } }
      if (!lastFetch) refresh();
      return () => listeners.delete(fn);
    },
    refresh,
  };
}
