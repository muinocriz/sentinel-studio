import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

function makeSandbox(extra = {}) {
  const ctx = {
    console,
    Math,
    Date,
    Number,
    Array,
    Object,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    Error,
    TypeError,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Int32Array,
    Float32Array,
    DataView,
    ArrayBuffer,
    Blob,
    TextEncoder,
    TextDecoder,
    URL,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    ...extra,
  };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  return vm.createContext(ctx);
}

test("project-zip: CRC32 slicing-by-8 and ZIP32 STORE round-trip", async () => {
  const sha256Hex = async (bytes) =>
    crypto.createHash("sha256").update(bytes).digest("hex");
  const ctx = makeSandbox({ hash: sha256Hex });
  vm.runInContext(read("js/project-zip.js"), ctx, { filename: "js/project-zip.js" });

  // Standard IEEE 802.3 CRC32 test vector: "123456789" -> 0xcbf43926
  const checkVec = new TextEncoder().encode("123456789");
  assert.equal(ctx.crc32Sync(checkVec), 0xcbf43926);
  assert.equal(await ctx.entryCRC(checkVec), 0xcbf43926);

  // Build a valid minimal project ZIP with project.json + 1 frame
  const writer = ctx.projectWriter();
  const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const frameSha = await writer.add("frames/20250414.jpg", new Blob([fakeJpg]));
  const manifest = {
    schemaVersion: 3,
    title: "测试项目",
    frames: [{ id: "S2B_20250414", date: "2025-04-14", file: "frames/20250414.jpg", sha256: frameSha }],
  };
  await writer.add("project.json", new Blob([JSON.stringify(manifest)]));
  const archive = writer.finish();

  const opened = await ctx.openProjectZip(archive);
  assert.equal(opened.p.schemaVersion, 3);
  assert.equal(opened.p.title, "测试项目");
  const taken = await opened.take("frames/20250414.jpg", frameSha);
  assert.deepEqual([...taken.bytes], [...fakeJpg]);
  assert.equal(opened.files.size, 0);

  // Tampered payload byte must be rejected
  const raw = new Uint8Array(await archive.arrayBuffer());
  raw[30 + "frames/20250414.jpg".length + 2] ^= 0x01;
  const badOpened = await ctx.openProjectZip(new Blob([raw]));
  await assert.rejects(() => badOpened.take("frames/20250414.jpg", frameSha));
});

test("projects: parseImageDimensions for PNG IHDR and JPEG SOF0/SOF2", () => {
  const src = read("js/projects.js");
  const fnStart = src.indexOf("function frameExtension(");
  const fnEnd = src.indexOf("async function exportPack(");
  assert.ok(fnStart >= 0 && fnEnd > fnStart);
  const ctx = makeSandbox();
  vm.runInContext(src.slice(fnStart, fnEnd), ctx, { filename: "js/projects.js" });

  // Synthetic PNG (width=1440, height=1920)
  const png = new Uint8Array(33);
  png.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  png.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
  const pv = new DataView(png.buffer);
  pv.setUint32(16, 1440);
  pv.setUint32(20, 1920);
  assert.equal(ctx.frameExtension(png), "png");
  assert.deepEqual([...ctx.parseImageDimensions(png)], [1440, 1920]);

  // Synthetic JPEG with APP0 + SOF0 (width=720, height=960)
  const jpg = new Uint8Array(32);
  jpg.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46], 0);
  jpg.set([0xff, 0xc0, 0x00, 0x0b, 0x08], 10);
  const jv = new DataView(jpg.buffer);
  jv.setUint16(15, 960);
  jv.setUint16(17, 720);
  assert.equal(ctx.frameExtension(jpg), "jpg");
  assert.deepEqual([...ctx.parseImageDimensions(jpg)], [720, 960]);
});

test("balance-worker: matchLight 256-bin mean/sd, histogram, clamping, and error guards", () => {
  const ctx = makeSandbox({ document: {} });
  vm.runInContext(read("js/balance-worker.js"), ctx, { filename: "js/balance-worker.js" });

  function makeSample(w, h, fn) {
    const data = new Uint8ClampedArray(w * h * 4);
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const v = fn(i);
      data[i * 4] = v;
      data[i * 4 + 1] = v;
      data[i * 4 + 2] = v;
      data[i * 4 + 3] = 255;
      mask[i] = 4; // vegetation
    }
    return { pixels: { width: w, height: h, data }, mask, kind: "precise", land: false };
  }

  // Target is 10 levels darker than base across [60..140]
  const base = makeSample(20, 20, (i) => 70 + (i % 70));
  const target = makeSample(20, 20, (i) => 60 + (i % 70));
  const lutMean = ctx.matchLight(base, target, false, 1);
  assert.equal(lutMean.length, 256);
  assert.ok(Math.abs(lutMean[95] - 10) < 0.05, `expected ~+10, got ${lutMean[95]}`);

  const lutHalf = ctx.matchLight(base, target, false, 0.5);
  assert.ok(Math.abs(lutHalf[95] - 5) < 0.05);

  const lutHist = ctx.matchLight(base, target, true, 1);
  assert.ok(Math.abs(lutHist[95] - 10) <= 1.0, `expected hist ~+10, got ${lutHist[95]}`);

  // All entries must stay within [-18, 18]
  for (let i = 0; i < 256; i++) {
    assert.ok(lutMean[i] >= -18 && lutMean[i] <= 18);
    assert.ok(lutHist[i] >= -18 && lutHist[i] <= 18);
  }

  // Insufficient samples (< 100) throws
  const tiny = makeSample(5, 5, (i) => 80 + i);
  assert.throws(() => ctx.matchLight(tiny, tiny, false, 1), /稳定晴空样本不足/);

  // Flat luminance (sd < 2) throws
  const flat = makeSample(20, 20, () => 100);
  assert.throws(() => ctx.matchLight(flat, flat, false, 1), /样本亮度变化不足/);
});

test("studio: escapeHTML escapes all HTML metacharacters", () => {
  const src = read("js/studio.js");
  const m = src.match(/escapeHTML\s*=\s*\(s\)\s*=>[\s\S]*?\}\[c\]\)\),/);
  assert.ok(m, "escapeHTML definition not found");
  const ctx = makeSandbox();
  vm.runInContext("globalThis." + m[0].slice(0, -1) + ";", ctx);
  assert.equal(
    ctx.escapeHTML(`<img src="x" onerror='alert(1)'> &`),
    "&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&#39;&gt; &amp;",
  );
  assert.equal(ctx.escapeHTML(null), "");
  assert.equal(ctx.escapeHTML(undefined), "");
});

test("catalog: selectMonthly prioritizes month count > gapRisk > Sentinel-2 > cloud", () => {
  const landSrc = read("js/landsat.js");
  const catSrc = read("js/catalog.js");
  const fnStart = catSrc.indexOf("function gapRisk(");
  assert.ok(fnStart >= 0);
  const ctx = makeSandbox();
  vm.runInContext(landSrc, ctx, { filename: "js/landsat.js" });
  vm.runInContext(catSrc.slice(fnStart), ctx, { filename: "js/catalog.js" });

  // Case 1: Same month, Sentinel-2 (18% cloud) preferred over Landsat (2% cloud)
  const r1 = ctx.selectMonthly(
    [
      { id: "S2B_20250414", date: "2025-04-14", cloud: 18 },
      { id: "L8_C2_20250410", date: "2025-04-10", cloud: 2 },
    ],
    0,
  );
  assert.equal(r1.picked.length, 1);
  assert.equal(r1.picked[0].id, "S2B_20250414");

  // Case 2: 15-day interval — keeping 2 months (Jan 28 S2 + Feb 20 Landsat) beats 1 month (S2 only)
  const r2 = ctx.selectMonthly(
    [
      { id: "S2B_20250128", date: "2025-01-28", cloud: 5 },
      { id: "S2C_20250203", date: "2025-02-03", cloud: 3 },
      { id: "L8_C2_20250220", date: "2025-02-20", cloud: 8 },
    ],
    15,
  );
  assert.equal(r2.picked.length, 2);
  assert.deepEqual(
    r2.picked.map((x) => x.id).sort(),
    ["L8_C2_20250220", "S2B_20250128"],
  );
  assert.equal(r2.missed.length, 0);

  // Case 3: Gap-risk L7 SLC-off (after 2003-05-31) avoided when clean frame exists
  const r3 = ctx.selectMonthly(
    [
      { id: "L7_C2_20100610", date: "2010-06-10", cloud: 0 },
      { id: "L5_C2_20100618", date: "2010-06-18", cloud: 12 },
    ],
    0,
  );
  assert.equal(r3.picked[0].id, "L5_C2_20100618");
});

test("integrity: model hashes and sw.js file manifest match workspace files", () => {
  const hdWorker = read("js/hd-worker.js");
  const s2Digest = hdWorker.match(/digest:'([a-f0-9]{64})'/)?.[1];
  const s2Size = Number(hdWorker.match(/size:(\d+)/)?.[1]);
  const s2Buf = fs.readFileSync(path.join(root, "models/sen2sr-lite-rgbn-x4.onnx"));
  assert.equal(s2Buf.byteLength, s2Size);
  assert.equal(crypto.createHash("sha256").update(s2Buf).digest("hex"), s2Digest);

  const landJsonDigest = hdWorker.match(/!==\s*'([a-f0-9]{64})'/)?.[1];
  const landJsonBuf = fs.readFileSync(path.join(root, "models/landsat.json"));
  assert.equal(crypto.createHash("sha256").update(landJsonBuf).digest("hex"), landJsonDigest);

  const sw = read("sw.js");
  const jsFiles = fs
    .readdirSync(path.join(root, "js"))
    .filter((f) => f.endsWith(".js"))
    .map((f) => f.slice(0, -3));
  for (const name of jsFiles) {
    assert.ok(sw.includes(`"${name}"`), `sw.js missing js/${name}.js`);
  }
  const indexVer = read("index.html").match(/class="version"[^>]*>v(\d+\.\d+\.\d+)</)?.[1];
  const swVer = sw.match(/shellVersion\s*=\s*"(\d+\.\d+\.\d+)"/)?.[1];
  assert.ok(indexVer && swVer, "missing version strings");
  assert.equal(indexVer, swVer, "index.html and sw.js versions must match");
});
