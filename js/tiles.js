// Limit Range concurrency per COG, synthesize only the hidden range metadata from STAC file:size.
async function windowData(asset, bounds, spacing, signal) {
  const url = new URL(asset.href);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".amazonaws.com"))
    throw Error("不支持的影像地址");
  let slots = [Promise.resolve(), Promise.resolve()],
    turn = 0;
  function request({ headers }) {
    const index = turn++ % 2;
    return (slots[index] = slots[index].then(async () => {
      const r = await fetch(url, { headers, signal });
      if (r.status !== 206) {
        await r.body?.cancel();
        throw Error("无法分段读取 HTTP " + r.status);
      }
      const buf = await r.arrayBuffer(),
        start = Number(headers.Range.match(/\d+/)[0]);
      return {
        ok: true,
        status: 206,
        getData: () => buf,
        getHeader: (key) =>
          r.headers.get(key) ||
          "bytes " +
            start +
            "-" +
            (start + buf.byteLength - 1) +
            "/" +
            (asset["file:size"] || "*"),
      };
    }));
  }
  const tif = await GeoTIFF.fromCustomClient(
    { request },
    { blockSize: 65536 },
    signal,
  );
  const base = await tif.getImage(),
    [x0, , , y0] = base.getBoundingBox();
  let im = base;
  for (let i = 1, n = await tif.getImageCount(); i < n; i++) {
    const next = await tif.getImage(i);
    if (next.getResolution(base)[0] > spacing * 1.02) break;
    im = next;
  }
  const [dx, dy] = im.getResolution(base);
  const l = Math.max(0, Math.floor((bounds[0] - x0) / dx)),
    r = Math.min(im.getWidth(), Math.ceil((bounds[2] - x0) / dx));
  const t = Math.max(0, Math.floor((bounds[3] - y0) / dy)),
    b = Math.min(im.getHeight(), Math.ceil((bounds[1] - y0) / dy));
  if (l >= r || t >= b) return null;
  const data = await im.readRasters({
    window: [l, t, r, b],
    interleave: true,
    signal,
  });
  return (x, y) => {
    const col = Math.floor((x - x0) / dx),
      row = Math.floor((y - y0) / dy);
    if (col < l || col >= r || row < t || row >= b) return null;
    let i = ((row - t) * (r - l) + col - l) * im.getSamplesPerPixel();
    return data.subarray(i, i + im.getSamplesPerPixel());
  };
}
async function mosaic(row, g, width, signal) {
  const step = Math.max(10, g.w / width, g.h / 2160),
    w = Math.round(g.w / step),
    h = Math.round(g.h / step);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d"),
    img = ctx.createImageData(w, h);
  let valid = 0,
    cloud = 0,
    shadow = 0,
    unknown = 0;
  for (const it of row.tiles) {
    const code = it.properties["proj:epsg"];
    if (!code) throw Error("图幅缺少坐标系");
    const tr =
      code === g.epsg
        ? (p) => p
        : proj4(zoneCRS(g.epsg), zoneCRS(code)).forward;
    const corners = [
      [g.l, g.t],
      [g.l + g.w, g.t],
      [g.l, g.t - g.h],
      [g.l + g.w, g.t - g.h],
    ].map((p) => tr(p));
    const xs = corners.map((p) => p[0]),
      ys = corners.map((p) => p[1]),
      bounds = [
        Math.min(...xs) - 100,
        Math.min(...ys) - 100,
        Math.max(...xs) + 100,
        Math.max(...ys) + 100,
      ];
    const rgb = await windowData(it.assets.visual, bounds, step, signal);
    if (!rgb) continue;
    let scl = null;
    if (it.assets.scl)
      try {
        scl = await windowData(it.assets.scl, bounds, step, signal);
      } catch (e) {
        if (signal.aborted) throw e;
      }
    for (let y = 0; y < h; y++) {
      if (y % 128 === 0) {
        await new Promise((r) => setTimeout(r, 0));
        signal.throwIfAborted();
      }
      for (let x = 0; x < w; x++) {
        const pos = (y * w + x) * 4;
        if (img.data[pos + 3]) continue;
        const coord = tr([
          g.l + ((x + 0.5) * g.w) / w,
          g.t - ((y + 0.5) * g.h) / h,
        ]);
        const pixel = rgb(...coord);
        if (!pixel || !(pixel[0] || pixel[1] || pixel[2])) continue;
        const c = scl?.(...coord)?.[0];
        if (c === 0 || c === 1) continue;
        if (c === undefined) unknown++;
        if ([8, 9, 10].includes(c)) cloud++;
        if (c === 3) shadow++;
        valid++;
        img.data.set(pixel.subarray(0, 3), pos);
        img.data[pos + 3] = 255;
      }
    }
  }
  const coverage = (100 * valid) / (w * h);
  if (coverage < 98)
    throw Error("有效覆盖 " + coverage.toFixed(1) + "% 低于 98%");
  ctx.putImageData(img, 0, 0);
  const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.94));
  if (!blob) throw Error("浏览器无法生成图像");
  return {
    id: row.id,
    date: row.date,
    tiles: row.tiles
      .map((t) => t.properties["s2:product_uri"].split("_")[5])
      .join(" + "),
    coverage,
    cloud: unknown ? null : (cloud * 100) / valid,
    shadow: unknown ? null : (shadow * 100) / valid,
    w,
    h,
    blob,
  };
}
