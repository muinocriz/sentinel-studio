// Page-wide COG scheduler: active Range transfers, not whole frames.
const tileThread = typeof document === "undefined";
const workerURL = tileThread ? null : new URL("tile-worker.js", document.currentScript.src);

function rangeDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const cancel = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal.addEventListener("abort", cancel, { once: true });
  });
}
const rangeControl = {
  limit: 8, busy: 0, waiting: [], cooldown: 0, timer: null,
  blocked: new Map(), bytes: 0, completed: 0, retries: 0, pressure: 0,
  lastWarning: "",
  setLimit(n) { this.limit = n; this.pump(); },
  pump() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.waiting.length) return;
    const delay = this.cooldown - Date.now();
    if (delay > 0) {
      this.timer = setTimeout(() => this.pump(), Math.min(delay, 2147483647));
      return;
    }
    while (this.busy < this.limit && this.waiting.length) {
      const job = this.waiting.shift();
      job.signal.removeEventListener("abort", job.cancel);
      if (job.signal.aborted) { job.reject(job.signal.reason); continue; }
      this.busy++;
      Promise.resolve().then(job.work).then(job.resolve, job.reject).finally(() => {
        this.busy--;
        this.pump();
      });
    }
  },
  run(work, signal) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return; }
      const job = { work, signal, resolve, reject };
      job.cancel = () => {
        const i = this.waiting.indexOf(job);
        if (i >= 0) this.waiting.splice(i, 1);
        reject(signal.reason);
        this.pump();
      };
      signal.addEventListener("abort", job.cancel, { once: true });
      this.waiting.push(job);
      this.pump();
    });
  },
  slow(ms, message) {
    this.pressure++;
    this.lastWarning = message;
    this.cooldown = Math.max(this.cooldown, Date.now() + ms);
    this.setLimit(Math.max(2, Math.floor(this.limit / 2)));
  },
};
function retryAfterMs(value) {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}
async function fetchBlock(url, range, signal) {
  if (tileThread) return requestBlock(url.href, range);
  const host = new URL(url).host;
  const original=host===landHost?new URL(url):null;
  let refreshed=false;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    if(original)url=await signLand(original,signal);
    try {
      return await rangeControl.run(async () => {
        signal.throwIfAborted();
        if ((rangeControl.blocked.get(host) || 0) > Date.now())
          throw Object.assign(Error("HTTP 403：影像源暂停访问，请稍后重试"), { status: 403 });
        const request = new AbortController();
        const cancel = () => request.abort(signal.reason);
        signal.addEventListener("abort", cancel, { once: true });
        const timer = setTimeout(() => request.abort(), 45000);
        try {
          const r = await fetch(url, { headers: { Range: range }, signal: request.signal });
          if (r.status !== 206) {
            const status = r.status;
            const retryMs = retryAfterMs(r.headers.get("Retry-After"));
            await r.body?.cancel().catch(() => {});
            const error = Object.assign(Error("无法分段读取 HTTP " + status), { status, retryMs });
            if(status===403&&original&&!refreshed)throw error;
            if (status === 403) {
              rangeControl.blocked.set(host, Date.now() + 60000);
              rangeControl.slow(1000, "HTTP 403：影像源暂停 60 秒");
            } else if (status === 429 || status === 503) {
              rangeControl.slow(Math.max(retryMs, 2000 * 2 ** attempt + Math.random() * 500),
                "HTTP " + status + "：降低并发并等待重试");
            }
            throw error;
          }
          const buf = await r.arrayBuffer();
          rangeControl.bytes += buf.byteLength;
          rangeControl.completed++;
          return { buf, contentType: r.headers.get("Content-Type"), contentRange: r.headers.get("Content-Range") };
        } finally {
          clearTimeout(timer);
          signal.removeEventListener("abort", cancel);
        }
      }, signal);
    } catch (error) {
      signal.throwIfAborted();
      const status = error.status;
      if(status===403&&original&&!refreshed){
        refreshed=true;
        if(landToken?.token && new URLSearchParams(landToken.token).get("sig")===url.searchParams.get("sig")) landToken=null;
        continue;
      }
      const transient = !status || status === 408 || status === 429 || status >= 500;
      if (!transient || attempt >= 2) throw error;
      rangeControl.retries++;
      if (status !== 429 && status !== 503) {
        const delay = Math.max(error.retryMs || 0, 700 * 2 ** attempt + Math.random() * 400);
        rangeControl.pressure++;
        rangeControl.lastWarning = status ? "HTTP " + status + "：分段重试" : "网络异常或超时：分段重试";
        rangeControl.setLimit(Math.max(2, Math.floor(rangeControl.limit / 2)));
        await rangeDelay(delay, signal);
      } else {
        // Shared cooldown is enforced before any new Range transfer.
        await rangeDelay(200 + Math.random() * 300, signal);
      }
    }
  }
}

// Persistent worker pool avoids repeating importScripts/JIT per frame.
const tileWorkerPool = [];
let tileWorkerUnsupported = false;
let tileJobSeq = 0;
function takeTileWorker() {
  if (tileWorkerUnsupported) return null;
  while (tileWorkerPool.length) {
    const slot = tileWorkerPool.pop();
    clearTimeout(slot.idleTimer);
    return slot.worker;
  }
  try {
    return new Worker(workerURL);
  } catch {
    tileWorkerUnsupported = true;
    return null;
  }
}
function returnTileWorker(worker) {
  if (!worker) return;
  worker.onmessage = worker.onerror = worker.onmessageerror = null;
  if (tileWorkerPool.length >= 8) {
    worker.terminate();
    return;
  }
  const slot = { worker, idleTimer: null };
  slot.idleTimer = setTimeout(() => {
    const idx = tileWorkerPool.indexOf(slot);
    if (idx >= 0) tileWorkerPool.splice(idx, 1);
    worker.terminate();
  }, 30000);
  tileWorkerPool.push(slot);
}
function runTileWorker(row, g, width, signal, mode, format = 'jpeg') {
  return new Promise((resolve, reject) => {
    const worker = takeTileWorker();
    if (!worker) {
      resolve(null);
      return;
    }
    const jobId = ++tileJobSeq;
    let done = false;
    function finish(result, error, recycle = true) {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", cancel);
      if (recycle) returnTileWorker(worker);
      else worker.terminate();
      if (error) reject(error);
      else resolve(result);
    }
    const cancel = () => {
      try { worker.postMessage({ cancel: jobId }); } catch {}
      finish(null, signal.reason, false);
    };
    signal.addEventListener("abort", cancel);
    worker.onerror = () => finish(null, Error("瓦片解码线程异常，请重试"), false);
    worker.onmessageerror = () => finish(null, Error("瓦片线程消息解析失败"), false);
    worker.onmessage = async ({ data }) => {
      if (done) return;
      if (data.id === undefined) {
        if (data.jobId !== jobId) return;
        if (data.unsupported) {
          tileWorkerUnsupported = true;
          finish(null, null, false);
          return;
        }
        finish(data.frame, data.error && Error(data.error), !data.aborted);
        return;
      }
      const { id, url, range } = data;
      try {
        const block = await fetchBlock(url, range, signal);
        if (!done) worker.postMessage({ id, ...block }, [block.buf]);
      } catch (e) {
        if (!done) worker.postMessage({ id, error: e.message });
      }
    };
    const transfer = [];
    const payloadRow = row.pan?.gains ? { ...row, pan: { ...row.pan, gains: row.pan.gains } } : row;
    if (payloadRow.pan?.gains?.buffer instanceof ArrayBuffer) {
      transfer.push(payloadRow.pan.gains.buffer);
    }
    try {
      worker.postMessage({ jobId, row: payloadRow, g, width, mode, format }, transfer);
    } catch {
      finish(null, null, false);
    }
  });
}
// The page and one-shot tile workers share decoded SCL windows in IndexedDB.
// Keep metadata separate so eviction never clones the other raster buffers.
let sclDatabase;
function openSclDatabase(){
  if(!sclDatabase){
    const root=new URL('../',tileThread?self.location.href:workerURL);
    sclDatabase=new Promise((resolve,reject)=>{
      const req=indexedDB.open('sentinel-scl-v1:'+root.pathname,1);
      req.onupgradeneeded=()=>{
        req.result.createObjectStore('windows');
        req.result.createObjectStore('meta',{keyPath:'key'}).createIndex('asset','asset');
      };
      req.onsuccess=()=>{
        const d=req.result;
        d.onversionchange=()=>{d.close();sclDatabase=null;};
        resolve(d);
      };
      req.onblocked=()=>{sclDatabase=null;reject(Error('缓存库被其他页面占用'));};
      req.onerror=()=>{sclDatabase=null;reject(req.error);};
    });
  }
  return sclDatabase;
}

const sclLifetime=90*86400000;
function sclAsset(it){
  const a=it.assets.scl;
  return JSON.stringify([it.id,it.properties['s2:product_uri'],it.properties.updated,
    it.properties['proj:epsg'],a.href,a['file:size'],a['file:checksum']]);
}
async function cachedScl(asset,bounds,spacing){
  const db=await openSclDatabase();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['windows','meta']);
    tx.onabort=()=>reject(tx.error);
    tx.onerror=()=>reject(tx.error);
    const q=tx.objectStore('meta').index('asset').getAll(asset);
    q.onsuccess=()=>{
      const match=q.result.find(m=>Date.now()-m.time<sclLifetime &&
        m.min<=spacing*1.02 && spacing*1.02<m.max &&
        m.bounds.every((v,i)=>i<2?v<=bounds[i]:v>=bounds[i]));
      if(!match) return resolve(null);
      const data=tx.objectStore('windows').get(match.key);
      data.onsuccess=()=>{
        const a=data.result;
        resolve(a?.data?.byteLength===match.bytes ? a : null);
      };
    };
  });
}
async function storeScl(asset,bounds,min,max,raster,signal){
  const bytes=raster.data.byteLength;
  if(!bytes || bytes>32*1024*1024) return;
  const info=await navigator.storage?.estimate?.().catch(()=>null);
  const free=info ? info.quota-info.usage : NaN;
  const sclBudget=Number.isFinite(free)?Math.min(2**31,free*.2):128*1024*1024;
  if(bytes>sclBudget) return;
  const db=await openSclDatabase();
  signal.throwIfAborted();
  const key=JSON.stringify([asset,bounds,min]);
  await new Promise((resolve,reject)=>{
    const tx=db.transaction(['windows','meta'],'readwrite');
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error);
    tx.onerror=()=>reject(tx.error);
    const meta=tx.objectStore('meta'),windows=tx.objectStore('windows');
    const all=meta.getAll();
    all.onsuccess=()=>{
      if(signal.aborted) return tx.abort();
      let total=bytes,count=1;
      const time=Date.now();
      for(const m of all.result.sort((a,b)=>b.time-a.time)){
        if(m.key===key) continue;
        if(time-m.time>=sclLifetime || total+m.bytes>sclBudget || count>=512){
          windows.delete(m.key);meta.delete(m.key);
        }else{total+=m.bytes;count++;}
      }
      windows.put(raster,key);
      meta.put({key,asset,bounds,min,max,bytes,time});
    };
  });
}
function rasterReader(raster){
  const {x0,y0,dx,dy,l,r,t,b,samples,data}=raster;
  const fn=(x,y)=>{
    const col=Math.floor((x-x0)/dx),row=Math.floor((y-y0)/dy);
    if(col<l||col>=r||row<t||row>=b) return null;
    const i=((row-t)*(r-l)+col-l)*samples;
    return data.subarray(i,i+samples);
  };
  fn.raw=raster;
  return fn;
}

// Build a fast coordinate mapper: exact linear walk for same CRS, 16x16 bilinear mesh for cross-zone.
function makeProjector(g,w,h,srcEpsg,dstEpsg){
  if(srcEpsg===dstEpsg) return null;
  const tr=proj4(zoneCRS(srcEpsg),zoneCRS(dstEpsg)).forward;
  const step=16;
  const gxN=Math.ceil(w/step)+1, gyN=Math.ceil(h/step)+1;
  const gx=new Float64Array(gxN*gyN), gy=new Float64Array(gxN*gyN);
  const scaleX=g.w/w, scaleY=g.h/h;
  for(let j=0;j<gyN;j++){
    const py=g.t-(j*step+0.5)*scaleY;
    for(let i=0;i<gxN;i++){
      const px=g.l+(i*step+0.5)*scaleX;
      const p=tr([px,py]);
      const idx=j*gxN+i;
      gx[idx]=p[0]; gy[idx]=p[1];
    }
  }
  return {step,gxN,gyN,gx,gy};
}

// Limit Range concurrency per COG, synthesize only the hidden range metadata from STAC file:size.
// LRU cache pins COG header blocks (bytes=0-*) and shares open GeoTIFF instances across stripes.
function hdRangeReader(limit){
  const entries=new Map();
  let bytes=0;
  const reader=async (url,range,signal)=>{
    signal?.throwIfAborted();
    const key=url.href+' '+range;
    let rec=entries.get(key);
    if(rec){
      // Refresh LRU order on hit.
      entries.delete(key);
      entries.set(key,rec);
    }else{
      const ctrl=new AbortController();
      const pinned=/^bytes=0-/.test(range);
      rec={ctrl,waiters:0,size:0,done:false,pinned,promise:null};
      rec.promise=fetchBlock(url,range,ctrl.signal).then(block=>{
        rec.done=true;
        rec.size=block.buf.byteLength;
        bytes+=rec.size;
        for(const pass of [false,true]){
          if(bytes<=limit)break;
          for(const [k,v] of entries){
            if(bytes<=limit)break;
            if(v.size && k!==key && (!v.pinned || pass)){
              bytes-=v.size;entries.delete(k);
            }
          }
        }
        return block;
      },error=>{entries.delete(key);throw error;});
      entries.set(key,rec);
    }
    rec.waiters++;
    let block;
    try{
      block=await new Promise((resolve,reject)=>{
        if(signal?.aborted)return reject(signal.reason);
        const onAbort=()=>reject(signal.reason);
        signal?.addEventListener('abort',onAbort,{once:true});
        rec.promise.then(
          val=>{signal?.removeEventListener('abort',onAbort);resolve(val);},
          err=>{signal?.removeEventListener('abort',onAbort);reject(err);}
        );
      });
    }finally{
      rec.waiters--;
      if(!rec.done && rec.waiters<=0){
        entries.delete(key);
        rec.ctrl.abort();
      }
    }
    signal?.throwIfAborted();
    return {...block,buf:block.buf.slice(0)};
  };
  reader.tiffs=new Map();
  return reader;
}
async function windowData(asset, bounds, spacing, signal, cacheKey=null,readRange=fetchBlock) {
  const url = new URL(asset.href);
  if (url.protocol !== "https:" || (!url.hostname.endsWith(".amazonaws.com") && url.hostname!==landHost))
    throw Error("不支持的影像地址");
  if(cacheKey){
    const hit=await cachedScl(cacheKey,bounds,spacing).catch(()=>null);
    signal.throwIfAborted();
    if(hit) return rasterReader(hit);
  }
  let requestError;
  function makeRequest(sig, onError) {
    return async function request({ headers }) {
      const range = headers.Range;
      try {
        const { buf, contentRange, contentType } = await readRange(url, range, sig);
        const start = Number(range.match(/\d+/)[0]);
        const end = start + buf.byteLength - 1;
        const total = Number(asset["file:size"]);
        // The bundled GeoTIFF reader accepts null for unknown size, but rejects "/*".
        const known = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(contentRange?.trim() || "");
        if (!buf.byteLength) throw Error("分段响应为空");
        if (known && (+known[1] !== start || +known[2] !== end || +known[3] <= end))
          throw Error("响应分段与请求范围不一致");
        const size = known ? +known[3] : total;
        const header = Number.isSafeInteger(size) && size > end
          ? "bytes " + start + "-" + end + "/" + size : null;
        return {
          ok: true,
          status: 206,
          getData: () => buf,
          getHeader: key => key.toLowerCase() === "content-range" ? header
            : key.toLowerCase() === "content-type" ? contentType || "application/octet-stream" : null,
        };
      } catch (error) {
        sig?.throwIfAborted();
        onError(Error("分段读取 " + range + " · " + error.message));
        throw error;
      }
    };
  }
  try {
    if (typeof GeoTIFF === "undefined") await ensureGeoTIFF();
    signal.throwIfAborted();
    // Reuse open GeoTIFF & overview directory when a shared hdRangeReader is supplied.
    let opened;
    if(readRange.tiffs){
      let cached=readRange.tiffs.get(url.href);
      if(!cached){
        const sharedReq = makeRequest(undefined, err => { cached && (cached.lastError = err); });
        cached=(async()=>{
          const tif = await GeoTIFF.fromCustomClient(
            { request: sharedReq },
            { blockSize: 262144, cacheSize: 32 },
            signal,
          );
          const base = await tif.getImage();
          const [x0, , , y0] = base.getBoundingBox();
          const images=[base];
          for (let i = 1, n = await tif.getImageCount(); i < n; i++) images.push(await tif.getImage(i));
          return {tif,base,x0,y0,images};
        })().catch(e=>{readRange.tiffs.delete(url.href);throw e;});
        readRange.tiffs.set(url.href,cached);
      }
      opened=await cached;
      signal.throwIfAborted();
    }else{
      const tif = await GeoTIFF.fromCustomClient(
        { request: makeRequest(signal, err => { requestError ??= err; }) },
        { blockSize: 262144, cacheSize: 32 },
        signal,
      );
      const base = await tif.getImage();
      const [x0, , , y0] = base.getBoundingBox();
      const images=[base];
      for (let i = 1, n = await tif.getImageCount(); i < n; i++) images.push(await tif.getImage(i));
      opened={tif,base,x0,y0,images};
    }
    const {base,x0,y0,images}=opened;
    let im = base, min=0, max=Infinity;
    for (let i = 1; i < images.length; i++) {
      const next = images[i];
      const resolution=next.getResolution(base)[0];
      if (resolution > spacing * 1.02) {max=resolution;break;}
      min=resolution;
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
    const raster={x0,y0,dx,dy,l,r,t,b,samples:im.getSamplesPerPixel(),data};
    if(cacheKey){
      await storeScl(cacheKey,bounds,min,max,raster,signal).catch(()=>{});
      signal.throwIfAborted();
    }
    return rasterReader(raster);
  } catch (error) {
    signal.throwIfAborted();
    // BlockedSource can replace a rejected request with a generic aggregate error.
    throw requestError || error;
  }
}
async function mosaic(row, g, width, parent, mode = 'full', format = 'jpeg') {
  const job = new AbortController();
  const stopJob = () => job.abort();
  parent.throwIfAborted();
  parent.addEventListener("abort", stopJob);
  try {
    if (typeof Worker === "function" && typeof OffscreenCanvas === "function") {
      const frame = await runTileWorker(row, g, width, job.signal, mode, format);
      if (frame) return frame;
    }
    job.signal.throwIfAborted();
    return await renderFrame(row, g, width, job.signal, mode, format);
  } finally {
    parent.removeEventListener("abort", stopJob);
    stopJob();
  }
}
// Estimate marginal coverage on a small geographic grid. STAC boxes can
// overestimate the footprint, so ordering never removes fallback candidates.
function planTiles(tiles,g){
  const candidates=tiles.map(it=>({it,cells:[]}));
  if(tiles.length<2 || !g.bbox || !tiles.every(it=>it.bbox?.length===4 && it.bbox.every(Number.isFinite)))
    return candidates.map(({it})=>({it,parallel:tiles.length>1}));
  const [left,bottom,right,top]=g.bbox;
  const side=16;
  for(const c of candidates){
    const [west,south,east,north]=c.it.bbox;
    for(let j=0;j<side;j++) for(let i=0;i<side;i++){
      const lon=left+(right-left)*(i+.5)/side;
      const lat=bottom+(top-bottom)*(j+.5)/side;
      if(lon>=west && lon<=east && lat>=south && lat<=north) c.cells.push(j*side+i);
    }
  }
  const covered=new Set(),plan=[];
  while(candidates.length){
    let best=0,gain=-1;
    candidates.forEach(({cells},i)=>{
      let score=0;
      for(const cell of cells) if(!covered.has(cell)) score++;
      if(score>gain){best=i;gain=score;}
    });
    const [{it,cells}]=candidates.splice(best,1);
    for(const cell of cells) covered.add(cell);
    plan.push({it,parallel:gain>0 && covered.size<side*side});
  }
  return plan;
}

async function renderFrame(row, g, width, signal, mode, format = 'jpeg') {
  const step = row.pan?.gains ? 15 : Math.max(isLand(row)?30:10, g.w / width, g.h / 2160),
    w = Math.round(g.w / step),
    h = Math.round(g.h / step);
  const canvas = tileThread ? new OffscreenCanvas(w, h) : document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d"),
    img = ctx.createImageData(w, h),
    out = img.data;
  const classes=mode==='catalog'?null:new Uint8Array(w*h);
  const gains=row.pan?.gains||null;
  let enhanced=0;
  let valid = 0,
    cloud = 0,
    shadow = 0,
    unknown = 0;
  async function readTile(it) {
    signal.throwIfAborted();
    const code = it.properties["proj:epsg"];
    if (!code) throw Error("图幅缺少坐标系");
    const tr =
      code === g.epsg
        ? (p) => p
        : proj4(zoneCRS(g.epsg), zoneCRS(code)).forward;
    const corners = [
      [g.l, g.t],
      [g.l + g.w / 2, g.t],
      [g.l + g.w, g.t],
      [g.l, g.t - g.h / 2],
      [g.l + g.w, g.t - g.h / 2],
      [g.l, g.t - g.h],
      [g.l + g.w / 2, g.t - g.h],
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
    if(it.land)return {...await landPixels(it,bounds,step,signal,mode),code};
    const [rgb, scl] = await Promise.all([
      windowData(it.assets.visual, bounds, step, signal),
      mode !== "catalog" && it.assets.scl
        ? windowData(it.assets.scl, bounds, mode === "fast" ? Math.max(step, 100) : step, signal, sclAsset(it)).catch(e => {
            signal.throwIfAborted();
            return null;
          })
        : null,
    ]);
    return { rgb, scl, code };
  }
  const plan=planTiles(row.tiles,g);
  const start=it=>readTile(it).catch(error=>({error}));
  const scaleX=g.w/w, scaleY=g.h/h;
  let pending=null;
  for(let i=0;i<plan.length && valid<w*h;i++){
    signal.throwIfAborted();
    const task=pending || start(plan[i].it);
    pending=plan[i].parallel && i+1<plan.length ? start(plan[i+1].it) : null;
    const res=await task;
    if(res.error) throw res.error;
    if (!res.rgb) continue;
    const mesh=makeProjector(g,w,h,g.epsg,res.code);
    const isLandTile=!!res.land;
    const r0=isLandTile?res.rawBands[0]:res.rgb.raw;
    const r1=isLandTile?res.rawBands[1]:null;
    const r2=isLandTile?res.rawBands[2]:null;
    const sRaw=isLandTile?res.rawBands[3]:res.scl?.raw||null;
    if(!r0||(isLandTile&&(!r1||!r2))) continue;
    const w0=r0.r-r0.l, invDx0=1/r0.dx, invDy0=1/r0.dy;
    const w1=r1?r1.r-r1.l:0, invDx1=r1?1/r1.dx:0, invDy1=r1?1/r1.dy:0;
    const w2=r2?r2.r-r2.l:0, invDx2=r2?1/r2.dx:0, invDy2=r2?1/r2.dy:0;
    const ws=sRaw?sRaw.r-sRaw.l:0, invDxs=sRaw?1/sRaw.dx:0, invDys=sRaw?1/sRaw.dy:0;
    const d0=r0.data, s0=r0.samples;
    const d1=r1?.data, s1=r1?.samples||0;
    const d2=r2?.data, s2=r2?.samples||0;
    const ds=sRaw?.data, ss=sRaw?.samples||0;
    // Precompute column offsets for same-CRS fast walk.
    let col0,col1,col2,cols;
    if(!mesh){
      col0=new Int32Array(w);
      if(isLandTile){col1=new Int32Array(w);col2=new Int32Array(w);}
      if(sRaw) cols=new Int32Array(w);
      for(let x=0;x<w;x++){
        const px=g.l+(x+0.5)*scaleX;
        const c0=Math.floor((px-r0.x0)*invDx0);
        col0[x]=c0>=r0.l&&c0<r0.r?(c0-r0.l):-1;
        if(isLandTile){
          const c1=Math.floor((px-r1.x0)*invDx1), c2=Math.floor((px-r2.x0)*invDx2);
          col1[x]=c1>=r1.l&&c1<r1.r?(c1-r1.l):-1;
          col2[x]=c2>=r2.l&&c2<r2.r?(c2-r2.l):-1;
        }
        if(sRaw){
          const cs=Math.floor((px-sRaw.x0)*invDxs);
          cols[x]=cs>=sRaw.l&&cs<sRaw.r?(cs-sRaw.l):-1;
        }
      }
    }
    for (let y = 0; y < h; y++) {
      if (!tileThread && (y & 127) === 0) {
        await new Promise((r) => setTimeout(r, 0));
        signal.throwIfAborted();
      }
      const rowBase = y * w;
      if(!mesh){
        const py=g.t-(y+0.5)*scaleY;
        const row0=Math.floor((py-r0.y0)*invDy0);
        if(row0<r0.t||row0>=r0.b) continue;
        const off0=(row0-r0.t)*w0;
        let off1=-1,off2=-1,offs=-1;
        if(isLandTile){
          const row1=Math.floor((py-r1.y0)*invDy1), row2=Math.floor((py-r2.y0)*invDy2);
          if(row1<r1.t||row1>=r1.b||row2<r2.t||row2>=r2.b) continue;
          off1=(row1-r1.t)*w1; off2=(row2-r2.t)*w2;
        }
        if(sRaw){
          const rows=Math.floor((py-sRaw.y0)*invDys);
          if(rows>=sRaw.t&&rows<sRaw.b) offs=(rows-sRaw.t)*ws;
        }
        for (let x = 0; x < w; x++) {
          const idx = rowBase + x, pos = idx * 4;
          if (out[pos + 3]) continue;
          const c0=col0[x];
          if(c0<0) continue;
          let pr,pg,pb;
          if(isLandTile){
            const c1=col1[x], c2=col2[x];
            if(c1<0||c2<0) continue;
            const dn0=d0[(off0+c0)*s0], dn1=d1[(off1+c1)*s1], dn2=d2[(off2+c2)*s2];
            if(!dn0||!dn1||!dn2) continue;
            pr=Math.max(1,(dn0*0.0000275-0.2)*850);
            pg=Math.max(1,(dn1*0.0000275-0.2)*850);
            pb=Math.max(1,(dn2*0.0000275-0.2)*850);
          }else{
            const k=(off0+c0)*s0;
            pr=d0[k]; pg=d0[k+1]; pb=d0[k+2];
            if(!(pr||pg||pb)) continue;
          }
          let c;
          if(sRaw){
            const cs=cols[x];
            if(offs>=0 && cs>=0){
              const rawC=ds[(offs+cs)*ss];
              c=isLandTile?landClass(rawC):rawC;
            }else if(isLandTile) c=0;
          }
          if (c === 0 || c === 1) continue;
          if (c === undefined) unknown++;
          else if(classes) classes[idx]=c;
          if (c >= 8 && c <= 10) cloud++;
          if (c === 3) shadow++;
          valid++;
          const gain=gains?.[idx];
          if(gain){
            const k=gain/128;
            pr*=k; pg*=k; pb*=k;
            enhanced++;
          }
          out[pos]=pr; out[pos+1]=pg; out[pos+2]=pb; out[pos+3]=255;
        }
      }else{
        const gyi=Math.min(mesh.gyN-2,Math.floor(y/mesh.step));
        const ty=(y-gyi*mesh.step)/mesh.step, ity=1-ty;
        const mRow0=gyi*mesh.gxN, mRow1=mRow0+mesh.gxN;
        for (let x = 0; x < w; x++) {
          const idx = rowBase + x, pos = idx * 4;
          if (out[pos + 3]) continue;
          const gxi=Math.min(mesh.gxN-2,Math.floor(x/mesh.step));
          const tx=(x-gxi*mesh.step)/mesh.step, itx=1-tx;
          const m00=mRow0+gxi, m10=m00+1, m01=mRow1+gxi, m11=m01+1;
          const w00=itx*ity, w10=tx*ity, w01=itx*ty, w11=tx*ty;
          const cx=mesh.gx[m00]*w00+mesh.gx[m10]*w10+mesh.gx[m01]*w01+mesh.gx[m11]*w11;
          const cy=mesh.gy[m00]*w00+mesh.gy[m10]*w10+mesh.gy[m01]*w01+mesh.gy[m11]*w11;
          const c0=Math.floor((cx-r0.x0)*invDx0), row0=Math.floor((cy-r0.y0)*invDy0);
          if(c0<r0.l||c0>=r0.r||row0<r0.t||row0>=r0.b) continue;
          let pr,pg,pb;
          if(isLandTile){
            const c1=Math.floor((cx-r1.x0)*invDx1), row1=Math.floor((cy-r1.y0)*invDy1);
            const c2=Math.floor((cx-r2.x0)*invDx2), row2=Math.floor((cy-r2.y0)*invDy2);
            if(c1<r1.l||c1>=r1.r||row1<r1.t||row1>=r1.b||c2<r2.l||c2>=r2.r||row2<r2.t||row2>=r2.b) continue;
            const dn0=d0[((row0-r0.t)*w0+c0-r0.l)*s0];
            const dn1=d1[((row1-r1.t)*w1+c1-r1.l)*s1];
            const dn2=d2[((row2-r2.t)*w2+c2-r2.l)*s2];
            if(!dn0||!dn1||!dn2) continue;
            pr=Math.max(1,(dn0*0.0000275-0.2)*850);
            pg=Math.max(1,(dn1*0.0000275-0.2)*850);
            pb=Math.max(1,(dn2*0.0000275-0.2)*850);
          }else{
            const k=((row0-r0.t)*w0+c0-r0.l)*s0;
            pr=d0[k]; pg=d0[k+1]; pb=d0[k+2];
            if(!(pr||pg||pb)) continue;
          }
          let c;
          if(sRaw){
            const cs=Math.floor((cx-sRaw.x0)*invDxs), rows=Math.floor((cy-sRaw.y0)*invDys);
            if(cs>=sRaw.l&&cs<sRaw.r&&rows>=sRaw.t&&rows<sRaw.b){
              const rawC=ds[((rows-sRaw.t)*ws+cs-sRaw.l)*ss];
              c=isLandTile?landClass(rawC):rawC;
            }else if(isLandTile) c=0;
          }
          if (c === 0 || c === 1) continue;
          if (c === undefined) unknown++;
          else if(classes) classes[idx]=c;
          if (c >= 8 && c <= 10) cloud++;
          if (c === 3) shadow++;
          valid++;
          const gain=gains?.[idx];
          if(gain){
            const k=gain/128;
            pr*=k; pg*=k; pb*=k;
            enhanced++;
          }
          out[pos]=pr; out[pos+1]=pg; out[pos+2]=pb; out[pos+3]=255;
        }
      }
    }
  }
  const coverage = (100 * valid) / (w * h);
  const minimum = row.minCoverage ?? 98;
  if (!valid || coverage < minimum)
    throw Error("有效覆盖 " + (Math.floor(coverage*10)/10).toFixed(1) + "% 低于 "+minimum+"%");
  ctx.putImageData(img, 0, 0);
  const type = format === 'png' ? 'image/png' : 'image/jpeg';
  const blob = tileThread
    ? await canvas.convertToBlob({ type, quality: 0.94 })
    : await new Promise((r) => canvas.toBlob(r, type, 0.94));
  if(!tileThread) canvas.width = 0;
  if (!blob || blob.type !== type) throw Error("浏览器无法生成图像");
  if(classes && !unknown){
    const f={id:row.id,itemIds:plan.map(({it})=>it.id),w,h};
    // Persist aligned mask asynchronously so frame delivery is not stalled by IDB eviction.
    saveFrameMask(f,g,classes,false,new AbortController().signal).catch(()=>{});
  }
  return {
    id: row.id,
    itemIds: plan.map(({it}) => it.id),
    date: row.date,
    tiles: row.tiles
      .map(sceneName)
      .join(" + "),
    coverage,
    ...(row.pan?{panPixels:enhanced,panNote:enhanced?'':row.pan.reason||'B8 未覆盖有效彩色像素'}:{}),
    cloudMode: mode,
    catalogCloud: row.tiles.every(it => Number.isFinite(it.properties["eo:cloud_cover"]))
      ? row.cloud : null,
    cloud: unknown ? null : (cloud * 100) / valid,
    shadow: unknown ? null : (shadow * 100) / valid,
    w,
    h,
    blob,
  };
}

// Exact frame geometry and ordered source IDs; no signed URLs or imported endpoints.
function frameMaskKey(f,g,precise){
  return JSON.stringify(['aligned-v1',precise,f.id,f.itemIds,g.epsg,g.l,g.t,g.w,g.h,f.w,f.h]);
}
async function saveFrameMask(f,g,data,precise,signal){
  if(f.itemIds?.length && data.length===f.w*f.h)
    await storeScl(frameMaskKey(f,g,precise),[0,0,1,1],0,2,{data},signal).catch(()=>{});
}
async function localFrameMask(f,g,precise){
  if(!f.itemIds?.length)return null;
  const mask=await cachedScl(frameMaskKey(f,g,precise),[0,0,1,1],1).catch(()=>null);
  return mask?.data?.length===f.w*f.h?mask.data:null;
}
async function localFrameMaskMetaMany(entries){
  if(!entries.length) return [];
  const db=await openSclDatabase().catch(()=>null);
  if(!db) return entries.map(()=>0);
  const nowTs=Date.now();
  return new Promise(resolve=>{
    const out=new Array(entries.length).fill(0);
    const tx=db.transaction('meta','readonly');
    const idx=tx.objectStore('meta').index('asset');
    for(let i=0;i<entries.length;i++){
      const {f,g,precise}=entries[i];
      if(!f.itemIds?.length) continue;
      const expected=f.w*f.h;
      const asset=frameMaskKey(f,g,precise);
      const slot=i;
      idx.getAll(asset).onsuccess=e=>{
        const match=e.target.result.find(m=>nowTs-m.time<sclLifetime &&
          m.min<=1.02 && 1.02<m.max && m.bytes===expected);
        if(match) out[slot]=match.bytes;
      };
    }
    tx.oncomplete=()=>resolve(out);
    tx.onabort=()=>resolve(out);
    tx.onerror=()=>resolve(out);
  });
}
