// RHEMA mobile app shell.
//
// Two ways to show the same app:
// - Framed: on a desktop with a mouse and a large enough window, the approved
//   device frame, scaled to fit (as on the design canvas).
// - Fluid: on phones and tablets (and small windows), the app fills the
//   visible screen at its real size. The design reads a few CSS variables
//   (--rh-*) that default to the framed values, so the framed view is
//   unchanged and the fluid view only swaps the frame and safe-area spacing.
import React, { useLayoutEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Main from '../generated/Main.jsx';
import { createServices } from '../services/index.js';
import '../styles/device.css';

const FRAME_W = 414, FRAME_H = 868;

function measure() {
  const w = window.innerWidth, h = window.innerHeight;
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const framed = finePointer && w >= 600 && h >= 640;
  // The visible area: on phones this shrinks when the on-screen keyboard opens
  // (iPhone Safari does not resize the page itself, so we follow visualViewport).
  const vv = window.visualViewport;
  return {
    framed,
    scale: Math.min(1, (w - 32) / FRAME_W, (h - 32) / FRAME_H),
    height: vv ? vv.height : h,
    top: vv ? vv.offsetTop : 0,
  };
}

function App() {
  const services = useMemo(() => createServices(), []);
  const [view, setView] = useState(measure);
  useLayoutEffect(() => {
    let raf = 0;
    const on = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setView(measure())); };
    window.addEventListener('resize', on);
    window.addEventListener('orientationchange', on);
    window.visualViewport?.addEventListener('resize', on);
    window.visualViewport?.addEventListener('scroll', on);
    return () => {
      window.removeEventListener('resize', on);
      window.removeEventListener('orientationchange', on);
      window.visualViewport?.removeEventListener('resize', on);
      window.visualViewport?.removeEventListener('scroll', on);
    };
  }, []);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('rh-fluid', !view.framed);
  }, [view.framed]);

  if (view.framed) {
    return (
      <div className="stage">
        <div style={{ width: FRAME_W * view.scale, height: FRAME_H * view.scale }}>
          <div className="stage__device" style={{ transform: `scale(${view.scale})` }}>
            <Main services={services} />
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="fluid" style={{ height: view.height, transform: view.top ? `translateY(${view.top}px)` : undefined }}>
      <div className="fluid__screen">
        <Main services={services} />
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
