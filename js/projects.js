const sample = frames.slice(),
  scope = "s2:" + location.pathname.replace(/index.html$/, "");
let pid = "samples",
  ready = false,
  saveTimer;
const openDB = new Promise((ok, no) => {
  const req = indexedDB.open(scope, 1);
  req.onupgradeneeded = () =>
    ["cache", "projects"].forEach((s) => req.result.createObjectStore(s));
  req.onsuccess = () => ok(req.result);
  req.onerror = () => no(req.error);
});
async function db(table, key, value) {
  const d = await openDB;
  return new Promise((ok, no) => {
    const tx = d.transaction(
        table,
        value === undefined ? "readonly" : "readwrite",
      ),
      s = tx.objectStore(table);
    const r =
      value === undefined
        ? key === null
          ? s.getAll()
          : s.get(key)
        : s.put(value, key);
    tx.oncomplete = () => ok(r.result);
    tx.onabort = () => no(tx.error);
  });
}
async function cacheFrame(f) {
  try {
    const {temporary,...record}=f;
    await db("cache", f.key, record);
    delete f.temporary;
    return true;
  } catch {
    f.temporary=true;
    return false;
  }
}
async function restoreFrame(k) {
  return db("cache", k).catch(() => null);
}
function snapshot() {
  const config = current || { title: "太原城区 · 春季观察", city: 0 };
  return {
    schemaVersion: 1,
    balance:balanceSnapshot(frames),
    design,
    title: document.querySelector("h1").textContent,
    config,
    mode,
    now,
    delay,
    cut,
    safe: $("guides").checked,
    frames: frames.map(({ blob, ...f }, i) => ({
      ...f,
      off: off.has(i),
      star: fav.has(i),
    })),
  };
}
let saveRevision=0;
function saveState(message,warning=false){
  const state=$("saveState");
  if(state.textContent!==message) state.textContent=message;
  state.classList.toggle("attention",warning);
}
async function persist() {
  if(!ready) return;
  const rev=++saveRevision,key=pid;
  if(frames.some(f=>f.temporary)){
    saveState("含临时影像，未完整保存，请导出项目",true);
    return false;
  }
  saveState("正在保存项目…");
  try{
    await db("projects",key,{...snapshot(),pid:key,time:Date.now()});
    if(key===pid && rev===saveRevision) saveState("项目已保存至本机");
    return true;
  }catch{
    if(key===pid && rev===saveRevision) saveState("项目保存失败，请导出备份",true);
    return false;
  }
}
function scheduleSave() {
  if (!ready) return;
  clearTimeout(saveTimer);
  saveRevision++;
  if(!$("saveState").classList.contains("attention")) saveState("项目待保存");
  saveTimer = setTimeout(persist, 200);
}
window.addEventListener("pagehide", persist);
function useProject(key) {
  pid = key;
  try {
    localStorage.setItem(scope, pid);
  } catch {}
}
async function protectProject(){
  if(!ready) return;
  clearTimeout(saveTimer);
  do {
    for(const frame of frames.filter(f=>f.temporary)) await cacheFrame(frame);
    if(await persist()) return;
    if(confirm("当前项目未完整保存。确定重试保存，取消查看备份选项。")) continue;
    if(confirm("是否先导出项目包？取消后可选择保留或放弃修改。")){
      await exportPack(()=>true);
      throw Error("已请求下载备份，请核对文件后再切换");
    }
    if(confirm("确定放弃未保存的修改并切换？取消将保留当前项目。")) return;
    throw Error("已保留当前项目，请先备份");
  } while(true);
}
async function switchProject(p) {
  const list = [];
  for (const f of p.frames) {
    if (f.url && sample.some((x) => x.url === f.url)) list.push(f);
    else {
      const hit = await restoreFrame(f.key);
      if (!hit) throw Error("项目缺少缓存，请重新导入完整包");
      list.push({ ...hit, ...f });
    }
  }
  await protectProject();
  activateProject(p,list);
}
function activateProject(p,list){
  useProject(p.pid);
  design = p.design || {};
  const order=list.slice();
  showFrames(list, p.config);
  restoreBalances(p.balance,order);
  now = p.now || 0;
  mode = p.mode || 0;
  delay = p.delay || 900;
  cut = p.cut ?? 50;
  $("guides").checked = !!p.safe;
  if (current.grid) draft = { ...current };
  draw();
}
function sameProjectGrid(grid) {
  return !!current?.grid && JSON.stringify(current.grid) === JSON.stringify(grid);
}
function canAppendDownloads(config, base=current) {
  return (
    !!base?.grid && JSON.stringify(base.grid)===JSON.stringify(config.grid) &&
    (base.cloudMode || 'full') === (config.cloudMode || 'full') &&
    (base.frameFormat || "jpeg") === (config.frameFormat || "jpeg") &&
    base.width === config.width
  );
}
async function openDownloads(list, config, append) {
  await protectProject();
  let prior;
  if (append && !canAppendDownloads(config)) throw Error("项目已变化，请重新选择载入方式");
  if (append) {
    const combined = new Map(
      frames.map((f, i) => [f.id, { ...f, off: off.has(i), star: fav.has(i) }]),
    );
    for (const f of list) if (!combined.has(f.id)) combined.set(f.id, f);
    list = [...combined.values()];
    config.title = current.title;
    prior = frames;
  } else useProject(crypto.randomUUID());
  if (!prior) design = {};
  else {
    list.sort((a, b) => a.date.localeCompare(b.date));
    for (const k of ["left", "right", ...seasons])
      if (prior[design[k]])
        design[k] = list.findIndex((x) => x.id === prior[design[k]].id);
  }
  showFrames(list, config);
  return persist();
}
function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return name+" · "+(blob.size/1048576).toFixed(2)+" MiB · 已请求浏览器下载";
}
async function hash(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
function frameExtension(bytes) {
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpg";
  if ([137,80,78,71,13,10,26,10].every((v,i) => bytes[i] === v)) return "png";
  throw Error("项目图片格式不支持，请使用 JPEG 或 PNG");
}
const archiveURL=new URL("archive-worker.js",document.currentScript.src);
function zipArchive(entries){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(archiveURL), dlg=$("dlg");
    function finish(error,bytes){
      dlg.removeEventListener("close",cancel);
      worker.terminate();
      if(error) reject(error); else resolve(bytes);
    }
    const cancel=()=>finish(new Error("打包已停止"));
    dlg.addEventListener("close",cancel,{once:true});
    worker.onmessage=({data})=>finish(data.error?Error(data.error):null,data.bytes);
    worker.onerror=()=>finish(Error("打包线程异常，请重试"));
    try{worker.postMessage(entries,Object.values(entries).map(v=>v.buffer));}
    catch(error){finish(error);}
  });
}
async function exportPack(active) {
  const note=$("packNote");
  const counts = new Map();
  const s = snapshot(),
    entries = {},
    sources = frames.slice();
  let size = 0;
  for (const [i, f] of s.frames.entries()) {
    if(!active()) return;
    if(note) note.textContent="读取并校验 "+(i+1)+" / "+sources.length;
    const blob =
      sources[i].blob || (await (await fetch(sources[i].url)).blob());
    size += blob.size;
    if (size > 256 * 1024 ** 2)
      throw Error("本版单包上限 256 MiB，请分项目保存");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const day = f.date.replaceAll("-", "");
    if (!/^\d{8}$/.test(day)) throw Error("影像日期无效");
    const n = (counts.get(day) || 0) + 1;
    counts.set(day, n);
    f.file = "frames/" + day + (n > 1 ? "_" + n : "") + "." + frameExtension(bytes);
    f.sha256 = await hash(bytes);
    delete f.url;
    delete f.key;
    entries[f.file] = bytes;
  }
  delete s.balance;
  s.schemaVersion = 2;
  entries["project.json"] = fflate.strToU8(JSON.stringify(s));
  if(!active()) return;
  if(note) note.textContent="正在生成 ZIP…";
  const archive=await zipArchive(entries);
  if(!active()) return;
  return s.frames.length+" 张影像 · "+download(
    new Blob([archive], {
      type: "application/zip",
    }),
    (s.frames.every(isLand)?"Landsat-":s.frames.some(isLand)?"MultiSensor-":"Sentinel-") + s.frames[0].date + ".s2proj.zip",
  );
}
function unpack(bytes) {
  // Our archive uses STORE for precompressed imagery. Reject untrusted compressed entries before allocating.
  let total = 0;
  const seen = new Set();
  const files = fflate.unzipSync(bytes, {
    filter(f) {
      if (
        f.compression !== 0 ||
        !/^(project\.json|frames\/(?:\d+\.img|\d{8}(?:_\d+)?\.(?:jpg|png)))$/.test(f.name) ||
        seen.has(f.name) ||
        f.originalSize !== f.size ||
        seen.size > 2000
      )
        throw Error("文件结构不支持");
      seen.add(f.name);
      total += f.size;
      if (total > 270 * 1024 ** 2) throw Error("展开体积过大");
      return true;
    },
  });
  const p = JSON.parse(fflate.strFromU8(files["project.json"]));
  if (![1, 2].includes(p.schemaVersion) || !Array.isArray(p.frames) || !p.frames.length)
    throw Error("项目版本无效");
  const path = p.schemaVersion === 1 ? /^frames\/\d+\.img$/ : /^frames\/\d{8}(?:_\d+)?\.(jpg|png)$/;
  for (const f of p.frames) {
    if (typeof f?.file !== "string" || !path.test(f.file) || !seen.delete(f.file))
      throw Error("项目图片路径无效或重复");
    if (p.schemaVersion === 2 && !f.file.endsWith("." + frameExtension(files[f.file])))
      throw Error("图片格式与扩展名不符");
  }
  return { files, p };
}
async function localFrame(blob, f) {
  const b = await createImageBitmap(blob);
  let w = b.width,
    h = b.height;
  b.close();
  if (!w || !h || w * h > 50e6) throw Error("单幅影像过大");
  if (!/^\d{4}-\d\d-\d\d$/.test(f.date) || !Number.isFinite(Date.parse(f.date)))
    throw Error("日期无效");
  const frame = {
    id: String(f.id)
      .replace(/[^A-Za-z0-9_]/g, "")
      .slice(0, 120),
    tiles:
      String(f.tiles || "本地")
        .replace(/[^A-Za-z0-9 +_]/g, "")
        .slice(0, 80) || "本地",
    date: f.date,
    w,
    h,
    blob,
    off: !!f.off,
    trash: !!f.trash,
    locked: !!f.locked,
    star: !!f.star,
    key: crypto.randomUUID(),
  };
  if(Number.isSafeInteger(f.panPixels) && f.panPixels>=0 && f.panPixels<=w*h) frame.panPixels=f.panPixels;
  if(f.itemIds!==undefined){
    const a=f.itemIds;
    if(!Array.isArray(a)||!a.length||a.length>1024||new Set(a).size!==a.length||
      a.some(id=>typeof id!=="string"||!/^[A-Za-z0-9_.:-]{1,256}$/.test(id)))
      throw Error("原始图幅标识无效，请检查项目包");
    frame.itemIds=a.slice();
    if(isLand(frame))frame.tiles=a.join(" + ");
  }
  if (["catalog", "fast", "full"].includes(f.cloudMode)) frame.cloudMode = f.cloudMode;
  for (let k of ["cloud", "shadow", "coverage", "catalogCloud"])
    if (Number.isFinite(f[k])) frame[k] = f[k];
  return frame;
}
async function readPack(file,merging=false) {
  if(file.size>270*1024**2) throw Error("单个项目包导入上限 270 MiB");
  const list=[];
  let config={city:0};
  const { files, p } = unpack(new Uint8Array(await file.arrayBuffer()));
  if(merging && p.frames.some(f=>typeof f.id!=="string" || !/^[A-Za-z0-9_]{1,120}$/.test(f.id)))
    throw Error("项目缺少可靠的过境 ID，无法合并");
  for (const f of p.frames) {
    const bytes = files[f.file];
    if (!bytes || (await hash(bytes)) !== f.sha256)
      throw Error("校验失败，原项目已保留");
    list.push(
      await localFrame(
        new Blob([bytes], {
          type: bytes[0] === 137 ? "image/png" : "image/jpeg",
        }),
        f,
      ),
    );
  }
  config.title = String(p.title).slice(0, 64);
  const c = p.config;
  if (
    c?.grid &&
    Number.isInteger(c.city) &&
    (c.city === CUSTOM_AREA || places[c.city] || (c.city >= 1 && c.city <= 5)) &&
    [0, 1, 2].includes(c.method) &&
    Array.isArray(c.values) &&
    c.values.length === 4 &&
    c.values.every(Number.isFinite) &&
    [c.from, c.to].every((d) => /^\d{4}-\d\d-\d\d$/.test(d)) &&
    Number.isFinite(c.cloud) &&
    [720, 1080, 1440].includes(c.width)
  ) {
    const grid = gridFor(c.method, c.values);
    if (JSON.stringify(grid) === JSON.stringify(c.grid))
      config = { ...c, city: places[c.city] ? c.city : CUSTOM_AREA, grid, title: config.title };
  }
  return {list,config,state:p};
}

// Commit the new cache entries and project record together, before changing views.
async function storeMergedProject(record,added) {
  const database=await openDB;
  await new Promise((resolve,reject)=>{
    const tx=database.transaction(["cache","projects"],"readwrite");
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(tx.error || Error("合并写入已回滚"));
    try {
      const cache=tx.objectStore("cache");
      for(const f of added) cache.add(f,f.key);
      tx.objectStore("projects").put(record,record.pid);
    } catch(error) {
      tx.abort();
      reject(error);
    }
  });
}
async function mergePacks(files) {
  if(files.length<1 || files.length>2 || files.some(f=>!/[.]zip$/i.test(f.name)))
    throw Error("选择一个 ZIP 追加到当前项目，或两个 ZIP 另建项目");
  const pair=files.length===2;
  if(!pair && !current?.grid) throw Error("请先打开有取景网格的项目，或同时选择两个项目包");
  $("packNote").textContent="正在校验项目包、日期和影像…";
  const first=pair ? await readPack(files[0],true) : null;
  const incoming=await readPack(files.at(-1),true);
  const base=first?.config || current;
  if(!base.grid || !incoming.config.grid) throw Error("缺少可验证的取景网格，请使用原始遥感项目包");
  if(!canAppendDownloads(incoming.config,base))
    throw Error("无法合并，请核对两个项目的取景网格、下载宽度、云量统计和存储格式。无网格的本地素材不支持合并。");
  const state=first?.state || snapshot();
  const prior=first?.list || frames.map((f,i)=>({...f,off:off.has(i),star:fav.has(i)}));
  const priorIds=new Set(prior.map(f=>f.id));
  const combined=new Map();
  const added=[];
  for(const f of [...prior,...incoming.list]){
    if(!f.id || !f.blob) throw Error("影像缺少标识或原片，无法合并");
    const seen=combined.get(f.id);
    if(seen && seen.date!==f.date) throw Error("同一过境 ID 对应不同日期，已停止合并");
    if(!seen){
      combined.set(f.id,f);
      if(pair || !priorIds.has(f.id)) added.push(f);
    }
  }
  const list=[...combined.values()].sort((a,b)=>a.date.localeCompare(b.date));
  const count=list.length, fresh=count-priorIds.size;
  const summary="新增 "+fresh+" 张 · 跳过重复 "+(prior.length+incoming.list.length-count)+" 张 · 共 "+count+" 张";
  const title=pair ? (base.title.slice(0,56)+" · 合并") : state.title;
  if(!pair && !fresh) return {title,count,summary,saved:!frames.some(f=>f.temporary)};
  const limit=list.reduce((n,f)=>n+f.blob.size,0)>256*1024**2 || count>2000;
  const target=pair ? "另建项目，以 "+files[0].name+" 为准" : "追加到「"+title+"」";
  if(!confirm(target+"，重复影像保留原图和标记。\n"+summary+
    (limit?"\n合并后超出单包导出或重新导入限制，请保留原包。":"")+"\n确认合并？")) return null;
  await protectProject();
  if(!pair && frames.some(f=>f.temporary)) throw Error("当前项目仍有临时影像，请保存后再合并");
  if(!pair) for(const f of list) delete f.temporary;
  const remap=i=>Number.isInteger(i) && prior[i] ? list.indexOf(combined.get(prior[i].id)) : -1;
  const layout={...state.design};
  for(const key of ["left","right",...seasons]){
    const index=remap(layout[key]);
    if(index>=0) layout[key]=index;
  }
  const record={schemaVersion:1,pid:pair?crypto.randomUUID():pid,time:Date.now(),
    config:{...base,title},title,design:layout,now:Math.max(0,remap(state.now)),
    mode:[0,1,2,3].includes(state.mode)?state.mode:0,safe:!!state.safe,
    delay:[250,500,900,1500].includes(state.delay)?state.delay:900,
    cut:Number.isFinite(state.cut)?Math.max(0,Math.min(100,state.cut)):50,
    frames:list.map(({blob,...meta})=>meta)};
  await storeMergedProject(record,added);
  activateProject(record,list);
  saveState("项目已保存至本机");
  return {title,count,summary,saved:true};
}
async function importFiles(input) {
  const chosen = [...input.files];
  if (!chosen.length) return;
  if (chosen.reduce((n, f) => n + f.size, 0) > 270 * 1024 ** 2)
    throw Error("导入上限 270 MiB");
  let list = [],
    s = {},
    config = { title: "本地影像", city: 0 };
  const archives=chosen.filter(f=>/\.zip$/i.test(f.name));
  if(archives.length && chosen.length!==1) throw Error("请单独导入一个项目包，不能混选图片或多个 ZIP");
  if(!archives.length && chosen.some(f=>! /\.(jpe?g|png|tiff?)$/i.test(f.name))) throw Error("仅支持 JPG、PNG、RGB TIFF 或单个项目 ZIP");
  if (archives.length) {
    ({list,config,state:s}=await readPack(chosen[0]));
  } else {
    for (const f of chosen) {
      const m = f.name.match(/(20\d\d)[_-]?(\d\d)[_-]?(\d\d)/);
      if (!m) throw Error("文件名需要包含 YYYYMMDD 或 YYYY-MM-DD 日期");
      const d = m.slice(1).join("-");
      let blob = f;
      if (/\.tiff?$/i.test(f.name)) {
        const tif = await GeoTIFF.fromBlob(f),
          im = await tif.getImage();
        if (im.getSamplesPerPixel() < 3) throw Error("仅支持 RGB 真彩色 TIFF");
        const canvas = document.createElement("canvas"),
          w = (canvas.width = Math.min(1440, im.getWidth())),
          h = (canvas.height = Math.round(
            (w * im.getHeight()) / im.getWidth(),
          ));
        if (h > 4096) throw Error("请先裁剪 TIFF");
        const data = await im.readRGB({ width: w, height: h }),
          ctx = canvas.getContext("2d"),
          img = ctx.createImageData(w, h);
        for (let i = 0; i < w * h; i++) {
          img.data.set(data.subarray(i * 3, i * 3 + 3), i * 4);
          img.data[i * 4 + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
        blob = await new Promise((ok) => canvas.toBlob(ok, "image/jpeg", 0.95));
      }
      list.push(
        await localFrame(blob, { date: d, id: "LOC_" + crypto.randomUUID() }),
      );
    }
  }
  for (const f of list) await db("cache", f.key, f);
  await protectProject();
  useProject(crypto.randomUUID());
  design = {};
  showFrames(list, config);
  if (s.design && typeof s.design === "object") design = s.design;
  now = Number.isInteger(s.now) && ids.includes(s.now) ? s.now : 0;
  mode = [0, 1, 2, 3].includes(s.mode) ? s.mode : 0;
  if ([250, 500, 900, 1500].includes(s.delay)) delay = s.delay;
  cut = Number.isFinite(s.cut) ? Math.max(0, Math.min(100, s.cut)) : 50;
  $("guides").checked = !!s.safe;
  if (config.grid) draft = config;
  draw();
  return {title:config.title,count:list.length,saved:await persist(),legacy:config.grid && list.some(f=>!f.itemIds)};
}
async function project() {
  modal(
    "项目与归档",
    '<p>本浏览器自动保存。项目包包含原片，不含 AI 版本。清理网站数据前请另存增强 PNG。</p><label>最近项目<select id="recent"></select></label><small role="status" id="listState">正在读取项目…</small><button hidden id="retryList">重新读取</button><button id="reopen">打开选中项目</button><div class="rule"></div><label>合并项目包<input type="file" id="mergePacksInput" multiple accept=".zip"></label><small>选一个包追加到当前项目，选两个包另建项目。重复影像保留当前项目或首包版本。仅支持相同网格与取图设置。</small><div class="rule"></div><label>导入工程包或带日期的 JPG、PNG、RGB TIFF<input type="file" id="files" multiple accept=".zip,.jpg,.jpeg,.png,.tif,.tiff"></label><p>本地图片需取景一致，文件名含 YYYYMMDD。仅载入展示画面。</p><div class="note" id="packNote">完整包包括当前素材与收藏、排除和播放设置。</div>',
    "导出完整包",
    () => run(exportPack),
  );
  const msg = $("packNote");
  const files=$("files"), reopen=$("reopen"), recent=$("recent");
  reopen.disabled=true;
  async function run(fn,verb) {
    if($("ok").disabled) return;
    const task=dialogTask({locked:!!verb,freeze:true});
    msg.textContent="处理中…";
    try {
      const result=await fn(task.active);
      if(!task.active()) return;
      if(verb && result===null){
        task.finish("已取消合并，原项目未更改");
        msg.textContent="可重新选择项目包";
        return;
      }
      if(verb){
        task.finish("");
        closeDlg();
        say(verb+"「"+result.title+"」 · "+(result.summary || result.count+" 张影像")+
          (result.legacy?" · 旧包缺少图幅 ID，补取需重新匹配":"")+
          (result.saved===false?" · 自动保存失败，请导出项目":""));
      } else {
        msg.textContent="项目打包完成";
        task.finish(result,"再次导出");
      }
    } catch(error) {
      msg.textContent=error.message;
      if(verb){
        task.finish("操作失败，请重新选择文件或项目",null,true);
        $("ok").textContent="导出完整包";
        files.value="";
      } else task.fail(error);
    } finally {
      if(task.active()) reopen.disabled=!recent.options.length;
    }
  }
  const picker=$("mergePacksInput");
  picker.onchange=()=>{
    const chosen=[...picker.files];
    picker.value="";
    if(chosen.length) run(()=>mergePacks(chosen),"已合并");
  };
  files.onchange=()=>{ if(files.files.length) run(()=>importFiles(files),"已导入"); };
  const state=$("listState"), retry=$("retryList");
  retry.onclick=readList;
  await persist();
  await readList();
  async function readList(){
    state.textContent="正在读取项目…";
    retry.hidden=true;
    let rows;
    try { rows=await db("projects",null); }
    catch(error){
      state.textContent="项目列表读取失败，请检查浏览器存储权限。"+error.message;
      retry.hidden=false;
      return;
    }
    if(!msg.isConnected || !$("dlg").open) return;
    state.textContent=rows.length?"共 "+rows.length+" 个项目":"尚无本机项目";
    recent.replaceChildren();
  rows
    .sort((a, b) => b.time - a.time)
    .forEach((p, i) =>
      $("recent").add(new Option(p.title + " · " + p.frames.length + " 张", i)),
    );
  reopen.disabled=!rows.length || $("ok").disabled;
  reopen.onclick=()=>run(async()=>{
    const p=rows[+recent.value];
    await switchProject(p);
    return {title:p.title,count:p.frames.length};
  },"已打开");
  }
}
async function boot() {
  try {
    const key = localStorage.getItem(scope) || "samples";
    const s = await db("projects", key);
    if (s) await switchProject(s);
  } catch (e) {
    say("未恢复项目：" + e.message);
  }
  ready = true;
  draw();
}
boot();
