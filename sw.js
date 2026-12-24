// Cache only this project's application files in split buckets. Do not intercept imagery, tokens or maps.
const root = self.registration.scope,
  shellPrefix = "sentinel-studio:" + root,
  assetsPrefix = "sentinel-studio-assets:" + root,
  vendorPrefix = "sentinel-studio-vendor:" + root,
  shellVersion = "0.121.0",
  assetsVersion = "v1",
  vendorVersion = "v1",
  shellCache = shellPrefix + shellVersion,
  assetsCache = assetsPrefix + assetsVersion,
  vendorCache = vendorPrefix + vendorVersion;

const toURLs = (list) => list.map((s) => new URL(s, root).href);

const shellPaths = toURLs([
  "index.html",
  "models/landsat.json",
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
    "osm", "ranges", "distance", "framing", "art",
    "video",
    "review",
    "alos-worker", "projects", "project-zip", "project-assets", "archive-worker",
  ].map((name) => "js/" + name + ".js"),
]);

const assetPaths = toURLs([
  "vendor/proj4.js",
  "assets/S2B_MSIL2A_20250414T031519_N0511_R118.jpg",
  "assets/S2C_MSIL2A_20250419T031601_N0511_R118.jpg",
  "assets/S2C_MSIL2A_20250429T031601_N0511_R118.jpg",
]);

const vendorPaths = toURLs([
  "vendor/leaflet.js",
  "vendor/leaflet.css",
  "vendor/fflate.js",
  "vendor/geotiff.js",
  "vendor/mediabunny.js",
]);

const shellSet = new Set(shellPaths);
const assetSet = new Set(assetPaths);
const vendorSet = new Set(vendorPaths);

async function populateMissing(name, urls) {
  const cache = await caches.open(name);
  const missing = [];
  for (const url of urls) {
    if (!(await cache.match(url))) missing.push(url);
  }
  if (missing.length) {
    await cache.addAll(missing.map((url) => new Request(url, { cache: "reload" })));
  }
}

self.addEventListener("message", (event) => {
  if (event.data?.type === "ACTIVATE_STUDIO_UPDATE")
    event.waitUntil(self.skipWaiting());
});

self.addEventListener("install", (e) =>
  e.waitUntil(
    Promise.all([
      caches
        .open(shellCache)
        .then((c) =>
          c.addAll(shellPaths.map((url) => new Request(url, { cache: "reload" }))),
        ),
      populateMissing(assetsCache, assetPaths),
      populateMissing(vendorCache, vendorPaths),
    ]),
  ),
);

self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (
          (key.startsWith(shellPrefix) &&
            key !== shellCache &&
            /^\d+\.\d+\.\d+$/.test(key.slice(shellPrefix.length))) ||
          (key.startsWith(assetsPrefix) && key !== assetsCache) ||
          (key.startsWith(vendorPrefix) && key !== vendorCache)
        ) {
          await caches.delete(key);
        }
      }
      await self.clients.claim();
    })(),
  ),
);

async function serveFromBucket(bucket, path, request) {
  const cache = await caches.open(bucket);
  const hit = await cache.match(path);
  if (hit) return hit;
  const response = await fetch(request);
  if (response && response.ok && bucket !== shellCache) {
    cache.put(path, response.clone()).catch(() => {});
  }
  return response;
}

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const u = new URL(e.request.url);
  u.search = "";
  const path = u.href === root ? shellPaths[0] : u.href;
  if (shellSet.has(path)) {
    e.respondWith(serveFromBucket(shellCache, path, e.request));
  } else if (assetSet.has(path)) {
    e.respondWith(serveFromBucket(assetsCache, path, e.request));
  } else if (vendorSet.has(path)) {
    e.respondWith(serveFromBucket(vendorCache, path, e.request));
  }
});
