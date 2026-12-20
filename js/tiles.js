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

// Transfer buffers without copying. A failed worker startup falls back locally.
function runTileWorker(row, g, width, signal, mode, format = 'jpeg') {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(workerURL);
    } catch {
      resolve(null);
      return;
    }
    let done = false;
    function finish(result, error) {
      if (done) return;
      done = true;
      worker.terminate();
      signal.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve(result);
    }
    const cancel = () => finish(null, signal.reason);
    signal.addEventListener("abort", cancel);
    worker.onerror = () => finish(null);
    worker.onmessageerror = () => finish(null);
    worker.onmessage = async ({ data }) => {
      if (done) return;
      if (data.id === undefined) {
        finish(data.frame, data.error && Error(data.error));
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
    try {
      worker.postMessage({ row, g, width, mode, format });
    } catch {
      finish(null);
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
function rasterReader({x0,y0,dx,dy,l,r,t,b,samples,data}){
  return (x,y)=>{
    const col=Math.floor((x-x0)/dx),row=Math.floor((y-y0)/dy);
    if(col<l||col>=r||row<t||row>=b) return null;
    const i=((row-t)*(r-l)+col-l)*samples;
    return data.subarray(i,i+samples);
  };
}

// Limit Range concurrency per COG, synthesize only the hidden range metadata from STAC file:size.
// A frame owns its cache. GeoTIFF callers may transfer their buffers.
function hdRangeReader(limit){
  const entries=new Map();
  let bytes=0;
  return async (url,range,signal)=>{
    signal?.throwIfAborted();
    const key=url.href+' '+range;
    let rec=entries.get(key);
    if(!rec){
      const ctrl=new AbortController();
      rec={ctrl,waiters:0,size:0,done:false,promise:null};
      rec.promise=fetchBlock(url,range,ctrl.signal).then(block=>{
        rec.done=true;
        rec.size=block.buf.byteLength;
        bytes+=rec.size;
        for(const [k,v] of entries){
          if(bytes<=limit)break;
          if(v.size && k!==key){bytes-=v.size;entries.delete(k);}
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
  async function request({ headers }) {
    const range = headers.Range;
    try {
      const { buf, contentRange, contentType } = await readRange(url, range, signal);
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
      signal.throwIfAborted();
      requestError ??= Error("分段读取 " + range + " · " + error.message);
      throw error;
    }
  }
  try {
    // BlockedSource.groupBlocks coalesces contiguous 256 KiB blocks per read.
    const tif = await GeoTIFF.fromCustomClient(
      { request },
      { blockSize: 262144, cacheSize: 32 },
      signal,
    );
    const base = await tif.getImage(),
      [x0, , , y0] = base.getBoundingBox();
    let im = base, min=0, max=Infinity;
    for (let i = 1, n = await tif.getImageCount(); i < n; i++) {
      const next = await tif.getImage(i);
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
    img = ctx.createImageData(w, h);
  const classes=mode==='catalog'?null:new Uint8Array(w*h);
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
    if(it.land)return {...await landPixels(it,bounds,step,signal,mode),tr};
    const [rgb, scl] = await Promise.all([
      windowData(it.assets.visual, bounds, step, signal),
      mode !== "catalog" && it.assets.scl
        ? windowData(it.assets.scl, bounds, mode === "fast" ? Math.max(step, 100) : step, signal, sclAsset(it)).catch(e => {
            signal.throwIfAborted();
            return null;
          })
        : null,
    ]);
    return { rgb, scl, tr };
  }
  const plan=planTiles(row.tiles,g);
  const start=it=>readTile(it).catch(error=>({error}));
  let pending=null;
  for(let i=0;i<plan.length && valid<w*h;i++){
    signal.throwIfAborted();
    const task=pending || start(plan[i].it);
    pending=plan[i].parallel && i+1<plan.length ? start(plan[i+1].it) : null;
    const {rgb,scl,tr,error}=await task;
    if(error) throw error;
    if (!rgb) continue;
    for (let y = 0; y < h; y++) {
      if (!tileThread && y % 128 === 0) {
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
        else if(classes) classes[y*w+x]=c;
        if ([8, 9, 10].includes(c)) cloud++;
        if (c === 3) shadow++;
        valid++;
        const gain=row.pan?.gains?.[y*w+x];
        if(gain){
          for(let c=0;c<3;c++)pixel[c]=pixel[c]*gain/128;
          enhanced++;
        }
        img.data.set(pixel.subarray(0, 3), pos);
        img.data[pos + 3] = 255;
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
  if (!blob || blob.type !== type) throw Error("浏览器无法生成图像");
  if(classes && !unknown){
    const f={id:row.id,itemIds:plan.map(({it})=>it.id),w,h};
    await saveFrameMask(f,g,classes,false,signal);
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
