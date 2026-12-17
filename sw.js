// Fleet's service worker: after the first visit, Fleet opens without a network.
//
// It keeps only Fleet's own files: the page, its scripts, styles and icons.
// The fleet itself is never here; it lives in IndexedDB and the team folder.
//
// VERSION is replaced with the commit when GitHub Actions publishes the site,
// so each release replaces the cached copy. test/site.test.js checks that
// SHELL lists every file the app loads.

const VERSION = 'dev';
const CACHE = `fleet-free-${VERSION}`;
const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'js/api.js',
  'js/app.js',
  'js/install.js',
  'js/router.js',
  'js/session.js',
  'js/state.js',
  'js/util.js',
  'js/version.js',
  'js/core/assets-rules.js',
  'js/core/dates.js',
  'js/core/defaults.js',
  'js/core/offroad-rules.js',
  'js/core/tracker.js',
  'js/data/archive.js',
  'js/data/backends.js',
  'js/data/http.js',
  'js/data/idb.js',
  'js/data/ops.js',
  'js/data/queries.js',
  'js/data/service.js',
  'js/data/store.js',
  'js/sheets/csv.js',
  'js/sheets/imports.js',
  'js/sheets/index.js',
  'js/sheets/routes.js',
  'js/sheets/xlsx.js',
  'js/sheets/xml.js',
  'js/sheets/zip.js',
  'js/views/day.js',
  'js/views/items.js',
  'js/views/manage.js',
  'js/views/offroad.js',
  'js/views/plan.js',
  'js/views/sheets.js',
  'js/views/start.js',
  'js/views/team.js',
  'js/views/tracker.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('fleet-free-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Network first, so a new release shows as soon as it is online; the cached
// copy when there is no network.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    } catch (err) {
      const cached = await cache.match(req, { ignoreSearch: true })
        || (req.mode === 'navigate' ? await cache.match('./') : null);
      if (cached) return cached;
      throw err;
    }
  })());
});
