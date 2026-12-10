const CACHE = 'estakhaba-static-v5';
const APP_FILES = ['./','./index.html','./app.js','./manifest.json','./icon-192.png','./icon-512.png','./icon-512-maskable.png','./apple-touch-icon.png'];
/* Install fetches with cache:'reload' so a new build is never pre-seeded from the HTTP cache. */
self.addEventListener('install', event => event.waitUntil(
  caches.open(CACHE)
    .then(cache => Promise.all(APP_FILES.map(path =>
      fetch(new Request(path, { cache: 'reload' }))
        .then(response => { if (response.ok) return cache.put(path, response); })
        .catch(() => {}))))
    .then(() => self.skipWaiting())
));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
 const request=event.request;
 if(request.method!=='GET'||new URL(request.url).origin!==self.location.origin)return;
 if(request.mode==='navigate'){
  event.respondWith(fetch(request).then(response=>{if(response.ok){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put('./index.html',copy));}return response;}).catch(()=>caches.match('./index.html')));return;
 }
 const url=new URL(request.url);
 if(!APP_FILES.some(path=>new URL(path,self.registration.scope).href===url.href))return;
 /* stale-while-revalidate: serve the cached copy, refresh it from the network in the background */
 event.respondWith(caches.match(request).then(cached=>{
  const fresh=fetch(new Request(request.url,{cache:'reload'})).then(response=>{if(response.ok)caches.open(CACHE).then(cache=>cache.put(request,response.clone()));return response;}).catch(()=>null);
  return cached||fresh;
 }));
});
