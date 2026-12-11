// Keeps the app shell available offline. Videos are cached separately by source.js.
const SHELL = "shua-shell-v5";
const FILES = ["./", "index.html", "style.css", "app.js", "source.js", "config.js", "manifest.webmanifest", "icon.svg", "icon-192.png"];

self.addEventListener("install", (e) => e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("shua-shell") && k !== SHELL).map((k) => caches.delete(k))))
    .then(() => self.clients.claim())));

// network first for the app's own files (so updates show up), cache when offline
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // no-cache: always ask GitHub whether the file changed (cheap with ETags), so app.js and source.js never mix versions
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then((r) => {
    const copy = r.clone();
    caches.open(SHELL).then((c) => c.put(e.request, copy));
    return r;
  }).catch(() => caches.match(e.request)));
});
