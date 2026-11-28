// Service worker propio (vite-plugin-pwa con strategies: 'injectManifest').
// 1) Replica lo que antes generaba Workbox (generateSW): precaché, limpieza,
//    fallback de navegación a /index.html (nunca para /api/), skipWaiting y clientsClaim.
// 2) Recibe los avisos push de Firebase Cloud Messaging (tema 'partidos').
import { precacheAndRoute, cleanupOutdatedCaches, createHandlerBoundToURL } from 'workbox-precaching';
import { registerRoute, NavigationRoute } from 'workbox-routing';
import { clientsClaim } from 'workbox-core';
import { initializeApp } from 'firebase/app';
import { getMessaging } from 'firebase/messaging/sw';

// ── Caché (igual que antes) ──
// El SW nuevo toma control de inmediato; main.jsx recarga una vez en controllerchange.
self.skipWaiting();
clientsClaim();
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);
// SPA: navegaciones caen al index.html cacheado, PERO nunca /api/ (eso va siempre a Express).
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/api\//] }));

// ── Clic en avisos mostrados por la app (onMessage, con la app viva) ──
// Llevan data.pfAviso. Traen la app al frente y navegan al partido (?partido=<id>).
// Los avisos que muestra Firebase (app cerrada) no traen pfAviso y los maneja Firebase.
self.addEventListener('notificationclick', (event) => {
  const d = (event.notification && event.notification.data) || {};
  if (!d.pfAviso) return;
  event.notification.close();
  const url = new URL(d.link || '/', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) {
        try { await w.focus(); } catch (_) {}
        try { await w.navigate(url); return; } catch (_) {}
      }
    }
    await self.clients.openWindow(url);
  })());
});

// ── Avisos push (Firebase Cloud Messaging) ──
// Los mensajes traen "notification", así que Firebase los muestra solo cuando la app
// está cerrada o en segundo plano; al tocarlos abre fcmOptions.link (lo manda el server).
initializeApp({
  apiKey:            "AIzaSyDKTMsCt1brO5EO7oN96n9nMNJ0Vr9-S80",
  authDomain:        "mundial2026-15686.firebaseapp.com",
  projectId:         "mundial2026-15686",
  storageBucket:     "mundial2026-15686.firebasestorage.app",
  messagingSenderId: "141362189480",
  appId:             "1:141362189480:web:659d913e985ea7c2005e9d"
});
getMessaging();
