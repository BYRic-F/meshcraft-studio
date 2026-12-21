import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
const useWranglerProxy = process.env.VITE_USE_WRANGLER_PROXY === '1'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/ncbi-api': {
        target: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ncbi-api/, ''),
      },
      ...(useWranglerProxy
        ? {
            '/api': {
              target: 'http://127.0.0.1:8788',
              changeOrigin: false,
            },
          }
        : {
            '/api/hetop': {
              target: 'https://www.hetop.eu/CISMeFhetopservice/REST',
              changeOrigin: true,
              rewrite: (path) => path.replace(/^\/api\/hetop/, ''),
            },
          }),
    },
  },
  build: {
    rolldownOptions: {
      external: ['html2canvas', 'canvg', 'dompurify'],
    },
  },
  test: {
    fileParallelism: false,
  },
})
