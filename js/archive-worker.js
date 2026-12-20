// Archive worker: slicing-by-8 CRC32, SHA-256, and zlib/unzlib off the main thread.
const CRC_TABLES = (() => {
  const t = Array.from({ length: 8 }, () => new Uint32Array(256));
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    t[0][i] = c >>> 0;
  }
  for (let i = 0; i < 256; i++) {
    let c = t[0][i];
    for (let k = 1; k < 8; k++) {
      c = t[0][c & 255] ^ (c >>> 8);
      t[k][i] = c >>> 0;
    }
  }
  return t;
})();

function crc32Fast(bytes) {
  const t0 = CRC_TABLES[0], t1 = CRC_TABLES[1], t2 = CRC_TABLES[2], t3 = CRC_TABLES[3];
  const t4 = CRC_TABLES[4], t5 = CRC_TABLES[5], t6 = CRC_TABLES[6], t7 = CRC_TABLES[7];
  let crc = 0xffffffff;
  let i = 0;
  const len = bytes.length;
  const end8 = len - 7;
  while (i < end8) {
    crc ^= bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
    crc =
      t7[crc & 255] ^
      t6[(crc >>> 8) & 255] ^
      t5[(crc >>> 16) & 255] ^
      t4[(crc >>> 24) & 255] ^
      t3[bytes[i + 4]] ^
      t2[bytes[i + 5]] ^
      t1[bytes[i + 6]] ^
      t0[bytes[i + 7]];
    i += 8;
  }
  while (i < len) {
    crc = (crc >>> 8) ^ t0[(crc ^ bytes[i++]) & 255];
  }
  return (~crc) >>> 0;
}

async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let hex = "";
  for (let i = 0; i < digest.length; i++) {
    hex += digest[i].toString(16).padStart(2, "0");
  }
  return hex;
}

let fflateLoaded = false;
function ensureFflate() {
  if (!fflateLoaded) {
    importScripts("../vendor/fflate.js");
    fflateLoaded = true;
  }
}

self.onmessage = async ({ data }) => {
  const { id, op, buffer, byteOffset = 0, byteLength, needHash = true, returnBuffer = false, level = 3, maxOut = 0 } = data;
  try {
    if (op === "hashAndCrc") {
      const view = new Uint8Array(buffer, byteOffset, byteLength ?? (buffer.byteLength - byteOffset));
      const crc = crc32Fast(view);
      const sha256 = needHash ? await sha256Hex(view) : "";
      if (returnBuffer) {
        self.postMessage({ id, crc, sha256, buffer }, [buffer]);
      } else {
        self.postMessage({ id, crc, sha256 });
      }
      return;
    }
    if (op === "zlib") {
      ensureFflate();
      const view = new Uint8Array(buffer, byteOffset, byteLength ?? (buffer.byteLength - byteOffset));
      const sha256 = needHash ? await sha256Hex(view) : "";
      const out = fflate.zlibSync(view, { level });
      const transfer = [out.buffer];
      if (returnBuffer) transfer.push(buffer);
      self.postMessage({ id, sha256, out, ...(returnBuffer ? { buffer } : {}) }, transfer);
      return;
    }
    if (op === "unzlib") {
      ensureFflate();
      const view = new Uint8Array(buffer, byteOffset, byteLength ?? (buffer.byteLength - byteOffset));
      const out = maxOut > 0 ? fflate.unzlibSync(view, { out: new Uint8Array(maxOut) }) : fflate.unzlibSync(view);
      const copy = out.byteOffset === 0 && out.byteLength === out.buffer.byteLength ? out : out.slice();
      const transfer = [copy.buffer];
      if (returnBuffer) transfer.push(buffer);
      self.postMessage({ id, out: copy, ...(returnBuffer ? { buffer } : {}) }, transfer);
      return;
    }
    throw Error("未知归档操作: " + op);
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) });
  }
};
