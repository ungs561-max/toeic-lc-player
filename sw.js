const cacheName='toeic-lc-'+self.registration.scope+'-v2';
const files=['./','./index.html','./style.css','./app.js','./manifest.json','./icon-192.png','./icon-512.png'];
self.addEventListener('install',event=>event.waitUntil(caches.open(cacheName).then(c=>c.addAll(files.map(file=>new Request(new URL(file,self.registration.scope),{cache:"reload"})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith('toeic-lc-'+self.registration.scope+'-')&&key!==cacheName)await caches.delete(key);await self.clients.claim()})()));
self.addEventListener('fetch',event=>{if(event.request.method==='GET'&&files.some(p=>new URL(p,self.registration.scope).href===event.request.url))event.respondWith(caches.open(cacheName).then(async c=>(await c.match(event.request))||fetch(event.request)))});


