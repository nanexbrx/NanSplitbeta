import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        // Payment Hub tidak dipasang sebagai app: link tagihan yang disimpan teman harus tetap membuka tagihannya
        name: 'installable-owner-app-only',
        transformIndexHtml: (html: string) => {
          const mode = process.env.VITE_PUBLIC_HUB_ONLY;
          if (mode === 'true') return html.replace(/^.*(rel="manifest"|web-app-).*\r?\n/gm, '');
          // App utama di alamat .vercel.app: jangan putar animasi pembuka Payment Hub
          if (mode === 'false') return html.replace(' || /\\.vercel\\.app$/.test(location.hostname)', '');
          return html;
        },
      },
    ],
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
