// The page works without a network: everything it is made of is kept here. A new version is fetched when there is one, and used from the next opening.
const V = 'review-10';
const ALL = ['./', 'index.html', 'app.css', 'app.js', 'books.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png', 'fonts/Brill-Roman.ttf', 'fonts/Brill-Italic.ttf', 'fonts/Brill-Bold.ttf', 'fonts/tiro-kannada-kannada-400-normal.woff2'];
addEventListener('install', (e) => e.waitUntil(caches.open(V).then((c) => c.addAll(ALL.map((u) => new Request(u, { cache: 'reload' })))).then(() => skipWaiting())));
addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('review-') && k !== V).map((k) => caches.delete(k)))).then(() => clients.claim())));
addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(V).then((c) => c.match(e.request, { ignoreSearch: true })).then((r) => r || fetch(e.request)));
});
