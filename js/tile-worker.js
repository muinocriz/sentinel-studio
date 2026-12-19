// One worker per active frame. Networking stays behind the page-wide limiter.
importScripts("../vendor/proj4.js", "../vendor/geotiff.js", "landsat.js", "tiles.js");
const zoneCRS = (code) =>
  "+proj=utm +zone=" +
  (code % 100) +
  (code >= 32700 ? " +south" : "") +
  " +datum=WGS84 +units=m";
let sequence = 0;
const requests = new Map();
function requestBlock(url, range) {
  return new Promise((resolve, reject) => {
    const id = sequence++;
    requests.set(id, { resolve, reject });
    postMessage({ id, url, range });
  });
}
self.onmessage = async ({ data }) => {
  if (data.id !== undefined) {
    const request = requests.get(data.id);
    requests.delete(data.id);
    if (data.error) request.reject(Error(data.error));
    else request.resolve(data);
    return;
  }
  if (!self.OffscreenCanvas?.prototype.convertToBlob || !self.GeoTIFF ||
      !self.proj4 || !new OffscreenCanvas(1, 1).getContext("2d")) {
    postMessage({ frame: null });
    return;
  }
  try {
    const { row, g, width, mode, format } = data;
    const frame = await renderFrame(row, g, width, new AbortController().signal, mode, format);
    postMessage({ frame });
  } catch (e) {
    postMessage({ error: e.message || String(e) });
  }
};
