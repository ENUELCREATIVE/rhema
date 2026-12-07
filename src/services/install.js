// Installable app: the offline service worker, the browser's install offer,
// and keeping RHEMA's stored data once installed.
//
// state:
//   installed   running from the home screen / as an installed app
//   canPrompt   the browser offered installation (Chrome, Edge, Samsung
//               Internet): promptInstall() shows its install dialog
//   iosManual   iPhone/iPad Safari, not installed: installation is only by
//               Share → Add to Home Screen (Safari has no install dialog)
//   offlineReady the service worker is active and has the app stored
//
// Records <html data-sw="ready | none"> for tests and diagnostics.

// On the first visit the Bible text, images and fonts load before offline
// support is switched on. Ask for them again through it (the browser mostly
// answers from its own cache), so they are stored for offline use straight away.
async function keepWhatLoaded() {
  const sw = navigator.serviceWorker;
  if (!sw.controller) {
    await new Promise((res) => { sw.addEventListener('controllerchange', res, { once: true }); setTimeout(res, 60000); });
  }
  if (!sw.controller) return;
  const done = new Set();
  const keep = (u) => {
    const url = new URL(u);
    const wanted = (url.origin === location.origin && /^\/(bibles|brand|medals)\//.test(url.pathname)) || /^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
    if (!wanted || done.has(u)) return null;
    done.add(u);
    return fetch(u, { mode: 'cors', credentials: 'omit' }).catch(() => {});
  };
  // Also files still downloading now (a large Bible translation): once finished.
  if ('PerformanceObserver' in window) {
    const obs = new PerformanceObserver((list) => list.getEntries().forEach((e) => keep(e.name)));
    obs.observe({ type: 'resource', buffered: false });
    setTimeout(() => obs.disconnect(), 60000);
  }
  await Promise.all(performance.getEntriesByType('resource').map((e) => keep(e.name)));
}

export function createInstall({ platform, register = import.meta.env.PROD } = {}) {
  const listeners = new Set();
  let offer = null;
  let state = {
    installed: !!(platform && platform.standalone),
    canPrompt: false,
    iosManual: !!(platform && platform.iOS && !platform.standalone),
    offlineReady: false,
  };
  const set = (patch) => { state = { ...state, ...patch }; listeners.forEach((fn) => { try { fn(state); } catch {} }); };

  // The browser decides when installation is possible; keep its offer for later.
  window.addEventListener('beforeinstallprompt', (e) => { offer = e; set({ canPrompt: true }); });
  window.addEventListener('appinstalled', () => { offer = null; set({ canPrompt: false, installed: true }); });

  if (register && 'serviceWorker' in navigator) {
    const start = () => navigator.serviceWorker.register('/sw.js', { scope: '/app' })
      .then(() => navigator.serviceWorker.ready)
      .then(keepWhatLoaded)
      .then(() => { document.documentElement.dataset.sw = 'ready'; set({ offlineReady: true }); })
      .catch((e) => { document.documentElement.dataset.sw = 'none'; console.warn('RHEMA: offline support unavailable', e && e.message); });
    // After the page has loaded, so it never slows the first screen.
    if (document.readyState === 'complete') start(); else window.addEventListener('load', start, { once: true });
  } else {
    document.documentElement.dataset.sw = 'none';
  }

  // Installed: ask the browser to keep RHEMA's data (Safari may otherwise clear
  // it after about 7 days without a visit). No prompt is shown for this.
  if (state.installed && navigator.storage && navigator.storage.persist) {
    navigator.storage.persisted().then((p) => p || navigator.storage.persist()).catch(() => {});
  }

  return {
    get state() { return state; },
    subscribe(fn) { listeners.add(fn); fn(state); return () => listeners.delete(fn); },
    // Shows the browser's own install dialog. Returns 'accepted', 'dismissed' or 'unavailable'.
    async promptInstall() {
      if (!offer) return 'unavailable';
      const e = offer; offer = null; set({ canPrompt: false });
      e.prompt();
      const choice = await e.userChoice.catch(() => ({ outcome: 'dismissed' }));
      return choice.outcome;
    },
  };
}
