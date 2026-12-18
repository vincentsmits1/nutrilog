// Service worker: maakt de app offline bruikbaar.
// App-bestanden: eerst netwerk (altijd nieuwste versie), offline uit de cache.
// Productdatabase (data/…?v=N): één keer downloaden en daarna altijd uit de cache; nieuwe ?v= = nieuwe download.
const CACHE = 'nutrilog-1.0.4';
const DATA_CACHE = 'nldata';
const ASSETS = ['./', './index.html', './app.js', './persoonlijk.js', './style.css', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('nutrilog-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function dataFirst(req) {
  const cache = await caches.open(DATA_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    const path = new URL(req.url).pathname;
    for (const old of await cache.keys()) if (new URL(old.url).pathname === path) await cache.delete(old); // oude versie weg
    await cache.put(req, res.clone());
  }
  return res;
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Open Food Facts e.d. gewoon via netwerk
  if (url.pathname.includes('/data/')) return e.respondWith(dataFirst(e.request));
  // cache: 'no-cache' → altijd bij GitHub checken of er een nieuwe versie is (GitHub laat anders 10 min. de oude staan)
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then(res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return res; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('./index.html')))
  );
});
