import React from 'react';
import { mount } from './mount.js';
import Admin from '../generated/Admin.jsx';
import { createServices } from '../services/index.js';

// Same services bridge and Supabase backend as the app; admin permissions are
// enforced by the database (roles + MFA), not by this page.
const services = createServices();

mount(<Admin services={services} />);
