// Show a notification the way each platform allows. Android Chrome rejects
// `new Notification()` and only shows notifications through a service worker;
// iPhone allows them only for Home Screen apps. Until the service worker
// arrives (Phase 6), this falls back to `new Notification()`, which works on
// desktop browsers.
export async function notify(title, body) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    if (reg) {
      await reg.showNotification(title, { body, icon: '/brand/rhema-mark-ink.png' });
      return true;
    }
    new Notification(title, { body });
    return true;
  } catch {
    return false;
  }
}
