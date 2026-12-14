const C = 'mqlb-game-v1';
const FILES = [
  './', './index.html', './character.js', './manifest.json', './roles.json',
  './vendor/three.module.js',
  './vendor/addons/loaders/GLTFLoader.js',
  './vendor/addons/utils/SkeletonUtils.js',
  './vendor/addons/utils/BufferGeometryUtils.js',
  './models/kk/Body.glb',
  './models/kk/hair_balding.glb',
  './models/kk/hair_short.glb',
  './models/kk/top_tee.glb',
  './models/kk/top_long.glb',
  './models/kk/bottom_trousers.glb',
  './models/kk/bottom_shorts.glb',
  './models/kk/boots_low.glb',
  './models/kk/hat_cap.glb',
  './anim/Rig_Medium_General.glb',
  './anim/Rig_Medium_MovementBasic.glb'
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(C).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== C).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(C).then((c) => c.put(e.request, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match('./index.html', { ignoreSearch: true })))
  );
});
