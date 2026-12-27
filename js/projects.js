const sample = frames.slice(),
  scope = "s2:" + location.pathname.replace(/index.html$/, "");
let pid = "samples",
  ready = false,
  saveTimer;
let dbPromise;
function getDB() {
  if (!dbPromise) {
    dbPromise = new Promise((ok, no) => {
      const req = indexedDB.open(scope, 1);
      req.onupgradeneeded = () =>
        ["cache", "projects"].forEach((s) => req.result.createObjectStore(s));
      req.onsuccess = () => {
        const d = req.result;
        d.onversionchange = () => { d.close(); dbPromise = null; };
        ok(d);
      };
      req.onblocked = () => { dbPromise = null; no(Error("项目存储被其他标签页占用")); };
      req.onerror = () => { dbPromise = null; no(req.error); };
    });
  }
  return dbPromise;
}
async function db(table, key, value) {
  const d = await getDB();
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
    tx.onabort = () => no(tx.error || r.error);
    tx.onerror = () => no(tx.error || r.error);
  });
}
async function dbGetMany(table, keys) {
  if (!keys.length) return [];
  const d = await getDB();
  return new Promise((ok, no) => {
    const tx = d.transaction(table, "readonly"),
      s = tx.objectStore(table);
    const out = new Array(keys.length);
    for (let i = 0; i < keys.length; i++) {
      const idx = i;
      s.get(keys[idx]).onsuccess = (e) => { out[idx] = e.target.result; };
    }
    tx.oncomplete = () => ok(out);
    tx.onabort = () => no(tx.error);
    tx.onerror = () => no(tx.error);
  });
}
async function dbPutMany(table, entries, deleteKeys = []) {
  if (!entries.length && !deleteKeys.length) return;
  const d = await getDB();
  return new Promise((ok, no) => {
    const tx = d.transaction(table, "readwrite"),
      s = tx.objectStore(table);
    for (const [k, v] of entries) s.put(v, k);
    for (const k of deleteKeys) s.delete(k);
    tx.oncomplete = () => ok();
    tx.onabort = () => no(tx.error);
    tx.onerror = () => no(tx.error);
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
    frames: frames.map(({ blob, nir, ...f }, i) => ({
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
    const temps = frames.filter(f => f.temporary);
    if (temps.length) {
      try {
        await dbPutMany("cache", temps.map(({ temporary, ...record }) => [record.key, record]));
        for (const f of temps) delete f.temporary;
      } catch {
        for (const frame of temps) await cacheFrame(frame);
      }
    }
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
  const sampleUrls = new Set(sample.map((x) => x.url));
  const missingIdx = [], keys = [];
  const list = new Array(p.frames.length);
  for (let i = 0; i < p.frames.length; i++) {
    const f = p.frames[i];
    if (f.url && sampleUrls.has(f.url)) list[i] = f;
    else {
      missingIdx.push(i);
      keys.push(f.key);
    }
  }
  if (keys.length) {
    const hits = await dbGetMany("cache", keys).catch(() => null);
    if (!hits) throw Error("项目缓存读取失败，请重试或重新导入完整包");
    for (let j = 0; j < missingIdx.length; j++) {
      const hit = hits[j];
      if (!hit) throw Error("项目缺少缓存，请重新导入完整包");
      const idx = missingIdx[j];
      list[idx] = { ...hit, ...p.frames[idx] };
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
  now = Number.isInteger(p.now) && p.now >= 0 && p.now < list.length ? p.now : 0;
  mode = Number.isInteger(p.mode) && p.mode >= 0 && p.mode < modes.length ? p.mode : 0;
  delay = [1500, 900, 500, 250].includes(p.delay) ? p.delay : 900;
  cut = Number.isFinite(p.cut) ? Math.max(0, Math.min(100, p.cut)) : 50;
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
    config.title = config.title || current.title;
    prior = frames;
  } else useProject(crypto.randomUUID());
  if (!prior) design = {};
  else {
    list.sort((a, b) => a.date.localeCompare(b.date));
    for (const k of ["left", "right", ...seasons])
      if (prior[design[k]])
        design[k] = list.findIndex((x) => x.id === prior[design[k]].id);
  }
  const balances=prior?remapBalances(balanceSnapshot(prior),prior,list):[];
  showFrames(list, config);
  restoreBalances(balances,list);
  draw();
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
function parseImageDimensions(bytes) {
  if (!bytes || bytes.byteLength < 24) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // PNG IHDR
  if (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71 &&
      bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10 &&
      bytes[12] === 73 && bytes[13] === 72 && bytes[14] === 68 && bytes[15] === 82) {
    const w = view.getUint32(16), h = view.getUint32(20);
    return w > 0 && h > 0 ? [w, h] : null;
  }
  // JPEG SOF0..SOF15 (excluding DHT/DAC/JPG)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2;
    const len = bytes.byteLength;
    while (pos + 3 < len) {
      if (bytes[pos] !== 0xff) return null;
      while (pos < len && bytes[pos] === 0xff) pos++;
      if (pos >= len) return null;
      const marker = bytes[pos++];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (marker === 0xd9 || marker === 0xda) return null;
      if (pos + 2 > len) return null;
      const segLen = view.getUint16(pos);
      if (segLen < 2 || pos + segLen > len) return null;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        if (segLen < 7) return null;
        const h = view.getUint16(pos + 3), w = view.getUint16(pos + 5);
        return w > 0 && h > 0 ? [w, h] : null;
      }
      pos += segLen;
    }
  }
  return null;
}
function renameCurrentArea(title) {
  current.title=title || "自定义区域";
  if(draft.grid && JSON.stringify(draft.grid)===JSON.stringify(current.grid) &&
     areaPreset(draft)===CUSTOM_AREA) draft.title=current.title;
  document.querySelector("h1").textContent=current.title;
  scheduleSave();
  draw();
}
$("renameArea").onclick=()=>{
  modal("重命名兴趣区域",'<label>区域名称<input id="newAreaTitle" maxlength="64" placeholder="留空显示自定义区域"></label>',"应用",()=>{
    renameCurrentArea($("newAreaTitle").value.trim());
    closeDlg();
    say("区域名称已更新");
  });
  const field=$("newAreaTitle");
  field.value=areaTitle(current);
  field.select();
  field.onkeydown=e=>{
    if(e.key==="Enter" && !e.isComposing){e.preventDefault();$("ok").click();}
  };
};
function defaultPackStem() {
  let region="自定义区域";
  if(current?.grid && areaPreset(current)===CUSTOM_AREA) {
    region=areaTitle(current).replace(/[<>:"/\\|?*\x00-\x1f]/g,"_") || region;
  } else if (current?.grid) {
    try {
      const city=Object.keys(places).map(Number).find(id=>
        areaPreset({city:id,grid:current.grid})===id);
      if (city!==undefined) region=places[city][0]+"市";
    } catch { /* A legacy grid may lack a usable projection. */ }
  }
  return region+"-"+frames[0].date.replaceAll("-","");
}
function packFilename(value) {
  const stem=value.trim().replace(/(\.zip\s*)+$/i,"").trim();
  if (!stem) throw Error("请填写项目文件名");
  if (/[<>:"/\\|?*\x00-\x1f]|\.$/.test(stem) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(stem))
    throw Error("文件名包含特殊字符或系统保留名称，请修改");
  const name=stem+".zip";
  if (new TextEncoder().encode(name).length>255) throw Error("文件名过长，请缩短后再导出");
  return name;
}
const correctedFolders=['','compare','collage','timelapse'];
function correctedPath(scope,file){
  return 'corrected/'+correctedFolders[scope]+'/'+file.slice(7).replace(/\.jpg$/,'.png');
}
async function correctedPNG(blob,lut,active){
  const bmp=await createImageBitmap(blob);
  let canvas;
  try{
    if(lut)canvas=await balancedCanvas(bmp,lut,active);
    else{
      canvas=document.createElement('canvas');
      canvas.width=bmp.width;canvas.height=bmp.height;
      canvas.getContext('2d').drawImage(bmp,0,0);
    }
    if(!active())return null;
    return await new Promise((resolve,reject)=>canvas.toBlob(
      png=>png?resolve(png):reject(Error('校色 PNG 生成失败，请减少影像或关闭附加校色图')),'image/png'));
  }finally{
    bmp.close();
    if(canvas)canvas.width=0;
  }
}
async function exportPack(active,filename=packFilename(defaultPackStem()),newTitle="") {
  const note=$("packNote");
  const counts = new Map();
  const s = snapshot(),
    writer = projectWriter(),
    sources = frames.slice();
  if(newTitle) {
    s.title=newTitle;
    s.config={...s.config,title:newTitle};
  }
  const copies=$('packRGB')?.checked!==false?s.balance.filter(r=>r.enabled):[];
  const plans=copies.map(r=>({...r,luts:new Map(r.tables)}));
  const corrected=[];
  if(sources.length>2000)throw Error("项目包最多支持 2000 帧");
  for (const [i, f] of s.frames.entries()) {
    if(!active()) return;
    if(note) note.textContent="读取并校验 "+(i+1)+" / "+sources.length;
    const blob =
      sources[i].blob || (await (await fetch(sources[i].url)).blob());
    const buf = await blob.arrayBuffer();
    const head = new Uint8Array(buf, 0, Math.min(16, buf.byteLength));
    const day = f.date.replaceAll("-", "");
    if (!/^\d{8}$/.test(day)) throw Error("影像日期无效");
    const n = (counts.get(day) || 0) + 1;
    counts.set(day, n);
    f.file = "frames/" + day + (n > 1 ? "_" + n : "") + "." + frameExtension(head);
    f.sha256 = await writer.add(f.file, blob, buf);
    if(sources[i].nir){
      const name='nir/'+i+'.bin';
      f.nirFile={name,sha256:await writer.add(name,sources[i].nir)};
    }
    for(const plan of plans){
      const lut=plan.luts.get(i);
      if(!lut&&plan.ref!==i)continue;
      if(!active())return;
      if(note)note.textContent='生成校色 PNG · '+modes[plan.scope]+' · '+f.date;
      const png=await correctedPNG(blob,lut?.map(v=>v*plan.strength),active);
      if(!png||!active())return;
      const name=correctedPath(plan.scope,f.file);
      corrected.push({i,scope:plan.scope,name,sha256:await writer.add(name,png)});
    }
    delete f.url;
    delete f.key;

  }
  const [level,withAI]=packOptions();
  const extra=await packAssets(sources,level,withAI,active,i=>{
    if(note)note.textContent='整理附加数据 '+(i+1)+' / '+sources.length;
  });
  s.balance=extra.balance;
  s.groups=extra.groups;
  s.level=level;
  if(corrected.length)s.corrected=corrected;
  s.schemaVersion=corrected.length||s.frames.some(f=>f.nirFile)?4:3;
  for(const [i,{item,blob}] of extra.data.entries()){
    if(!active())return;
    if(note)note.textContent='校验附加文件 '+(i+1)+' / '+extra.data.length;
    item.sha256=await writer.add(item.name,blob);
  }
  const manifest=new Blob([JSON.stringify(s)]);
  if(manifest.size>16*1024**2)throw Error('项目清单过大');
  await writer.add('project.json',manifest);
  if(!active()) return;
  if(note) note.textContent="正在生成 ZIP…";
  const archive=writer.finish();
  if(!active()) return;
  const result=s.frames.length+" 张影像 · "+packDescription(extra,sources.length)+" · 校色 PNG "+corrected.length+" 张 · "+download(
    archive,
    filename,
  );
  if(newTitle) renameCurrentArea(newTitle);
  return result;
}
async function localFrame(blob, f, knownBytes = null) {
  let dims = knownBytes ? parseImageDimensions(knownBytes) : null;
  if (!dims) {
    const head = new Uint8Array(await blob.slice(0, 65536).arrayBuffer());
    dims = parseImageDimensions(head);
  }
  const label = f.file || blob?.name || f.id;
  if (dims && dims[0] * dims[1] > 50e6) throw Error(label + " 超过 5000 万像素");
  // Decode one frame at a time before any import transaction, including ZIP merges.
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw Error(label + " 无法解码，请更换图片或重新获取项目包");
  }
  const {width:w, height:h} = bitmap;
  bitmap.close();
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
  const list=[];
  let config={city:0};
  const {files,p,take}=await openProjectZip(file);
  if(p.schemaVersion<3)delete p.balance;
  if(merging && p.frames.some(f=>typeof f.id!=="string" || !/^[A-Za-z0-9_]{1,120}$/.test(f.id)))
    throw Error("项目缺少可靠的过境 ID，无法合并");
  for (const f of p.frames) {
    const path=p.schemaVersion===1?/^frames\/\d+\.img$/:/^frames\/\d{8}(?:_\d+)?\.(jpg|png)$/;
    if(typeof f.file!=='string'||!path.test(f.file))throw Error('图片路径无效');
    const {bytes,blob}=await take(f.file,f.sha256);
    const ext=frameExtension(bytes);
    if(p.schemaVersion>=2&&!f.file.endsWith('.'+ext))throw Error('图片格式不匹配');
    list.push(await localFrame(blob.slice(0,blob.size,ext==='png'?'image/png':'image/jpeg'),f,bytes));
  }
  if(p.schemaVersion===4)for(const [i,f] of p.frames.entries()){
    if(!f.nirFile)continue;
    const {name,sha256}=f.nirFile;
    packCheck(isAlos(list[i])&&name==='nir/'+i+'.bin');
    const size=list[i].w*list[i].h;
    const {blob}=await take(name,sha256,size);
    packCheck(blob.size===size);
    list[i].nir=blob;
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
  const extras=p.schemaVersion>=3?await restorePackAssets(p,list,config.grid,take):new Map();
  if(p.schemaVersion===4&&p.corrected!==undefined){
    packCheck(Array.isArray(p.corrected)&&p.corrected.length<=3*list.length);
    const expected=new Set();
    for(const r of p.balance)if(r.enabled){
      for(const i of [r.ref,...r.tables.map(t=>t[0])])expected.add(correctedPath(r.scope,p.frames[i].file));
    }
    for(const {i,scope,name,sha256} of p.corrected){
      packCheck(Number.isInteger(i)&&list[i]&&[1,2,3].includes(scope)&&
        name===correctedPath(scope,p.frames[i].file)&&expected.delete(name));
      const {bytes}=await take(name,sha256);
      const dims=parseImageDimensions(bytes);
      packCheck(frameExtension(bytes)==='png'&&dims?.[0]===list[i].w&&dims[1]===list[i].h);
    }
    packCheck(!expected.size);
  }
  if(files.size)throw Error('存在未声明的归档内容');
  return {list,config,state:p,extras};
}

// Commit the new cache entries and project record together, before changing views.
async function storeMergedProject(record,added,extras=new Map()) {
  const database=await getDB();
  await new Promise((resolve,reject)=>{
    const tx=database.transaction(["cache","projects"],"readwrite");
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(tx.error || Error("合并写入已回滚"));
    try {
      const cache=tx.objectStore("cache");
      for(const f of added){
        cache.add(f,f.key);
        savePackExtras(cache,record.pid,record.config.grid,f,extras.get(f));
      }
      tx.objectStore("projects").put(record,record.pid);
    } catch(error) {
      tx.abort();
      reject(error);
    }
  });
}
const alosWorkerURL=new URL('alos-worker.js',document.currentScript.src);
function bindAlosPicker(run,onChange){
  const zone=$('alosDrop'), rows=$('alosRows'), note=$('alosStatus');
  const folder=$('alosFolder'), clear=$('alosClear');
  const queue=[];
  const pattern=/^(HDR|IMG-0[1-4])-(ALAV2A\d{9}-OORIRFU_\d{3})(?:\.tiff?)?$/i;
  const labels=['HDR','01','02','03','04'];
  let scanning=false;
  function update(){
    const count=queue.filter(row=>row.box.checked).length;
    onChange(count);
    clear.disabled=!queue.length;
    note.textContent='已选 '+count+' 项 · 不完整或冲突 '+queue.filter(row=>row.box.disabled).length+' 项';
  }
  function add(source,issue=''){
    const row=document.createElement('label'),box=document.createElement('input');
    box.type='checkbox';
    box.disabled=!!issue;
    box.checked=!issue;
    box.onchange=update;
    row.append(box,document.createTextNode(' '+source.name+' · '+(issue||(source.parts?'四波段齐全':'ZIP 待读取'))));
    rows.append(row);
    queue.push({source,box});
  }
  function collect(files){
    const groups=new Map();
    for(const {file,path} of files){
      if(/\.zip$/i.test(file.name)){if(!path)add(file);continue;}
      const match=pattern.exec(file.name);
      if(!match)continue;
      const product=match[2].toUpperCase(),name=path+'/'+product;
      if(!groups.has(name))groups.set(name,{name,id:product.split('-')[0],parts:[]});
      const group=groups.get(name),k=labels.indexOf(match[1].toUpperCase().replace('IMG-',''));
      if(group.parts[k])group.conflict=true;
      group.parts[k]=file;
    }
    for(const group of groups.values()){
      const missing=labels.filter((_,i)=>!group.parts[i]);
      add(group,group.conflict?'文件重复':missing.length?'缺少 '+missing.join('、'):'');
    }
  }
  for(const input of [folder,$('alosZip')])input.onchange=()=>{
    const files=Array.from(input.files);
    input.value='';
    if(!files.length)return;
    const before=queue.length;
    collect(files.map(file=>({file,path:file.webkitRelativePath?.split('/').slice(0,-1).join('/')||''})));
    update();
    if(before===queue.length)note.textContent+=' · 未找到 ORI 或 ZIP，请检查文件名';
  };
  if(!('webkitdirectory' in folder))folder.parentElement.hidden=true;
  clear.onclick=()=>{queue.length=0;rows.replaceChildren();update()};
  $('dlg').addEventListener('close',()=>{pending=null;queue.length=0;rows.replaceChildren()},{once:true});
  const panel=$('alosReview'), back=$('alosBack'), details=$('alosDetails');
  let pending=null, saved=false;
  function section(title,lines,open){
    if(!lines.length)return;
    const block=document.createElement('details'), label=document.createElement('summary');
    label.textContent=title+'（'+lines.length+'）';
    block.open=open;
    block.append(label);
    for(const line of lines){
      const p=document.createElement('p');
      p.textContent=line;
      block.append(p);
    }
    details.append(block);
  }
  function showResult(){
    const {incoming,errors,duplicates,minimum}=pending;
    const n=incoming.list.length;
    zone.hidden=true;
    panel.hidden=false;
    $('alosSummary').textContent=(saved?'已保存至本机 · 已追加 ':'可追加 ')+n+' 张 · 已有 '+duplicates.length+' 张 · 失败 '+errors.length+' 项';
    details.replaceChildren();
    section((saved?'已追加':'通过核对')+' · 最低覆盖率 '+minimum+'%',
      incoming.list.map(f=>f.date+' · '+f.coverage.toFixed(2)+'% · '+f.tiles),!saved);
    section('失败原因',errors,true);
    section('项目已有 · 保留原图和标记',duplicates,false);
    if(!saved){
      const hint=document.createElement('p');
      hint.textContent=n?'确认后追加到「'+document.querySelector("h1").textContent+'」，保留已有影像和标记。':'没有可追加的新影像，请返回调整文件或覆盖率。';
      details.append(hint);
    }
    back.hidden=saved&&!errors.length;
    back.textContent=saved?'处理失败项':'返回调整';
    onChange(saved||n,saved?'完成':(errors.length?'仅追加成功的':'确认追加')+'（'+n+' 张）');
    $('projectBody').scrollTop=0;
    $('alosSummary').focus();
  }
  back.onclick=()=>{
    pending=null;
    saved=false;
    panel.hidden=true;
    zone.hidden=false;
    details.replaceChildren();
    $('packNote').hidden=$('taskNote').hidden=true;
    update();
    $('alosZip').focus();
  };
  const review=()=>{
    if(saved)return closeDlg();
    return run(async()=>{
      if(!pending){
        const selected=queue.filter(r=>r.box.checked);
        const result=await importAlos(selected.map(r=>r.source));
        if(!result)return null;
        pending={...result,selected,projectId:pid,base:current};
      }else{
        if(pid!==pending.projectId||current!==pending.base)
          throw Error('当前项目已变更，请返回调整并重新核对');
        const result=await appendValidated(null,pending.incoming,current,[],true);
        if(!result)return null;
        saved=true;
        pending.selected.forEach((row,i)=>{row.box.checked=!pending.handled.has(i)});
      }
      return {alosPanel:showResult,saved};
    },'已追加');
  };
  zone.ondragover=e=>e.preventDefault();
  zone.ondrop=async e=>{
    e.preventDefault();
    if(zone.hidden||scanning||$('projectMenu').firstElementChild.disabled)return;
    const roots=Array.from(e.dataTransfer.items,item=>item.webkitGetAsEntry?.());
    if(!roots.length||roots.some(r=>!r)){
      note.textContent='无法读取拖入目录，请选择父目录或 ZIP';return;
    }
    scanning=true;
    const task=dialogTask({locked:true,freeze:true}),stop=$('stopAlos');
    let stopped=false,failed=0;
    stop.hidden=stop.disabled=false;
    stop.onclick=()=>{stopped=true};
    const before=queue.length;
    async function walk(entry,files){
      if(stopped)return;
      try{
        if(entry.isFile){
          if(pattern.test(entry.name)||(!entry.fullPath.slice(1).includes('/')&&/\.zip$/i.test(entry.name))){
            const file=await new Promise((ok,fail)=>entry.file(ok,fail));
            files.push({file,path:entry.fullPath.split('/').slice(1,-1).join('/')});
          }
          return;
        }
        note.textContent='扫描 '+entry.fullPath;
        const reader=entry.createReader();
        while(!stopped){
          const batch=await new Promise((ok,fail)=>reader.readEntries(ok,fail));
          if(!batch.length)break;
          for(const child of batch){
            if(stopped)return;
            await walk(child,files);
          }
        }
      }catch{failed++}
    }
    try{
      const batches=[];
      for(const root of roots){
        const files=[];
        await walk(root,files);
        if(stopped)return;
        batches.push(files);
      }
      batches.forEach(collect);
    }finally{
      scanning=false;
      stop.hidden=true;stop.onclick=null;
      task.finish('');
      update();
      if(stopped)note.textContent+=' · 已停止，本次拖入未添加';
      else if(before===queue.length)note.textContent+=' · 未找到 ORI 或 ZIP';
      if(failed)note.textContent+=' · '+failed+' 项无法读取，请检查权限';
    }
  };
  update();
  return review;
}
async function importAlos(files){
  if(!current?.grid)throw Error('请先打开带取景网格的遥感项目');
  const minimum=$('alosMin').valueAsNumber;
  if(!Number.isInteger(minimum)||minimum<0||minimum>100)throw Error('覆盖率请填写 0–100 的整数');
  const worker=new Worker(alosWorkerURL),stopButton=$('stopAlos');
  let result;
  try{
    result=await new Promise((resolve,reject)=>{
      stopButton.hidden=false;
      stopButton.disabled=false;
      stopButton.onclick=()=>resolve(null);
      worker.onerror=()=>reject(Error('ALOS 读取失败，请核对格式或减少文件数量'));
      worker.onmessage=({data})=>{
        if(data.progress)$('alosStatus').textContent=data.progress;
        else if(data.error)reject(Error(data.error));
        else resolve(data);
      };
      worker.postMessage({files,grid:current.grid,width:current.width,minimum});
    });
  }finally{
    worker.terminate();
    $('alosStatus').textContent=result?'读取完成 · 可重新勾选并核对':'读取中止 · 已保留列表';
    stopButton.hidden=true;
    stopButton.onclick=null;
  }
  if(!result)return null;
  const {list,errors}=result;
  let stopped=false;
  stopButton.hidden=stopButton.disabled=false;
  stopButton.onclick=()=>{stopped=true;stopButton.disabled=true};
  try{
    const incoming={state:{},extras:new Map(),list:[]};
    const known=new Set(frames.filter(isAlos).map(f=>f.itemIds?.slice().sort().join('+')).filter(Boolean));
    const existing=new Map(frames.map(f=>[f.id,f.date]));
    const duplicates=[],handled=new Set();
    for(const [index,f] of list.entries()){
      if(stopped)return null;
      $('alosStatus').textContent='核对影像 '+(index+1)+' / '+list.length;
      try{
        if(existing.has(f.id)&&existing.get(f.id)!==f.date)throw Error('影像 ID 与已有日期冲突');
        if(existing.has(f.id)||known.has(f.itemIds.slice().sort().join('+'))){
          duplicates.push(f.date+' · '+f.tiles);
        }else{
          const frame=await localFrame(f.blob,f);
          incoming.list.push({...frame,nir:f.nir});
        }
        for(const i of f.sources)handled.add(i);
      }catch(error){
        errors.push(f.date+' · '+f.tiles+' · '+error.message);
      }
    }
    return stopped?null:{incoming,errors,duplicates,handled,minimum};
  }finally{
    stopButton.hidden=true;
    stopButton.onclick=null;
    if(stopped)$('alosStatus').textContent='已停止核对 · 已保留列表';
  }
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
  return appendValidated(first,incoming,base,files);
}
async function appendValidated(first,incoming,base,files,reviewed=false){
  const pair=!!first;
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
  const summary=(incoming.report||"")+"新增 "+fresh+" 张 · 跳过重复 "+(prior.length+incoming.list.length-count)+" 张 · 共 "+count+" 张";
  const title=pair ? (base.title.slice(0,56)+" · 合并") : state.title;
  if(!pair && !fresh) return {title,count,summary,saved:!frames.some(f=>f.temporary)};
  const limit=list.reduce((n,f)=>n+f.blob.size,0)>packLimit || count>2000;
  const target=pair ? "另建项目，以 "+files[0].name+" 为准" : "追加到「"+title+"」";
  if((!reviewed||limit)&&!confirm(target+"，重复影像保留原图和标记。\n"+summary+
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
    frames:list.map(({blob,nir,...meta})=>meta)};
  record.balance=remapBalances(state.balance,prior,list);
  const occupied=new Set(record.balance.map(r=>r.scope));
  record.balance.push(...remapBalances(incoming.state.balance,incoming.list,list).filter(r=>!occupied.has(r.scope)));
  await storeMergedProject(record,added,new Map([...(first?.extras||[]),...incoming.extras]));
  activateProject(record,list);
  saveState("项目已保存至本机");
  return {title,count,summary,saved:true};
}
async function importFiles(input) {
  const chosen = [...input.files];
  if (!chosen.length) return;
  if (!chosen.some(f=>/\.zip$/i.test(f.name)) && chosen.reduce((n, f) => n + f.size, 0) > 270 * 1024 ** 2)
    throw Error("导入上限 270 MiB");
  let list = [],
    extras=new Map(),s = {},
    config = { title: "本地影像", city: 0 };
  const archives=chosen.filter(f=>/\.zip$/i.test(f.name));
  if(archives.length && chosen.length!==1) throw Error("请单独导入一个项目包，不能混选图片或多个 ZIP");
  if(!archives.length && chosen.some(f=>! /\.(jpe?g|png|tiff?)$/i.test(f.name))) throw Error("仅支持 JPG、PNG、RGB TIFF 或单个项目 ZIP");
  if (archives.length) {
    ({list,config,state:s,extras}=await readPack(chosen[0]));
  } else {
    for (const f of chosen) {
      const m = f.name.match(/(20\d\d)[_-]?(\d\d)[_-]?(\d\d)/);
      if (!m) throw Error("文件名需要包含 YYYYMMDD 或 YYYY-MM-DD 日期");
      const d = m.slice(1).join("-");
      let blob = f;
      if (/\.tiff?$/i.test(f.name)) {
        await ensureGeoTIFF();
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
  await protectProject();
  const projectId=crypto.randomUUID(),order=list.slice();
  const database=await getDB();
  await new Promise((resolve,reject)=>{
    const tx=database.transaction('cache','readwrite');
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error||Error('导入写入失败'));
    const cache=tx.objectStore('cache');
    try{
      for(const f of list){
        cache.add(f,f.key);
        savePackExtras(cache,projectId,config.grid,f,extras.get(f));
      }
    }catch(error){tx.abort();reject(error);}
  });
  useProject(projectId);
  design = {};
  showFrames(list, config);
  restoreBalances(s.balance,order);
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
    `<div class="projectGrid">
        <nav id="projectMenu" aria-label="项目操作">
          <button type="button" aria-controls="projectPane0" aria-pressed="true">导出项目包</button>
          <button type="button" aria-controls="projectPane1" aria-pressed="false">最近项目</button>
          <button type="button" aria-controls="projectPane2" aria-pressed="false">导入项目或图片</button>
          <button type="button" aria-controls="projectPane3" aria-pressed="false">合并项目包</button>
          <button type="button" aria-controls="projectPane4" aria-pressed="false">追加 JAXA</button>
        </nav>
        <div id="projectBody">
          <div id="projectPane0"><h3>导出项目包</h3><small>本机自动保存。所有档位均包含原片、选片、播放设置及已有匀色映射。</small><label>项目包内容<select id="packLevel"><option value="light">轻量 · 原片与匀色映射</option><option selected value="standard">标准 · 增加已有采样</option><option value="full">完整 · 再加已有分类掩膜和全部 AI 版本</option></select></label><label><input type="checkbox" id="packRGB" checked> 附加校色彩色 PNG（含基准帧）</label><details><summary>校色图说明</summary><small>先执行自动匀色并保持开启。按双图、拼图、延时分别写入 corrected/，使用原片尺寸，不含 AI、标题和叠加。含校色图或 ALOS 近红外时请用 0.122.0 或更新版本打开。</small></details><label id="packAIWrap"><input type="checkbox" id="packAI"> 包含 AI 版本和对照图</label><small>只收录已有数据。切换基准需要对应采样，精准补取仍可能联网。单包须小于 2 GiB。</small><p id="packSize" role="status"></p><div class="packNameRow"><label for="packName">文件名</label><button type="button" id="resetPackName">恢复默认</button></div><div class="packNameRow"><input id="packName" autocomplete="off" aria-describedby="packHint"><span>.zip</span></div><div id="syncAreaRow" hidden><label><input type="checkbox" checked id="syncArea"> 同步更新区域名，去掉末尾日期</label></div><small id="packHint" role="status">按取景中心和首张影像日期预填，无法确认城市时使用自定义区域。</small></div>
          <div id="projectPane1" hidden><h3>最近项目</h3><label>最近项目<select id="recent"></select></label><small role="status" id="listState">正在读取项目…</small><button hidden id="retryList">重新读取</button></div>
          <div id="projectPane2" hidden><h3>导入项目或图片</h3><label>导入工程包或带日期的 JPG、PNG、RGB TIFF<input type="file" id="files" multiple accept=".zip,.jpg,.jpeg,.png,.tif,.tiff"></label><p>本地图片需取景一致，文件名含 YYYYMMDD。仅载入展示画面。</p></div>
          <div id="projectPane3" hidden><h3>合并项目包</h3><label>合并项目包<input type="file" id="mergePacksInput" multiple accept=".zip"></label><small>选一个包追加到当前项目，选两个包另建项目。重复影像保留当前项目或首包版本。仅支持相同网格与取图设置。</small></div>
          <div id="projectPane4" hidden><h3>追加 JAXA</h3><section id="alosDrop" style="border:1px dashed currentColor;border-radius:12px;padding:12px"><strong>批量追加 JAXA ALOS · 实验</strong><p>将多个景文件夹一起拖到这里，或选择父目录递归扫描。</p><label>选择文件夹<input id="alosFolder" type="file" webkitdirectory multiple></label><label>添加 ZIP<input id="alosZip" type="file" multiple accept=".zip"></label><details><summary>文件要求与对齐说明</summary><small>先打开带网格的项目。每景需 ORI 的 HDR 和 01–04 TIFF，ZIP 每包一景。同日同轨请一起勾选。按项目范围裁剪拼接，仅地理对齐，缺口透明。文件仅在本机读取，请保留原件。</small></details><div id="alosRows" style="max-height:26vh;overflow:auto;overflow-wrap:anywhere"></div><p id="alosStatus" role="status" style="max-height:16vh;overflow:auto;overflow-wrap:anywhere"></p><label>最低有效覆盖率 (%)<input id="alosMin" type="number" value="98" min="0" max="100" step="1"></label><button id="stopAlos" hidden>停止读取</button><button type="button" id="alosClear">清空列表</button> </section><section id="alosReview" hidden style="overflow-wrap:anywhere"><h3 id="alosSummary" role="status" tabindex="-1"></h3><div id="alosDetails"></div><button type="button" id="alosBack">返回调整</button></section></div>
        </div>
      </div>
      <div class="note" id="packNote" role="status" hidden></div>`,
    "导出项目包",
    () => {
      if (page===1) return openRecent();
      if (page===2) return run(()=>importFiles(files),"已导入");
      if (page===3) return run(()=>mergePacks([...picker.files]),"已合并");
      if (page===4) return reviewAlos();
      const input=$("packName");
      let filename;
      try {
        filename=packFilename(input.value);
        if(exportTitle().length>64) throw Error("区域名称最多 64 个字符，请缩短文件名或取消同步");
      }
      catch(error) {
        input.focus();
        input.setCustomValidity(error.message);
        input.reportValidity();
        return;
      }
      input.value=filename.slice(0,-4);
      return run(active=>exportPack(active,filename,exportTitle()));
    },
  );
  const input=$("packName"), initialName=defaultPackStem();
  input.value=initialName;
  const custom=!!current?.grid && areaPreset(current)===CUSTOM_AREA;
  $("syncAreaRow").hidden=!custom;
  function exportTitle(){
    const stem=input.value.trim().replace(/(\.zip\s*)+$/i,"").trim();
    if(!custom || !$("syncArea").checked || stem===initialName) return "";
    return stem.replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/,"").trim() || "自定义区域";
  }
  function showPackTitle(){
    input.setCustomValidity("");
    if(custom) $("packHint").textContent="重新导入后显示「"+
      (exportTitle() || document.querySelector("h1").textContent)+"」";
  }
  input.oninput=$("syncArea").onchange=showPackTitle;
  showPackTitle();
  $("resetPackName").onclick=()=>{
    input.value=initialName;
    showPackTitle();
    input.focus();
  };
  const msg = $("packNote");
  const level=$('packLevel'),ai=$('packAI'),size=$('packSize');
  let rev=0;
  async function estimate(){
    const currentRev=++rev;
    const active=()=>currentRev===rev&&size.isConnected&&$('dlg').open;
    $('packAIWrap').hidden=level.value!=='standard';
    const [tier,include]=packOptions();
    const list=frames.slice();
    const format=n=>(n/1048576).toFixed(2)+' MiB';
    try{
      size.textContent='统计归档内容…';
      const a=await estimatePackSizes(list,tier,include,active);
      if(!active())return;
      const base=list.reduce((n,f)=>n+(f.blob?.size||0)+(f.nir?.size||0),0);
      const count=$('packRGB').checked?a.balance.filter(r=>r.enabled).reduce((n,r)=>n+r.tables.length+1,0):0;
      const s=a.sizes,total=base+s.tables+s.samples+s.masks+s.ai;
      size.textContent=packDescription(a,list.length)+'。原片 '+(list.some(f=>!f.blob)?'样例待读取':format(base))+
        ' · 映射 '+format(s.tables)+' · 采样 '+format(s.samples)+' · 掩膜 '+(a.masksEstimated?'约 ':'')+format(s.masks)+
        ' · AI '+format(s.ai)+' · 校色 PNG '+count+' 张 · 预计 '+format(total)+'（不含校色 PNG、清单和 ZIP 目录）'+(total>=packLimit?'，超限，请降低档位':'');
    }catch(e){if(active())size.textContent='统计失败 · '+e.message;}
  }
  level.onchange=ai.onchange=$('packRGB').onchange=estimate;
  estimate();
  const files=$("files"), recent=$("recent"), picker=$("mergePacksInput");
  const buttons=[...$("projectMenu").children], primary=$("ok");
  const actions=["导出项目包","打开选中项目","导入","合并项目包","读取并核对"];
  let page=0, busy=false, openRecent=null;
  function syncAction(){
    if(busy || !primary.isConnected) return;
    primary.textContent=actions[page];
    primary.disabled=[false,!openRecent,!files.files.length,!picker.files.length,!alosCount][page];
  }
  function selectPage(index){
    if(busy) return;
    page=index;
    buttons.forEach((button,i)=>{
      button.setAttribute("aria-pressed",String(i===page));
      $(button.getAttribute("aria-controls")).hidden=i!==page;
    });
    $("projectBody").scrollTop=0;
    msg.hidden=$("taskNote").hidden=$("done").hidden=true;
    $("dismiss").hidden=false;
    $("dismiss").textContent="关闭";
    primary.classList.add("pri");
    syncAction();
  }
  buttons.forEach((button,i)=>button.onclick=()=>selectPage(i));
  for(const field of [files,picker,recent]){
    field.onchange=()=>selectPage(page);
  }
  let alosCount=0;
  const reviewAlos=bindAlosPicker(run,(count,label='读取并核对')=>{
    actions[4]=label;
    alosCount=count;
    if(page===4) syncAction();
  });
  selectPage(0);
  async function run(fn,verb) {
    if($("ok").disabled) return;
    busy=true;
    msg.hidden=false;
    const task=dialogTask({locked:!!verb,freeze:true});
    rev++;
    msg.textContent="处理中…";
    try {
      const result=await fn(task.active);
      if(!task.active()) return;
      if(result?.alosPanel){
        task.finish("");
        msg.hidden=true;
        result.alosPanel();
        if(result.saved){
          openRecent=null;
          recent.replaceChildren();
          void readList();
        }
        return;
      }
      if(verb && result===null){
        task.finish("已取消，原项目未更改");
        msg.textContent="可重新选择文件";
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
        task.finish(page===4?"操作失败，已保留当前列表，可重试":"操作失败，请重新选择文件或项目",null,true);
        primary.textContent=actions[page];
      } else task.fail(error);
    } finally {
      busy=false;
      if(task.active() && verb){
        if(page===2 || page===3) [files,picker][page-2].value="";
        syncAction();
        estimate();
      }
    }
  }
  const state=$("listState"), retry=$("retryList");
  retry.onclick=readList;
  await persist();
  if(msg.isConnected && $("dlg").open) await readList();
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
  openRecent=!rows.length ? null : ()=>run(async()=>{
    const p=rows[+recent.value];
    await switchProject(p);
    return {title:p.title,count:p.frames.length};
  },"已打开");
  if(page===1) syncAction();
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
