import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  root: path.resolve(__dirname, 'lib/client'),
  build: {
    outDir: path.resolve(__dirname, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'lib/client/index.html'),
        sandbox: path.resolve(__dirname, 'lib/client/sandbox.html')
      }
    }
  },
  server: {
    proxy: {
      '/api': 'http://localhost:3456'
    }
  }
});
