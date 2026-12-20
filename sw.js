// Learn with Kiko offline support. Version 1975a42217
const CACHE = 'kiko-1975a42217';
const SHELL = ["./","index.html","manifest.webmanifest","manifest-ios.webmanifest","icons/icon-192.png","icons/icon-512.png","icons/apple-touch-icon.png","icons/icon-maskable-512.png"];
// (fresh from the website, not the browser's own copy: a new version must never keep an old page for offline use)
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())); });
// Kiko's voice packs are named by their content, so they live in their own cache that outlasts updates: an update
// only downloads the packs that changed (the app lets go of packs the new list no longer has).
const VOICE = 'kiko-voice';
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== VOICE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (req.mode === 'navigate') {
    // fresh page when online, saved page when offline
    e.respondWith(fetch(req).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('index.html', copy)); return res; }).catch(() => caches.match('index.html')));
    return;
  }
  const url = new URL(req.url);
  if (url.searchParams.has('fresh')) return; // the app asked for the newest copy: straight from the website
  if (url.pathname.includes('/tts/')) return; // the voice model: its worker keeps its own copy (no second copy here)
  if (url.pathname.includes('/api/')) return; // family sync: always live
  if (url.pathname.includes('/voice/') && url.pathname.endsWith('.mp3')) {
    e.respondWith(caches.open(VOICE).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }))));
    return;
  }
  if (url.pathname.endsWith('/voice/index.json')) {
    // the list of recordings: the newest when the website answers within 3 seconds, otherwise the saved copy
    // (it still matches the voice packs this device has: they are named by their content)
    e.respondWith(new Promise((resolve) => {
      let done = false;
      const give = (res) => { if (!done && res) { done = true; resolve(res); } };
      const slow = setTimeout(() => caches.match(req).then(give), 3000);
      fetch(req).then((res) => { clearTimeout(slow); if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } give(res); })
        .catch(() => { clearTimeout(slow); caches.match(req).then((hit) => give(hit || Response.error())); });
    }));
    return;
  }
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; })));
});
