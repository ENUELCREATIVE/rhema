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
import { mount } from './mount.js';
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

// True when two measurements would lay the page out the same way.
const sameView = (a, b) => a.framed === b.framed && Math.abs(a.scale - b.scale) < 0.001
  && Math.abs(a.height - b.height) < 0.5 && Math.abs(a.top - b.top) < 0.5;

function App() {
  const services = useMemo(() => createServices(), []);
  const [view, setView] = useState(measure);
  // The app itself never re-renders because the shell did: same element, same props.
  const main = useMemo(() => <Main services={services} />, [services]);
  useLayoutEffect(() => {
    let raf = 0;
    // Phones fire these often (the address bar sliding while scrolling); only a
    // real change of size updates the shell, so the app isn't redrawn for nothing.
    const update = () => setView((prev) => { const next = measure(); return sameView(prev, next) ? prev : next; });
    const on = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(update); };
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

  // Both layouts use the same three wrappers, so switching between them (a
  // window resize, a tablet rotating) only restyles them: the app inside keeps
  // running, with its open sheet, scroll position and account session.
  const f = view.framed;
  return (
    <div
      className={f ? 'stage' : 'fluid'}
      style={f ? undefined : { height: view.height, transform: view.top ? `translateY(${view.top}px)` : undefined }}
    >
      <div
        className={f ? 'stage__box' : 'fluid__screen'}
        style={f ? { width: FRAME_W * view.scale, height: FRAME_H * view.scale } : undefined}
      >
        <div className={f ? 'stage__device' : 'fluid__device'} style={f ? { transform: `scale(${view.scale})` } : undefined}>
          {main}
        </div>
      </div>
    </div>
  );
}

mount(<App />);
