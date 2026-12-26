const CACHE_NAME = 'sharedmusic-mobile-apk-v39-youtube-audio';
const SUPABASE_UMD = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js';
const APP_FILES = ['./', './index.html', './styles.css', './app.js?v=39', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // All app files are bundled in the APK and routed through WebViewAssetLoader.
    await cache.addAll(APP_FILES);
    // The PWA's existing index.html loads the Supabase UMD client before app.js.
    // Cache that exact file during installation so a later offline launch works.
    try {
      const response = await fetch(SUPABASE_UMD, { mode: 'cors', cache: 'no-store' });
      if (response.ok && response.type !== 'opaque') await cache.put(SUPABASE_UMD, response.clone());
    } catch (error) {
      // First start still works online; the SDK is cached on its first successful fetch.
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys
      .filter(key => key.startsWith('sharedmusic-mobile-') && key !== CACHE_NAME)
      .map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Cache the Supabase UMD bundle and same-package CDN subresources.
  if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('@supabase/')) {
    event.respondWith(caches.open(CACHE_NAME).then(async cache => {
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok && response.type !== 'opaque') await cache.put(request, response.clone());
      return response;
    }));
    return;
  }

  if (url.origin !== self.location.origin) return;
  // Native yt-dlp proxy URLs are short-lived and Range-sensitive. Do not wrap
  // them in a second fetch() from the service worker: let WebView's native
  // ServiceWorkerClient intercept the original request and preserve Range.
  // Returning without respondWith() also guarantees these URLs are never cached.
  if (url.pathname.startsWith('/__native_media__/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(response => {
      if (response.ok) caches.open(CACHE_NAME).then(cache => cache.put('./index.html', response.clone()));
      return response;
    }).catch(async () => (await caches.match('./index.html')) || Response.error()));
    return;
  }
  event.respondWith(caches.match(request).then(cached => cached || fetch(request).then(response => {
    if (response.ok && response.type === 'basic') caches.open(CACHE_NAME).then(cache => cache.put(request, response.clone()));
    return response;
  })));
});
