// What the current device and browser can do. Feature checks are preferred;
// the OS checks exist only for wording and for platform limits that can't be
// detected (for example iPhone's push-only-when-installed rule).
export function detectPlatform() {
  const ua = navigator.userAgent || '';
  const iOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const touch = window.matchMedia('(pointer: coarse)').matches;
  return {
    iOS,
    android,
    desktop: !iOS && !android && !touch,
    standalone,
    touch,
    supports: {
      serviceWorker: 'serviceWorker' in navigator,
      notifications: typeof Notification !== 'undefined',
      wakeLock: 'wakeLock' in navigator,
      fullscreen: !!document.documentElement.requestFullscreen,
      vibrate: 'vibrate' in navigator,
      audioSession: 'audioSession' in navigator,
      visualViewport: 'visualViewport' in window,
    },
  };
}
