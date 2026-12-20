// Pure DOM-free streaming PNG writer shared by main thread and hd-png-worker.
// Uses native CompressionStream('deflate') when available, falling back to fflate level 3.
const hdCRC = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let j = 0; j < 8; j++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
  return i;
});
const hdPNGTags = {
  IHDR: new Uint8Array([73, 72, 68, 82]),
  IDAT: new Uint8Array([73, 68, 65, 84]),
  IEND: new Uint8Array([73, 69, 78, 68]),
};
function hdPNGChunk(parts, tag, bytes) {
  const header = new Uint8Array(8),
    tail = new Uint8Array(4);
  new DataView(header.buffer).setUint32(0, bytes.length);
  header.set(hdPNGTags[tag], 4);
  let crc = -1;
  for (let i = 4; i < 8; i++) crc = (crc >>> 8) ^ hdCRC[(crc ^ header[i]) & 255];
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ hdCRC[(crc ^ bytes[i]) & 255];
  new DataView(tail.buffer).setUint32(0, ~crc);
  parts.push(header, bytes, tail);
}
function hdFilterSub(pixels, width, count) {
  const stride = width * 4;
  const scan = new Uint8Array((stride + 1) * count);
  for (let k = 0; k < count; k++) {
    const srcOff = k * stride;
    const dstOff = k * (stride + 1);
    scan[dstOff] = 1; // PNG Sub filter: fast and effective for continuous remote sensing bands.
    const rowStart = dstOff + 1;
    for (let i = 0; i < 4 && i < stride; i++) scan[rowStart + i] = pixels[srcOff + i];
    for (let i = 4; i < stride; i++) scan[rowStart + i] = (pixels[srcOff + i] - pixels[srcOff + i - 4]) & 255;
  }
  return scan;
}
function hdPNG(width, height) {
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])];
  const ihdr = new Uint8Array(13),
    view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr.set([8, 6], 8);
  hdPNGChunk(parts, "IHDR", ihdr);
  let useNative = typeof CompressionStream === "function";
  let writer, readerDone, zstream;
  if (useNative) {
    try {
      const cs = new CompressionStream("deflate");
      writer = cs.writable.getWriter();
      const reader = cs.readable.getReader();
      readerDone = (async () => {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value?.byteLength) hdPNGChunk(parts, "IDAT", value);
        }
      })();
    } catch {
      useNative = false;
    }
  }
  if (!useNative) {
    zstream = new fflate.Zlib({ level: 3 }, (data) => hdPNGChunk(parts, "IDAT", data));
  }
  let rows = 0;
  async function pushPixels(pixels, n) {
    const stride = width * 4;
    for (let y = 0; y < n; y += 32) {
      const count = Math.min(32, n - y);
      const slice = pixels.subarray(y * stride, (y + count) * stride);
      const scan = hdFilterSub(slice, width, count);
      rows += count;
      if (useNative) {
        await writer.write(scan);
      } else {
        zstream.push(scan, rows === height);
      }
    }
  }
  return {
    async append(ctx, n) {
      if (ctx instanceof Uint8ClampedArray || ctx instanceof Uint8Array) {
        await pushPixels(ctx, n);
        return;
      }
      const stride = width * 4;
      for (let y = 0; y < n; y += 32) {
        const count = Math.min(32, n - y);
        const pixels = ctx.getImageData(0, y, width, count).data;
        const scan = hdFilterSub(pixels, width, count);
        rows += count;
        if (useNative) await writer.write(scan);
        else zstream.push(scan, rows === height);
      }
    },
    async finish() {
      if (rows !== height) throw Error("PNG 行数不完整");
      if (useNative) {
        await writer.close();
        await readerDone;
      }
      hdPNGChunk(parts, "IEND", new Uint8Array());
      return new Blob(parts, { type: "image/png" });
    },
  };
}
