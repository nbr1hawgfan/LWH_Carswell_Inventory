/* Caches the app shell only. Inventory and count data always come live from the server. */
const CACHE = "carswell-inv-v2.2.0";
const SHELL = ["./", "index.html", "styles.css", "app.js", "counts.js", "print.js", "tags.js", "users.js", "history.js", "orders.js", "config.js", "manifest.json", "assets/fonts/barlow-condensed-latin-700-italic.woff2", "assets/fonts/barlow-condensed-latin-800-italic.woff2", "assets/js/JsBarcode.all.min.js", "assets/js/jszip.min.js", "assets/js/scanner.js", "assets/js/zxing/zxing-reader.js", "assets/js/zxing/zxing_reader.wasm", "tools/tools.js", "tools/distance.js", "tools/tools.css", "tools/cube.js", "tools/forklift.js",
               "assets/fonts/inter-latin-400-normal.woff2", "assets/fonts/inter-latin-600-normal.woff2",
               "assets/fonts/inter-latin-700-normal.woff2", "assets/fonts/oswald-latin-600-normal.woff2",
               "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return; // API, weather + CDN go straight to network
  e.respondWith(fetch(e.request).then((r) => {
    const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request)));
});
