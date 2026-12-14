import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { prePaintScript } from './src/appearance';

const injectAppearancePrePaint: Plugin = {
  name: 'inject-appearance-pre-paint',
  transformIndexHtml() {
    return [{ tag: 'script', children: prePaintScript(), injectTo: 'head' }];
  },
};

export default defineConfig({
  plugins: [react(), injectAppearancePrePaint],
  server: {
    proxy: { '/api': 'http://127.0.0.1:2020' },
  },
});
