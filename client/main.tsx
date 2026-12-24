import { domAnimation, LazyMotion } from 'motion/react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startInstall } from './install';
import { writeLayers } from './layers';
import { resume } from './net';
import { startOutbox } from './outbox';
import { startRecord } from './record';
import { startTips } from './tip';
import './styles/index.css';

// The built game is kept by a service worker (public/sw.js): it loads, and plays offline, with no network.
if (import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => {});
writeLayers(); // every z-index in the stylesheets is one of these
resume(); // a reload lands back in its seat
startOutbox(); // feedback that could not be sent goes once it can
startRecord(); // so do rounds played offline, to the record of whoever played them
startInstall(); // the browser's offer to install the game, for the menu's button
startTips(); // the game's own tooltips, for every data-tip
// Motion's animations, and only those: its layout and drag engines are left out of the script (`strict`: a `motion.`
// component, which would bring them back, is an error; `m.` it is).
createRoot(document.getElementById('root')!).render(
  <LazyMotion features={domAnimation} strict>
    <App />
  </LazyMotion>,
);
