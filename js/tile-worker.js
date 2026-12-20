// Persistent tile worker supporting job reuse and graceful cancellation.
importScripts("../vendor/proj4.js", "../vendor/geotiff.js", "landsat.js", "tiles.js");
const zoneCRS = (code) =>
  "+proj=utm +zone=" +
  (code % 100) +
  (code >= 32700 ? " +south" : "") +
  " +datum=WGS84 +units=m";
let sequence = 0;
let activeJob = null;
const requests = new Map();
function requestBlock(url, range) {
  return new Promise((resolve, reject) => {
    const id = sequence++;
    requests.set(id, { resolve, reject });
    postMessage({ id, url, range });
  });
}
const capable = !!(
  self.OffscreenCanvas?.prototype.convertToBlob &&
  self.GeoTIFF &&
  self.proj4 &&
  new OffscreenCanvas(1, 1).getContext("2d")
);
self.onmessage = async ({ data }) => {
  if (data.cancel !== undefined) {
    if (activeJob?.jobId === data.cancel) activeJob.ctrl.abort(new DOMException("已取消", "AbortError"));
    return;
  }
  if (data.id !== undefined) {
    const request = requests.get(data.id);
    if (!request) return;
    requests.delete(data.id);
    if (data.error) request.reject(Error(data.error));
    else request.resolve(data);
    return;
  }
  const { jobId, row, g, width, mode, format } = data;
  if (!capable) {
    postMessage({ jobId, frame: null, unsupported: true });
    return;
  }
  const ctrl = new AbortController();
  activeJob = { jobId, ctrl };
  try {
    const frame = await renderFrame(row, g, width, ctrl.signal, mode, format);
    postMessage({ jobId, frame });
  } catch (e) {
    postMessage({ jobId, error: e?.message || String(e), aborted: e?.name === "AbortError" });
  } finally {
    if (activeJob?.jobId === jobId) activeJob = null;
    for (const [id, req] of requests) {
      requests.delete(id);
      req.reject(new DOMException("已取消", "AbortError"));
    }
  }
};
