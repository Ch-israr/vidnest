/* ==========================================================================
   VidNest service worker — public site only (app shell, static assets, offline)

   Safety rules baked into this file:
   - Only same-origin GET requests for a short allowlist of PUBLIC paths are
     handled at all. Everything else (/api/*, secret panel paths, unknown URLs,
     anything carrying an unexpected extension) goes straight to the network
     and is never cached or answered from a cache.
   - Pages are network-first (cache only as an offline fallback); CSS/JS/icons
     are stale-while-revalidate so a deploy reaches visitors on next load.
   - A cached page/asset is only stored when the response is a same-origin 200.
   ========================================================================== */

const VERSION = 'v1';
const SHELL_CACHE = `vidnest-shell-${VERSION}`;
const RUNTIME_CACHE = `vidnest-runtime-${VERSION}`;
const OFFLINE_URL = '/offline.html';

const PRECACHE = [
  OFFLINE_URL,
  '/css/base.css',
  '/css/auth.css',
  '/css/feed.css',
  '/css/watch.css',
  '/css/upload.css',
  '/js/app.js',
  '/js/auth.js',
  '/js/auth-page.js',
  '/js/continue-watching.js',
  '/js/home.js',
  '/js/icons.js',
  '/js/shared.js',
  '/js/util.js',
  '/js/watch.js',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
  '/og-default.png',
];

// Exact public files that may be cached when fetched as subresources.
const PUBLIC_FILES = new Set([
  '/offline.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/og-default.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
  '/icons/favicon-32.png',
]);

// Public asset folders. A path must start with one of these and contain no
// traversal segments.
const PUBLIC_PREFIXES = ['/css/', '/js/', '/icons/'];

// Public page navigations. The home and watch documents get an offline cache;
// account pages simply fall back to the offline page.
const WATCH_PATH_RE = /^\/watch\/[A-Za-z0-9]{8,32}$/;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await Promise.all(
        PRECACHE.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => {
            /* one missing file must not abort the install */
          })
        )
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== SHELL_CACHE && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

function isPublicStatic(path) {
  if (PUBLIC_FILES.has(path)) return true;
  if (!PUBLIC_PREFIXES.some((prefix) => path.startsWith(prefix))) return false;
  return !path.includes('..') && !path.includes('//') && path.length <= 120;
}

function isPublicNavigation(path) {
  return (
    path === '/' ||
    path === '/index.html' ||
    path === '/signin' ||
    path === '/signup' ||
    WATCH_PATH_RE.test(path)
  );
}

function isCacheableNavigation(path) {
  return path === '/' || path === '/index.html' || WATCH_PATH_RE.test(path);
}

function navigationKey(path) {
  return path === '/index.html' ? '/' : path;
}

function offlineResponse() {
  return new Response('You are offline. Reconnect to keep watching.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function handleNavigation(request, path) {
  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === 'basic' && isCacheableNavigation(path)) {
      const type = response.headers.get('Content-Type') || '';
      if (type.toLowerCase().includes('text/html')) {
        const cache = await caches.open(RUNTIME_CACHE);
        cache.put(navigationKey(path), response.clone()).catch(() => {});
      }
    }
    return response;
  } catch (error) {
    if (isCacheableNavigation(path)) {
      const cached = await caches.match(navigationKey(path));
      if (cached) return cached;
    }
    const offline = await caches.match(OFFLINE_URL);
    if (offline) return offline;
    return offlineResponse();
  }
}

async function handleStatic(request) {
  const cached = await caches.match(request, { ignoreSearch: true });
  const network = fetch(request)
    .then(async (response) => {
      if (response && response.ok && response.type === 'basic') {
        const cache = await caches.open(RUNTIME_CACHE);
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    })
    .catch(() => null);

  if (cached) return cached;
  const response = await network;
  return response || offlineResponse();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  const path = url.pathname;

  if (request.mode === 'navigate') {
    if (isPublicNavigation(path)) {
      event.respondWith(handleNavigation(request, path));
    }
    // Any other navigation (secret panel, unknown URLs) is left untouched.
    return;
  }

  if (isPublicStatic(path)) {
    event.respondWith(handleStatic(request));
  }
});
