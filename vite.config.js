import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { resolve } from 'node:path';

const __dirname = import.meta.dirname;

// `npm run dev:phone` (mode "phone") serves over HTTPS on your Wi-Fi network,
// because phones only allow notifications, service workers, screen wake lock
// and clipboard on secure (https) pages. The certificate is self-signed, so the
// phone shows a warning the first time; that is expected for local testing.
//
// On Vercel's production deployment (VERCEL_ENV=production) the launcher page
// and the internal architecture page are left out, and "/" opens the app
// (see vercel.json). Both stay available locally and on previews.
const isProduction = process.env.VERCEL_ENV === 'production';

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'phone' ? [basicSsl()] : [])],
  server: mode === 'phone' ? { host: '0.0.0.0', port: 5173, strictPort: true } : undefined,
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        app: resolve(__dirname, 'app.html'),
        admin: resolve(__dirname, 'admin.html'),
        ...(isProduction ? {} : {
          index: resolve(__dirname, 'index.html'),
          architecture: resolve(__dirname, 'architecture.html'),
        }),
      },
    },
  },
}));
