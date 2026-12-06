const CACHE='hikayat-v2-d';
const ASSETS=["./", "./index.html", "./manifest.webmanifest", "./icon.svg", "./icon-mask.svg", "./data-1.js", "./data-2.js", "./data-3.js", "./data-4.js", "./data-5.js", "./aud-1.js", "./voice-1.js", "./voice-2.js", "./voice-3.js"];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==CACHE).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;e.respondWith(caches.match(e.request,{ignoreSearch:true}).then(h=>h||fetch(e.request).then(r=>{const c=r.clone();caches.open(CACHE).then(a=>a.put(e.request,c));return r}).catch(()=>caches.match('./index.html'))))});
