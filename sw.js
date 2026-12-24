const cacheName='toeic-lc-'+self.registration.scope+'-v3';
const files=['./','./index.html','./style.css','./app.js','./analysis.js','./speech.js','./whisper-worker.js','./manifest.json','./icon-192.png','./icon-512.png'];
self.addEventListener('install',event=>event.waitUntil(caches.open(cacheName).then(c=>c.addAll(files.map(file=>new Request(new URL(file,self.registration.scope),{cache:"reload"})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith('toeic-lc-'+self.registration.scope+'-')&&key!==cacheName)await caches.delete(key);await self.clients.claim()})()));
self.addEventListener('fetch',event=>{if(event.request.method==='GET'&&files.some(p=>new URL(p,self.registration.scope).href===event.request.url))event.respondWith(caches.open(cacheName).then(async c=>(await c.match(event.request))||fetch(event.request)))});




// Only cache the pinned engine on demand. Model weights use Transformers.js' own cache.
const engineRoot = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/';
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(engineRoot)) return;
  event.respondWith((async () => {
    const cache = await caches.open('lc-whisper-engine-3.8.1');
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok) {
      try { await cache.put(request,response.clone()); }
      catch { /* Running online is still possible when the cache is full. */ }
    }
    return response;
  })());
});
