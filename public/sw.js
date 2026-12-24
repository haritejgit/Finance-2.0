// Safe PWA service worker: caches only static app icons/manifest.
// Never caches API responses, HTML pages, RSC payloads, or private ledger data.
const CACHE_NAME = "kf-static-v2";
const STATIC_ASSETS = [
  "/manifest.json",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept or cache API calls, HTML navigations, or RSC data payloads
  if (
    url.pathname.startsWith("/api/") ||
    url.searchParams.has("_rsc") ||
    event.request.mode === "navigate" ||
    event.request.headers.get("accept")?.includes("text/html") ||
    event.request.headers.get("rsc") === "1"
  ) {
    return;
  }

  // Only serve known public static shell icons/manifest from cache when offline
  if (STATIC_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(event.request).then(
        (cached) =>
          cached ||
          fetch(event.request).then((resp) => {
            if (resp.ok) {
              const copy = resp.clone();
              caches.open(CACHE_NAME).then((c) => c.put(event.request, copy)).catch(() => {});
            }
            return resp;
          })
      )
    );
  }
});
