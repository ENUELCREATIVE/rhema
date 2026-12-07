// RHEMA website: the landing page.
//
// It always shows the light design (the design's own default), whatever the
// phone or computer's dark mode setting. Its "Open RHEMA" buttons go to the
// app's address (VITE_APP_URL, set in vite.config.js).
import React from 'react';
import { mount } from './mount.js';
import Landing from '../generated/Landing.jsx';

const APP_URL = import.meta.env.VITE_APP_URL || '/app.html';

// The page colour behind the content (seen when scrolling past the ends).
document.documentElement.style.background = '#FAFAFB';
document.documentElement.style.colorScheme = 'light';

mount(<Landing dark={false} appUrl={APP_URL} />);
