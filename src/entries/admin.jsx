import React from 'react';
import { createRoot } from 'react-dom/client';
import Admin from '../generated/Admin.jsx';
import { createServices } from '../services/index.js';

// Same services bridge and Supabase backend as the app; admin permissions are
// enforced by the database (roles + MFA), not by this page.
const services = createServices();

createRoot(document.getElementById('root')).render(<Admin services={services} />);
