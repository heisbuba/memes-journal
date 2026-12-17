const CACHE = "memej_cache_v3";
const SHELL = [
  "/",
  "/patterns",
  "/charts",
  "/css/tokens.css",
  "/css/base.css",
  "/css/journal.css",
  "/css/patterns.css",
  "/css/charts.css",
  "/js/theme.js",
  "/js/dom.js",
  "/js/api.js",
  "/js/calc.js",
  "/js/tag-input.js",
  "/js/chart-viewer.js",
  "/js/journal.js",
  "/js/patterns-engine.js",
  "/js/patterns.js",
  "/js/charts-browser.js",
  "/assets/icons.svg",
  "/assets/favicon.ico",
  "/assets/favicon.svg",
  "/assets/icons/icon-192.png",
  "/assets/icons/icon-512.png",
  "/assets/icons/apple-touch-icon.png",
  "/assets/fonts/hanken-grotesk-latin-wght-normal.woff2",
  "/assets/fonts/hanken-grotesk-latin-ext-wght-normal.woff2",
  "/manifest.webmanifest"
];
const SLOW_MS = 4000;

self.addEventListener("install", event => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  event.respondWith(networkFirst(request, url));
});

// Network first; falls back to the cached copy when offline, failing or slow.
async function networkFirst(request, url) {
  const cache = await caches.open(CACHE);
  const cacheKey = request.mode === "navigate" && url.pathname === "/" ? "/" : request;
  const cachedResponse = await cache.match(cacheKey);
  try {
    const networkRequest = fetch(request);
    const response = cachedResponse
      ? await Promise.race([networkRequest, new Promise((_, reject) => setTimeout(reject, SLOW_MS))])
      : await networkRequest;
    if (response.status >= 500 && cachedResponse) return cachedResponse;
    if (response.ok && !response.redirected) cache.put(cacheKey, response.clone());
    return response;
  } catch {
    if (cachedResponse) return cachedResponse;
    if (request.mode === "navigate") return (await cache.match("/")) || Response.error();
    return Response.error();
  }
}
