// RHEMA mobile app. On a desktop it shows inside the device frame from the
// design, scaled to fit the window; on a phone-sized screen the frame is
// dropped and the app fills the screen.
import React, { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Main from '../generated/Main.jsx';
import '../styles/device.css';

const FRAME_W = 414, FRAME_H = 868, SCREEN_W = 390, SCREEN_H = 844;

function fit() {
  const w = window.innerWidth, h = window.innerHeight;
  const bare = w <= 500;
  const scale = bare ? Math.min(w / SCREEN_W, h / SCREEN_H) : Math.min(1, (w - 32) / FRAME_W, (h - 32) / FRAME_H);
  return { bare, scale };
}

function App() {
  const [view, setView] = useState(fit);
  useLayoutEffect(() => {
    const on = () => setView(fit());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const w = view.bare ? SCREEN_W : FRAME_W, h = view.bare ? SCREEN_H : FRAME_H;
  return (
    <div className={'stage' + (view.bare ? ' stage--bare' : '')}>
      <div style={{ width: w * view.scale, height: h * view.scale }}>
        <div className="stage__device" style={{ transform: `scale(${view.scale})` }}>
          <Main />
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
