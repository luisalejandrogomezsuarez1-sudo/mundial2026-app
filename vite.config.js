import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // Service worker propio (src/sw.js): caché + avisos push de Firebase.
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.js',
      registerType: 'autoUpdate',
      // El manifest ya existe en public/manifest.json y se enlaza desde index.html.
      // Dejamos que el plugin solo genere el service worker, sin tocar el manifest.
      manifest: false,
      injectRegister: 'auto',
      // Lo que antes iba en "workbox" ahora vive en src/sw.js; aquí solo qué se precachea.
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff,woff2,jpg,jpeg,webp}'],
        rollupFormat: 'iife'
      },
      devOptions: {
        enabled: false
      }
    })
  ],
  preview: {
    port: parseInt(process.env.PORT) || 4173,
    host: '0.0.0.0'
  },
  server: {
    port: 5173,
    host: '0.0.0.0'
  }
})
