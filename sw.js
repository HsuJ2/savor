// Lets the app open without a connection. Uses the newest files whenever online.
const CACHE = 'savor-v1';
const FILES = ['./', 'css/app.css', 'js/app.js', 'js/store.js', 'js/places.js', 'manifest.webmanifest', 'icons/icon-180.png'];
const LIBRARY = 'https://unpkg.com/leaflet@1.9.4/';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('savor-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const { request } = e;
  const own = request.url.startsWith(self.registration.scope);
  if (request.method !== 'GET' || !(own || request.url.startsWith(LIBRARY))) return;
  const fromNetwork = () => fetch(request).then((res) => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(request, copy))); }
    return res;
  });
  e.respondWith(own
    ? fromNetwork().catch(async () => (await caches.match(request, { ignoreSearch: true })) || Response.error())
    : caches.match(request).then((hit) => hit || fromNetwork()));
});
