// Cache only this project's application files. Do not intercept imagery, tokens or maps.
const root = self.registration.scope,
  prefix = "sentinel-studio:" + root,
  cacheName = prefix + "0.111.0";
const paths = [
  "index.html",
  "models/landsat.json",
  "vendor/leaflet.js",
  "vendor/leaflet.css",
  "vendor/proj4.js",
  "vendor/fflate.js",
  "vendor/geotiff.js",
  "vendor/mediabunny.js",
  ...[
    "landsat",
    "catalog",
    "cdse",
    "map",
    "viewport", "studio", "ai-versions",
    "tiles",
    "spectral",
    "pan",
    "hd", "hd-worker", "hd-png", "hd-raster", "hd-png-worker", "hd-region",
    "balance", "balance-worker", "balance-gpu",
    "tile-worker",
    "batch",
    "osm", "framing", "art",
    "video",
    "review",
    "projects", "project-zip", "project-assets", "archive-worker",
  ].map((name) => "js/" + name + ".js"),
  "assets/S2B_MSIL2A_20250414T031519_N0511_R118.jpg",
  "assets/S2C_MSIL2A_20250419T031601_N0511_R118.jpg",
  "assets/S2C_MSIL2A_20250429T031601_N0511_R118.jpg",
].map((s) => new URL(s, root).href);
self.addEventListener("message", (event) => {
  if (event.data?.type === "ACTIVATE_STUDIO_UPDATE")
    event.waitUntil(self.skipWaiting());
});
self.addEventListener("install", (e) =>
  e.waitUntil(
    caches
      .open(cacheName)
      .then((c) =>
        c.addAll(paths.map((url) => new Request(url, { cache: "reload" }))),
      ),
  ),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (
          key.startsWith(prefix) &&
          key !== cacheName &&
          /^\d+\.\d+\.\d+$/.test(key.slice(prefix.length))
        )
          await caches.delete(key);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  u.search = "";
  const path = u.href === root ? paths[0] : u.href;
  if (e.request.method !== "GET" || !paths.includes(path)) return;
  e.respondWith(
    caches
      .open(cacheName)
      .then(async (c) => (await c.match(path)) || fetch(e.request)),
  );
});
