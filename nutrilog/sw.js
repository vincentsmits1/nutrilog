// Oude service worker van /nutrilog/NutriLog/ – ruimt zichzelf op en stuurt door. De app staat nu op /nutrilog/.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    await self.registration.unregister();
    (await self.clients.matchAll({ type: 'window' })).forEach(c => c.navigate('../'));
  })());
});
