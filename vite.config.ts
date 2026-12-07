import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio environment
      hmr: false,
      watch: null,
    },
    optimizeDeps: {
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'lucide-react',
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
        'qrcode',
        'html-to-image',
        'canvas-confetti',
      ],
    },
    build: {
      outDir: 'dist',
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (
              id.includes('/node_modules/react/') ||
              id.includes('/node_modules/react-dom/') ||
              id.includes('/node_modules/scheduler/')
            ) {
              return 'vendor';
            }
            if (id.includes('/node_modules/lucide-react/')) {
              return 'icons';
            }
            if (id.includes('/node_modules/@firebase/firestore') || id.includes('/node_modules/firebase/firestore')) {
              return 'firebase-firestore';
            }
            if (id.includes('/node_modules/@firebase/database') || id.includes('/node_modules/firebase/database')) {
              return 'firebase-rtdb';
            }
            if (id.includes('/node_modules/@firebase/') || id.includes('/node_modules/firebase/')) {
              return 'firebase-core';
            }
            return undefined;
          },
        },
      },
    },
  };
});
