let frames = photos.map((url, i) => ({
    url,
    date: "2025-04-" + days[i],
    id: "S2" + (i ? "C" : "B") + "_sample_" + days[i],
    tiles: "49SFB + 49SFC",
    w: 720,
    h: 960,
  })),
  current = null,
  queue;
function showFrames(list, config) {
  resetBalance();
  if (!list.length) return;
  stop();
  undoStack = [];
  off.clear();
  fav.clear();
  current = config;
  $("supplement").hidden=!config.grid;
  frames = list.sort((a, b) => a.date.localeCompare(b.date));
  clearThumbnails();
  photos
    .filter((x) => x.startsWith("blob:"))
    .forEach((x) => URL.revokeObjectURL(x));
  ids.length = photos.length = 0;
  frames.forEach((f, i) => {
    ids.push(i);
    photos.push(f.url || URL.createObjectURL(f.blob));
    if (f.off) off.add(i);
    if (f.star) fav.add(i);
  });
  AI.restore();
  now = mode = filter = 0;
  resetView();
  $("scrub").max = list.length - 1;
  const city = areaPreset(config);
  const staleTitle = config.grid && city === CUSTOM_AREA &&
    config.title === places[config.city]?.[0] + "附近 · 自定义";
  const title = (!staleTitle && config.title) ||
    (city === CUSTOM_AREA ? "自定义区域" : places[city][0] + "附近 · 自定义");
  $("renameArea").hidden = !config.grid || city!==CUSTOM_AREA;
  document.querySelector("h1").textContent = title;
  document.querySelector("h1 + small").textContent = config.grid
    ? config.grid.w / 1000 + " × " + config.grid.h / 1000 + " km"
    : list[0].url
      ? "太原 · 30 × 40 km"
      : "本地素材";
  document.querySelector(".navhint").textContent =
    list[0].date + " — " + list.at(-1).date;
  document.querySelector("aside:last-child .info").textContent =
    imageryCredit(list)+" · " +
    list[0].date.slice(0, 4) +
    "–" +
    list.at(-1).date.slice(0, 4);
  draw();
}
function batchUI() {
  $("batch").innerHTML =
    '<div class="row gap"><button id="all">全选</button><select id="width"><option>720</option><option selected>1080</option><option>1440</option></select><button id="load" class="pri">取图</button></div><label id="panChoice"><input type="checkbox" id="autoPan" checked> L7–9 优先融合 B8（15 米，覆盖目标宽度设置，最长边 2500 px）</label><div class="note" id="panHelp">尝试公开历史归档，已授权时 L8/9 优先请求 CDSE（消耗额度）。缺失时保留原生彩色，部分区域可能未锐化。</div><label>最低有效覆盖率（%）<input id="minCoverage" type="number" min="1" max="100" step="1" value="98" required></label><div class="note">按取图区域拼接后计算。历史影像可调至 80%，缺失区域不会自动填补。PNG 保留透明缺口，JPEG 缺口呈黑色。</div><label>云量统计<select id="cloudMode"><option value="fast">区域快速估算（约 100 米）</option><option value="full">区域原精度</option><option value="catalog">仅图幅最大云量（跳过质量掩膜）</option></select></label><label>存储格式<select id="frameFormat"><option value="jpeg">JPEG 94%（默认）</option><option value="png">PNG 无损</option></select></label><div class="note">PNG 保留拼接后的像素，文件较大。切换格式会另建项目，单包素材上限 256 MiB。</div><label>下载速度<select id="downloadSpeed"><option value="safe">兼容 · 2 张 / 6 请求</option><option value="auto" selected>均衡（自动）· 最高 6 张 / 16 请求</option><option value="fast">高速 · 最高 8 张 / 24 请求</option><option value="max">极限 · 最高 12 张 / 32 请求</option></select></label><div class="note">按设备能力及网络状态自动调整，遇限流降速；档位不是服务商额度。</div><div id="progress" class="info" role="status"></div><button hidden id="retryRows">重试失败项</button>';
  if (current?.grid) {
    $("width").value=current.width;
    $("cloudMode").value=current.cloudMode || "full";
    $("frameFormat").value=current.frameFormat || "jpeg";
    $("minCoverage").value=current.minCoverage ?? 98;
    $("autoPan").checked=current.autoPan ?? true;
    if(current.downloadSpeed) $("downloadSpeed").value=current.downloadSpeed;
  }
  $("progress").before(Object.assign(document.createElement("div"),{id:"appendHint",className:"note"}));
  $("appendHint").insertAdjacentHTML("afterend",'<label id="skipLabel" hidden><input id="skipExisting" type="checkbox" checked>跳过项目已有影像</label>');
  const existing=new Set(frames.map(f=>f.id));
  function preflight(){
    const compatible=canAppendDownloads(batchConfig());
    let duplicates=0;
    for(const input of document.querySelectorAll("#hits input")){
      const duplicate=compatible && existing.has(results[input.value].id);
      if(duplicate) duplicates++;
      input.disabled=duplicate && $("skipExisting").checked;
      if(input.disabled) input.checked=false;
      const label=input.parentElement;
      label.querySelector(".existingFrame")?.remove();
      if(duplicate) label.append(Object.assign(document.createElement("strong"),{
        className:"existingFrame",textContent:input.disabled?" · 项目已有，跳过":" · 项目已有"}));
    }
    $("skipLabel").hidden=!duplicates;
    $("appendHint").hidden=!current;
    $("appendHint").textContent=compatible
      ? "可追加 · 已有 "+duplicates+" 张，追加时按过境 ID 保留原图及标记"
      : (sameProjectGrid(draft.grid)?"宽度、云量统计或格式不同":"取景范围不同")+"，只能新建项目";
  }
  preflight();
  $("panChoice").hidden=$("panHelp").hidden=!results.some(panEligible);
  $("all").onclick = () => {
    let a = [...document.querySelectorAll("#hits input:enabled")],
      on = a.some((e) => !e.checked);
    a.forEach((e) => (e.checked = on));
  };
  $("load").onclick = ()=>downloadRows();
  for(const id of ["width","cloudMode","frameFormat","minCoverage","autoPan","skipExisting"]) $(id).addEventListener("change",()=>{
    $("retryRows").hidden=true;
    preflight();
    $("progress").textContent="配置已变更，请重新取图";
  });
}
$("dlg").addEventListener("close", () => queue?.abort());
const memory = new Map();
let memoryBytes=0;
function rememberFrame(key,frame){
  if(memory.has(key)){
    memoryBytes-=memory.get(key).blob.size;
    memory.delete(key);
  }
  memory.set(key,frame);
  memoryBytes+=frame.blob.size;
  while(memoryBytes>128*1024*1024 || memory.size>256){
    const first=memory.keys().next().value;
    memoryBytes-=memory.get(first).blob.size;
    memory.delete(first);
  }
}
function downloadBudget(profile, grid, width) {
  const presets = { safe: [2, 6], auto: [6, 16], fast: [8, 24], max: [12, 32] };
  let [frames, requests] = presets[profile] || presets.auto;
  const ram = Number(navigator.deviceMemory);
  const low = isLowMemoryDevice();
  const cores = navigator.hardwareConcurrency || 4;
  const step = Math.max(10, grid.w / width, grid.h / 2160);
  const pixels = Math.round(grid.w / step) * Math.round(grid.h / step);
  const workerOK = typeof Worker === "function" && typeof OffscreenCanvas === "function";
  if (!workerOK || low || cores <= 2) {
    frames = Math.min(frames, 2);
    requests = Math.min(requests, 8);
  } else {
    frames = Math.min(frames, ram >= 8 ? cores : 4, pixels > 2400000 ? 4 : Infinity);
    if (!(ram >= 8)) requests = Math.min(requests, 12);
  }
  return { frames: Math.max(1, frames), requests };
}
function downloadETA(seconds) {
  if (!Number.isFinite(seconds)) return "估算中";
  const s = Math.max(0, Math.ceil(seconds));
  return s < 60 ? s + " 秒" : Math.ceil(s / 60) + " 分钟";
}
function batchConfig(){
  return {...draft,autoPan:$("autoPan").checked,minCoverage:$("minCoverage").valueAsNumber,
    frameFormat:$("frameFormat").value,width:+$("width").value,cloudMode:$("cloudMode").value,
    downloadSpeed:$("downloadSpeed").value};
}
async function downloadRows(retry=null) {
  if (queue) {
    $("load").disabled=true;
    $("load").textContent="正在停止…";
    queue.abort();
    return;
  }
  if (!$("minCoverage").reportValidity()) return;
  const minCoverage=$("minCoverage").valueAsNumber;
  const rows = retry?.failed || [...document.querySelectorAll("#hits input:checked")].map(
    (e) => results[e.value],
  );
  if (!rows.length) {
    $("progress").textContent = "请先勾选日期";
    return;
  }
  const config=batchConfig();
  if(!retry && current && !canAppendDownloads(config) &&
    !confirm($("appendHint").textContent+"。继续取图并另建项目？")) return;
  if (!retry && pendingDownloads && !confirm("新取图成功后将替换本页待载入的 "+pendingDownloads.list.length+" 张影像。取消可先载入。继续取图？")) return;
  const ctrl = (queue = new AbortController()),
    list = [], failed=[],
    skipped = retry?.skipped || [], errors = [],
    progress = $("progress");
  const fields = [
    ...document.querySelectorAll("#dlg input,#dlg select,#all,#ok,#applyArea,#finish,#restoreGrid"),
  ];
  const enabledFields=fields.filter(e=>!e.disabled);
  enabledFields.forEach((e) => (e.disabled = true));
  const dlg=$("dlg"),toggle=$("dismiss");
  const collapse=()=>{
    const folded=dlg.classList.toggle("foldQueue");
    toggle.textContent=folded?"展开下载详情":"收起下载详情";
  };
  toggle.onclick=collapse;
  toggle.textContent="收起下载详情";
  dlg.preventExit=()=>{
    if(!ctrl.signal.aborted && confirm("停止取图并保留已完成结果？取消可继续下载，底部可收起详情。")) downloadRows();
    return true;
  };
  $("load").textContent = "停止";
  $("retryRows").hidden=$("finish").hidden = true;
  const budget = downloadBudget($("downloadSpeed").value, config.grid, config.width);
  let panBusy = 0;
  const panWaiters = [];
  async function withPanSlot(fn, signal) {
    if (panBusy >= 2) {
      await new Promise((resolve, reject) => {
        const entry = { resolve, reject };
        const onAbort = () => {
          const i = panWaiters.indexOf(entry);
          if (i >= 0) panWaiters.splice(i, 1);
          reject(signal.reason);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        entry.done = () => signal.removeEventListener("abort", onAbort);
        panWaiters.push(entry);
      });
    }
    panBusy++;
    try { return await fn(); }
    finally {
      panBusy--;
      const next = panWaiters.shift();
      if (next) { next.done(); next.resolve(); }
    }
  }
  const initial = Math.min(budget.requests, budget.requests <= 8 ? budget.requests : 12);
  if (rangeControl.cooldown <= Date.now()) rangeControl.setLimit(initial);
  else rangeControl.setLimit(Math.min(initial, rangeControl.limit));
  const priorSkipped=skipped.length;
  let cursor = 0, active = 0, cached = 0, networkDone = 0, frameLimit = Math.min(budget.frames, 4);
  let baseBytes = rangeControl.bytes, baseRetries = rangeControl.retries;
  let seenPressure = rangeControl.pressure, lastBytes = baseBytes, lastTime = performance.now();
  let previousRate = 0, speed = 0, stable = 0, lastWarning = "";
  const started = lastTime;
  function report() {
    if (!progress.isConnected) return;
    const seconds = (performance.now() - started) / 1000;
    const remaining = rows.length - list.length - errors.length - (skipped.length-priorSkipped);
    const eta = networkDone && seconds >= 3 ? downloadETA(seconds * remaining / networkDone) : "估算中";
    const wait = Math.max(0, Math.ceil((rangeControl.cooldown - Date.now()) / 1000));
    if(ctrl.signal.aborted){
      progress.textContent="正在停止 · 等待 "+active+" 个任务结束 · 已获取 "+list.length+" 张";
      return;
    }
    progress.textContent = "已处理 " + (list.length + errors.length + skipped.length-priorSkipped) + "/" + rows.length +
      " · 成功 " + list.length + " · 覆盖不足 " + skipped.length + " · 下载或处理失败 " + errors.length + " · 缓存 " + cached +
      " · 过境 " + active + "/" + frameLimit + " · Range " + rangeControl.busy + "/" + rangeControl.limit +
      " · " + (speed / 1048576).toFixed(2) + " MiB/s · 已接收 " +
      ((rangeControl.bytes - baseBytes) / 1048576).toFixed(1) + " MiB · 重试 " +
      (rangeControl.retries - baseRetries) + " · 预计 " + eta +
      (wait ? " · 限流冷却 " + wait + " 秒" : "") + (lastWarning ? " · " + lastWarning : "");
  }
  async function take(row) {
    const panWanted=config.autoPan&&panEligible(row);
    const key = JSON.stringify([
      ...(panWanted?["b8-v1"]:[]),
      ...(config.frameFormat === "png" ? ["png"] : []),
      ...(config.cloudMode === 'full' ? [] : [config.cloudMode]),
      config.grid,
      config.width,
      row.tiles.map((t) => t.id),
    ]);
    try {
      let frame =
        (current?.width === config.width &&
          (current.frameFormat || "jpeg") === config.frameFormat &&
          (current.cloudMode || 'full') === config.cloudMode &&
          JSON.stringify(current.grid) === JSON.stringify(config.grid) &&
          frames.find((f) => f.id === row.id && (!panEligible(row)||!!f.panPixels===panWanted))) ||
        memory.get(key) ||
        (await window.restoreFrame?.(key));
      ctrl.signal.throwIfAborted();
      if(panWanted&&!frame?.panPixels&&!frame?.panAttempted)frame=null;
      if (!frame) {
        if(panWanted){
          frame = await withPanSlot(async () => {
            const pan = await panDetail(row, config.grid, ctrl.signal);
            return mosaic({...row,minCoverage,pan}, config.grid, config.width, ctrl.signal, config.cloudMode, config.frameFormat);
          }, ctrl.signal);
          frame.panAttempted=true;
        }else{
          frame = await mosaic({...row,minCoverage,pan:null}, config.grid, config.width, ctrl.signal, config.cloudMode, config.frameFormat);
        }
        frame.key = key;
        await window.cacheFrame?.(frame);
        networkDone++;
      } else {
        if(Number.isFinite(frame.coverage) && frame.coverage<minCoverage)
          throw Error("有效覆盖 "+(Math.floor(frame.coverage*10)/10).toFixed(1)+"% 低于 "+minCoverage+"%");
        if(frame.temporary) await cacheFrame(frame);
        cached++;
      }
      await rememberMaskIndex(frame,row.tiles,ctrl.signal);
      ctrl.signal.throwIfAborted();
      rememberFrame(key,frame);
      list.push(frame);
    } catch (e) {
      if (ctrl.signal.aborted) return;
      const detail=row.date+" "+satelliteLabel(row)+" · "+e.message;
      if(e.message?.startsWith("有效覆盖 ")) skipped.push({row,detail});
      else { failed.push(row); errors.push(detail); }
    }
  }
  // A frame includes decoding and encoding; network slots are independent.
  // Adapt on completed bytes rather than assuming the provider's throughput.
  await new Promise(resolve => {
    let interval, wakeTimer;
    function pump() {
      const waitMs = rangeControl.cooldown - Date.now();
      if (!ctrl.signal.aborted && waitMs <= 0) {
        while (active < frameLimit && cursor < rows.length) {
          active++;
          take(rows[cursor++]).finally(() => { active--; pump(); });
        }
      } else if (!ctrl.signal.aborted && waitMs > 0 && cursor < rows.length) {
        clearTimeout(wakeTimer);
        wakeTimer = setTimeout(pump, waitMs + 20);
      }
      report();
      if (!active && (ctrl.signal.aborted || cursor >= rows.length)) {
        clearInterval(interval);
        clearTimeout(wakeTimer);
        ctrl.signal.removeEventListener("abort", pump);
        resolve();
      }
    }
    interval = setInterval(() => {
      const now = performance.now();
      speed = (rangeControl.bytes - lastBytes) * 1000 / Math.max(1, now - lastTime);
      lastBytes = rangeControl.bytes;
      lastTime = now;
      if (seenPressure !== rangeControl.pressure) {
        seenPressure = rangeControl.pressure;
        frameLimit = Math.max(1, Math.floor(frameLimit / 2));
        lastWarning = rangeControl.lastWarning;
        stable = 0;
        previousRate = 0;
      } else if (Date.now() >= rangeControl.cooldown && speed > 0 && cursor < rows.length) {
        stable++;
        if (stable >= 2) {
          // Increase only while throughput is not materially declining.
          if (!previousRate || speed >= previousRate * 0.85) {
            if (rangeControl.waiting.length || rangeControl.busy >= rangeControl.limit)
              rangeControl.setLimit(Math.min(budget.requests, rangeControl.limit + 2));
            frameLimit = Math.min(budget.frames, frameLimit + 1);
          }
          previousRate = speed;
          stable = 0;
        }
      }
      pump();
    }, 2000);
    ctrl.signal.addEventListener("abort", pump);
    pump();
  });
  rangeControl.setLimit(Math.min(8, rangeControl.limit));
  const original=retry?.original||rows;
  const unfinished=rows.filter(row=>!list.some(f=>f.id===row.id)&&!failed.includes(row)&&!skipped.some(s=>s.row===row));
  if(retry) list.push(...retry.previous);
  const order = new Map(original.map((row, i) => [row.id, i]));
  list.sort((a, b) => order.get(a.id) - order.get(b.id));
  queue = null;
  dlg.preventExit=null;
  dlg.classList.remove("foldQueue");
  if (!progress.isConnected) return;
  enabledFields.forEach((e) => (e.disabled = false));
  toggle.onclick=closeDlg;
  toggle.textContent="关闭";
  $("load").disabled=false;
  $("load").textContent = "取图";
  progress.textContent =
    "已获取（含缓存）" +
    list.length +
    " 张 · 覆盖不足跳过 "+skipped.length+" 张 · 下载或处理失败 " +
    errors.length +
    " 张" + (ctrl.signal.aborted ? "（已停止 · 未处理 "+unfinished.length+" 张）" : "") +
    " · 已持久化 "+list.filter(f=>!f.temporary).length+" · 仅本次会话 "+list.filter(f=>f.temporary).length+" · 缓存 " + cached + " · 已接收 " + ((rangeControl.bytes - baseBytes) / 1048576).toFixed(1) +
    " MiB · 重试 " + (rangeControl.retries - baseRetries) + " 次。" +
    (config.autoPan&&list.some(panEligible)?" B8 融合 "+list.filter(f=>f.panPixels).length+" 张（可能局部）。"+
      [...new Set(list.filter(f=>f.panNote).map(f=>f.panNote))].map(note=>"回退原彩色："+note+"。").join(""):"")+
    (lastWarning ? lastWarning + "。" : "") + errors.join("；") +
    (skipped.length ? " 覆盖不足可调低门槛后重新取图。"+skipped.map(s=>s.detail).join("；") : "");
  failed.push(...unfinished);
  if(failed.length){
    $("retryRows").hidden=false;
    $("retryRows").textContent=(unfinished.length?"继续未完成及失败 ":"仅重试失败 ")+failed.length+" 张";
    $("retryRows").onclick=()=>downloadRows({failed,previous:list,original,skipped});
  }
  if (list.length) pendingDownloads = {list, config, skippedExisting:document.querySelectorAll("#hits input:disabled").length};
  renderPendingDownloads();
}

// Retain only the latest successful batch across dialog rebuilds in this tab.
let pendingDownloads = null;
function renderPendingDownloads() {
  if (!pendingDownloads) return;
  const {list,config,skippedExisting} = pendingDownloads;
  const dlg=$("dlg"), mode=$("loadMode"), finish=$("finish");
  const compatible=!!canAppendDownloads(config);
  $("applyArea").hidden=true;
  $("ok").classList.remove("pri");
  $("dismiss").textContent="关闭";
  mode.hidden=!current;
  mode.options[0].disabled=!compatible;
  mode.value=compatible?"append":"replace";
  finish.hidden=false;
  finish.textContent="载入已下载影像（"+list.length+" 张）";
  const grid=config.grid;
  const description=(areaTitle(config) || places[areaPreset(config)]?.[0] || "自定义区域")+" · "+grid.w/1000+" × "+grid.h/1000+" km · "+config.width+" px";
  const note=$("taskNote");
  note.hidden=false;
  note.textContent="待载入："+description+(current && !compatible?" · 范围或处理设置不同，仅可新建项目":"");
  const guard=()=>{
    if (confirm(description+"，共 "+list.length+" 张。现在载入？取消将关闭窗口，待载入结果仅保留到刷新本页或被新批次替换。")){
      finish.click();
      return true;
    }
    return false;
  };
  dlg.preventExit=guard;
  finish.onclick=async()=>{
    const append=mode.value==="append";
    const task=dialogTask({locked:true,freeze:true});
    dlg.preventExit=()=>true;
    const before=frames.length;
    let saved;
    try { saved=await openDownloads(list.slice(), {...config}, append); }
    catch(error){
      task.finish(error.message,null,true);
      dlg.preventExit=guard;
      return;
    }
    pendingDownloads=null;
    draft={...current};
    task.finish("");
    dlg.close("loaded");
    say((append?"新增 "+(frames.length-before)+" 张 · 跳过重复 "+(skippedExisting+list.length-frames.length+before)+" 张 · 共 ":"已载入 ")+frames.length+" 张影像"+(saved?"":" · 未完整保存，请立即导出项目"));
  };
}
