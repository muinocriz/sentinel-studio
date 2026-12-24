const photos = [
  "assets/S2B_MSIL2A_20250414T031519_N0511_R118.jpg",
  "assets/S2C_MSIL2A_20250419T031601_N0511_R118.jpg",
  "assets/S2C_MSIL2A_20250429T031601_N0511_R118.jpg",
];
const $ = (id) => document.getElementById(id),
  escapeHTML = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
  isLowMemoryDevice = () => {
    const m = Number(navigator.deviceMemory);
    return Number.isFinite(m) && m > 0 ? m <= 4 : /Mobi|iPad|iPhone|Android/i.test(navigator.userAgent || "");
  },
  days = [14, 19, 29],
  date = (i) => frames[i]?.date ?? "",
  modes = ["影像预览", "双图对比", "拼图模式", "延时视频"],
  ids = [0, 1, 2],
  fav = new Set(),
  off = new Set(),
  active = () => ids.filter((i) => !off.has(i)),
  stat = (k, v) =>
    '<div class="stat"><span>' + k + "</span><b>" + v + "</b></div>";
const lazyAssets = new Map();
function loadScript(src, globalName, label = src) {
  if (globalName && globalThis[globalName]) return Promise.resolve(globalThis[globalName]);
  if (!lazyAssets.has(src)) {
    lazyAssets.set(src, new Promise((ok, no) => {
      const tag = document.createElement("script");
      tag.src = src;
      tag.onload = () => ok(globalName ? globalThis[globalName] : true);
      tag.onerror = () => {
        tag.remove();
        lazyAssets.delete(src);
        no(Error(label + "加载失败"));
      };
      document.head.append(tag);
    }));
  }
  return lazyAssets.get(src);
}
function loadStyle(href, label = href) {
  if (!lazyAssets.has(href)) {
    lazyAssets.set(href, new Promise((ok, no) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      link.onload = () => ok(true);
      link.onerror = () => {
        link.remove();
        lazyAssets.delete(href);
        no(Error(label + "样式加载失败"));
      };
      document.head.append(link);
    }));
  }
  return lazyAssets.get(href);
}
const ensureLeaflet = () => Promise.all([
  loadStyle("./vendor/leaflet.css", "地图"),
  loadScript("./vendor/leaflet.js", "L", "地图库"),
]);
const ensureGeoTIFF = () => loadScript("./vendor/geotiff.js", "GeoTIFF", "GeoTIFF 解码库");
const ensureFflate = () => loadScript("./vendor/fflate.js", "fflate", "压缩库");
let now = 0,
  mode = 0,
  filter = 0,
  zoom = 1,
  timer,
  delay = 900,
  toastTimer,
  cut = 50,
  local = false;
function say(s,critical=/失败|未恢复|未写入|丢失|未完整保存|空间不足|无法保存/.test(s)){
  const toast=$("toast"),warning=$("warningText"),info=$("toastText");
  toast.hidden=false;
  clearTimeout(toastTimer);
  if(critical){
    info.textContent="";
    warning.textContent=[...new Set([...warning.textContent.split("\n").filter(Boolean),s])].join("\n");
    $("dismissWarning").hidden=false;
    return;
  }
  info.textContent=s;
  toastTimer=setTimeout(()=>{
    info.textContent="";
    toast.hidden=!warning.textContent;
  },s.length>26?6500:3200);
}
function clearWarnings(){
  $("warningText").textContent="";
  $("dismissWarning").hidden=true;
  $("toast").hidden=!$("toastText").textContent;
}
function keyboardPick(i){
  pick(i);
  $("pick-"+i)?.focus({preventScroll:true});
}
function grid() {
  $("gr").textContent = $("cards").classList.toggle("grid")
    ? "☰ 列表"
    : "▦ 网格";
}
function buttons(items, n, fn) {
  return items
    .map(
      (s, i) =>
        '<button class="' +
        (i === n ? "on" : "") +
        '" onclick="' +
        fn +
        "(" +
        i +
        ')">' +
        s +
        "</button>",
    )
    .join("");
}
function fil(n) {
  filter = n;
  draw();
}
const THUMB_BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const thumbUrls = new Map();
const thumbPending = new Map();
const thumbQueue = [];
let thumbSession = 0, thumbActive = 0, thumbObserver = null;
function clearThumbnails() {
  thumbSession++;
  thumbQueue.length = 0;
  thumbPending.clear();
  if (thumbObserver) thumbObserver.disconnect();
  for (const u of thumbUrls.values()) URL.revokeObjectURL(u);
  thumbUrls.clear();
}
function thumbAttr(i) {
  const f = frames[i];
  if (!f?.blob || typeof IntersectionObserver === "undefined" || (f.w && f.h && Math.max(f.w, f.h) <= 240)) {
    return 'src="' + escapeHTML(photos[i]) + '"';
  }
  const cached = thumbUrls.get(f.blob);
  if (cached) return 'src="' + escapeHTML(cached) + '"';
  return 'src="' + THUMB_BLANK + '" data-thumb="' + i + '"';
}
function pumpThumbQueue() {
  while (thumbActive < 4 && thumbQueue.length) {
    const { i, blob, session } = thumbQueue.shift();
    if (session !== thumbSession || thumbUrls.has(blob)) {
      thumbPending.delete(blob);
      continue;
    }
    thumbActive++;
    (async () => {
      const f = frames[i];
      let url = photos[i], bitmap = null, canvas = null;
      try {
        const maxSide = 180;
        const k = f?.w && f?.h ? Math.min(1, maxSide / Math.max(f.w, f.h)) : 1;
        const opts = f?.w && f?.h
          ? { resizeWidth: Math.max(1, Math.round(f.w * k)), resizeHeight: Math.max(1, Math.round(f.h * k)), resizeQuality: "medium" }
          : { resizeWidth: maxSide, resizeQuality: "medium" };
        bitmap = await createImageBitmap(blob, opts);
        if (session !== thumbSession) return;
        const w = bitmap.width, h = bitmap.height;
        if (typeof OffscreenCanvas !== "undefined") {
          const oc = new OffscreenCanvas(w, h);
          oc.getContext("2d").drawImage(bitmap, 0, 0, w, h);
          const small = await oc.convertToBlob({ type: "image/jpeg", quality: 0.78 });
          if (session !== thumbSession) return;
          url = URL.createObjectURL(small);
        } else {
          canvas = document.createElement("canvas");
          canvas.width = w; canvas.height = h;
          canvas.getContext("2d").drawImage(bitmap, 0, 0, w, h);
          const small = await new Promise((ok, no) => canvas.toBlob(b => b ? ok(b) : no(Error()), "image/jpeg", 0.78));
          if (session !== thumbSession) return;
          url = URL.createObjectURL(small);
        }
        thumbUrls.set(blob, url);
      } catch {
        url = photos[i];
      } finally {
        bitmap?.close();
        if (canvas) canvas.width = 0;
        thumbPending.delete(blob);
        thumbActive--;
      }
      if (session !== thumbSession) {
        if (url && url !== photos[i] && url.startsWith("blob:")) URL.revokeObjectURL(url);
        return;
      }
      for (const el of document.querySelectorAll('img[data-thumb="' + i + '"]')) {
        el.src = url;
        el.removeAttribute("data-thumb");
      }
    })().finally(pumpThumbQueue);
  }
}
function observeThumbs(root) {
  if (!root || typeof IntersectionObserver === "undefined") return;
  if (!thumbObserver) {
    thumbObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const img = entry.target;
        thumbObserver.unobserve(img);
        const i = Number(img.dataset.thumb);
        const f = frames[i];
        if (!f?.blob) {
          if (photos[i]) img.src = photos[i];
          img.removeAttribute("data-thumb");
          continue;
        }
        const cached = thumbUrls.get(f.blob);
        if (cached) {
          img.src = cached;
          img.removeAttribute("data-thumb");
          continue;
        }
        if (!thumbPending.has(f.blob)) {
          thumbPending.set(f.blob, true);
          thumbQueue.push({ i, blob: f.blob, session: thumbSession });
        }
      }
      pumpThumbQueue();
    }, { rootMargin: "300px 120px" });
  }
  for (const img of root.querySelectorAll("img[data-thumb]")) {
    const i = Number(img.dataset.thumb);
    const cached = frames[i]?.blob && thumbUrls.get(frames[i].blob);
    if (cached) {
      img.src = cached;
      img.removeAttribute("data-thumb");
    } else {
      thumbObserver.observe(img);
    }
  }
}
function renderList() {
  $("filter").innerHTML = buttons(["全部", "收藏", "已排除"], filter, "fil");
  $("modes").innerHTML = buttons(modes, mode, "change");
  $("count").textContent = active().length + "/" + ids.length;
  const cards = $("cards");
  cards.innerHTML =
    visibleFrames()
      .map(
        (i) =>
          `<div data-frame="${i}" draggable="${mode===2&&!off.has(i)}" ondragstart="if(mode===2)event.dataTransfer.setData('application/x-studio-cell','frame:${i}')" class="tile ${i === now ? "sel" : ""} ${off.has(i) ? "dim" : ""}" onclick="pick(${i})"><button type="button" class="pickFrame" id="pick-${i}" aria-label="查看 ${escapeHTML(date(i))} 第 ${i+1} 张影像" aria-pressed="${i===now}" onclick="event.stopPropagation();keyboardPick(${i})">${AI.thumbnail(i)}</button><div><time>${escapeHTML(date(i))}</time><small>${escapeHTML(satelliteLabel(frames[i]))} · ${frames[i].trash ? "回收站" : off.has(i) ? "已排除" : frames[i].locked ? "已锁定" : frames[i].cloud == null ? "真彩色" : frames[i].cloud.toFixed(1) + "% 云"}${frames[i].coverage < 98 && Number.isFinite(frames[i].coverage) ? " · "+(frames[i].coverage<90?"明显缺失":"轻度缺失")+" "+Math.floor(frames[i].coverage*10)/10+"% 覆盖":""}</small>${AI.badge(i)}</div><span class="sp"></span><button class="flat ${fav.has(i) ? "gold" : ""}" aria-pressed="${fav.has(i)}" aria-label="收藏 ${escapeHTML(date(i))}" onclick="event.stopPropagation();star(${i})">${fav.has(i) ? "★" : "☆"}</button></div>`,
      )
      .join("") || "<small>当前筛选下没有影像</small>";
  observeThumbs(cards);
}
function renderInfo() {
  $("rt").textContent = mode ? modes[mode] : "当前影像";
  $("info").innerHTML =
    '<div class="gap">' +
    (mode === 0
      ? stat("拍摄日期", escapeHTML(date(now))) +
        stat("卫星", escapeHTML(satelliteLabel(frames[now]))) +
        stat("源图幅", escapeHTML(isLand(frames[now])&&frames[now].itemIds ? frames[now].itemIds.map(id=>id.split("_")[2]).join(" + ") : frames[now].tiles)) +
        (frames[now].cloudMode === "catalog"
          ? stat("图幅最大云量", Number.isFinite(frames[now].catalogCloud)
              ? frames[now].catalogCloud.toFixed(1) + "%" : "未知")
          : "") +
        stat(
          frames[now].cloudMode === "fast" ? "区域云 / 云影（快速）" : "区域云 / 云影",
          frames[now].cloud == null
            ? "未知"
            : frames[now].cloud.toFixed(1) +
                "% / " +
                frames[now].shadow.toFixed(1) +
                "%",
        )
      : mode === 1
        ? selectionPanel()
        : mode === 2
          ? selectionPanel()
          : stat("播放帧数", active().length) +
            stat(
              "预览速度",
              '<select onchange="speed(+this.value)">' +
                [1500, 900, 500, 250]
                  .map(
                    (v) =>
                      `<option value="${v}" ${v === delay ? "selected" : ""}>${v / 1000} 秒 / 张</option>`,
                  )
                  .join("") +
                "</select>",
            ) +
            '<button class="full" onclick="toggle()">' +
            (timer ? "暂停" : "循环预览") +
            "</button>") +
    "</div>";
}
function renderActions() {
  $("actions").innerHTML =
    `<div class="line"><button style="flex:1" onclick="star(now)">${fav.has(now) ? "★ 已收藏" : "☆ 收藏"}</button><button style="flex:1" onclick="exclude()">${off.has(now) ? "恢复此帧" : "排除此帧"}</button></div>`;
}
function syncSelection(prevNow) {
  if (prevNow !== undefined && prevNow !== now) {
    const oldBtn = $("pick-" + prevNow);
    if (oldBtn) {
      oldBtn.setAttribute("aria-pressed", "false");
      oldBtn.parentElement?.classList.remove("sel");
    }
  }
  const newBtn = $("pick-" + now);
  if (newBtn) {
    newBtn.setAttribute("aria-pressed", "true");
    newBtn.parentElement?.classList.add("sel");
  }
  $("day").textContent = date(now);
  $("scrub").value = now;
  $("status").textContent = off.has(now) ? "已排除" : "已选用";
  renderActions();
  $("play").innerText = timer ? "Ⅱ" : "▶";
}
function draw() {
  window.scheduleSave?.();
  renderList();
  syncSelection();
  renderInfo();
  paint();
}
const mainView=imageViewport($("view"),()=>$("map"),$("compass"),(percent,angle)=>{
  zoom=percent/100;
  AI.detail($("map"),zoom);
  $("chip").textContent=percent+"% · "+angle+"°"+($("chip").dataset.ai || "");
},()=>mode===0);
function resetView(){
  mainView.reset();
  zoom=1;
}
function updateChipAI(visible) {
  const enhanced = visible.flatMap(i => AI.layers(i));
  const aiSuffix = enhanced.length ? ' · AI ' + (enhanced.every(v => v.full) ? '整帧' : enhanced.every(v => !v.full) ? '局部' : '混合') : '';
  const chip = $("chip");
  chip.dataset.ai = aiSuffix;
  chip.textContent = (zoom === 1
    ? ["RGB · 预览", "WIPE · 预览", "拼图 · 预览", "PLAY · 预览"][mode]
    : Math.round(zoom * 100) + "%") + aiSuffix;
}
function swapStageFrame(prevNow) {
  const m = $("map");
  if (!m || (mode !== 0 && mode !== 3)) return false;
  const oldLayer = m.querySelector(".aiLayer");
  if (!oldLayer) return false;
  const prevF = frames[prevNow], curF = frames[now];
  if (!curF || (prevF && Math.abs(prevF.w / prevF.h - curF.w / curF.h) > 1e-4)) return false;
  if (Boolean(m.querySelector(".safe")) !== $("guides").checked) return false;
  if (Boolean(m.querySelector(".crop")) !== local) return false;
  updateBalanceButton();
  oldLayer.querySelectorAll("canvas").forEach(c => { c.width = 0; });
  const tpl = document.createElement("template");
  tpl.innerHTML = AI.source(now);
  oldLayer.replaceWith(tpl.content.firstElementChild);
  updateChipAI([now]);
  AI.detail(m, zoom);
  return true;
}
let playbackPrefetchImg = null;
function prefetchStageFrame(i) {
  if (i === undefined || !photos[i]) return;
  if (!playbackPrefetchImg) playbackPrefetchImg = new Image();
  playbackPrefetchImg.src = photos[i];
}
function paint() {
  updateBalanceButton();
  $("view").querySelectorAll("canvas").forEach(c => { c.width = 0; });
  $("view").classList.toggle("interactiveView",mode===0);
  $("compass").disabled=mode!==0;
  if(mode!==0) $("compass").firstElementChild.style.transform="";
  let a = mode === 1 ? pair() : active(),
    src = (i) => AI.source(i),
    img = src(now);
  if (mode === 1)
    img =
      a.length < 2
        ? '<div class="empty">至少需要两张入选影像</div>'
        : src(a.at(-1)) +
          AI.source(a[0],true) +
          `<div class="labels"><b>${date(a[0])}</b><b>${date(a.at(-1))}</b></div><div class="divider" id="edge" style="left:${cut}%"><b>‹ ›</b></div><input class="compare" aria-label="卷帘分界" type="range" min="0" max="100" value="${cut}" oninput="slide(this.value)">`;
  if (mode === 2) img=gridPreview(src);
  if (mode === 3 && !a.length) img = '<div class="empty">请先恢复影像</div>';
  $("view").innerHTML =
    '<div class="map" id="map">' +
    img +
    ($("guides").checked ? '<div class="safe"></div>' : "") +
    (local ? '<div class="crop"><b>局部示意</b></div>' : "") +
    "</div>";
  const visible=mode===1?a:mode===2?collageIndices():[now];
  updateChipAI(visible);
  fit();
  framing.mount();
  studioOSM.mount();
  rangeTools.mount();
  distanceTool.mount();
}
function fit() {
  let v = $("view"),
    m = $("map");
  if (!m) return;
  let ratio = frames[now].w / frames[now].h;
  if(mode===2 && m.querySelector(".quarters")){
    const c=collage(), {cols,rows}=collageGrid(), [x,y,w,h]=framing.box();
    const edge=c.outer?2:0;
    const width=frames[now].w*w*cols+(cols-1+edge)*c.width;
    const height=frames[now].h*h*rows+(rows-1+edge)*c.width;
    ratio=width/height;
    const gap=c.width*Math.min(v.clientWidth/width,v.clientHeight/height);
    Object.assign(m.querySelector(".quarters").style,{background:c.color,gap:gap+"px",padding:(c.outer?gap:0)+"px"});
    for(const layer of m.querySelectorAll(".aiLayer")){
      Object.assign(layer.style,{left:-100*x/w+"%",top:-100*y/h+"%",width:100/w+"%",height:100/h+"%"});
    }
  }
  let h = Math.min(v.clientHeight, v.clientWidth / ratio);
  m.style.height = h + "px";
  m.style.width = h * ratio + "px";
  if(mode===0) return mainView.render();
  AI.detail(m,zoom);
  m.style.transform = "scale(" + zoom + ")";
}
let resizeRaf = 0;
window.addEventListener("resize", () => {
  if (resizeRaf) return;
  resizeRaf = requestAnimationFrame(() => { resizeRaf = 0; fit(); });
}, { passive: true });
function slide(x) {
  window.scheduleSave?.();
  cut = x = Math.min(100, Math.max(0, Math.round(+x)));
  if ($("wipeNumber")) $("wipeNumber").value = x;
  document.querySelector("#map .compare").value = x;
  $("edge").style.left = x + "%";
  $("left").style.clipPath = "inset(0 " + (100 - x) + "% 0 0)";
}
function zoomBy(n) {
  if(mode===0){
    if(!n) return mainView.reset();
    const focus=AI.layers(now).at(-1);
    if(zoom===1 && n>0 && focus && !focus.full){
      const [x,y,w,h]=focus.box;
      return mainView.scale(1+n,{x:(x+w/2-.5)*$('map').offsetWidth,y:(y+h/2-.5)*$('map').offsetHeight});
    }
    return mainView.scale(n>0?1.25:.8);
  }
  zoom = n ? Math.max(1, Math.min(3, zoom + n)) : 1;
  paint();
}
function stop() {
  clearInterval(timer);
  timer = null;
}
function change(i) {
  stop();
  mode = i;
  resetView();
  if (i === 3 && off.has(now)) now = active()[0] ?? now;
  draw();
}
function pick(i) {
  const wasPlaying = !!timer;
  stop();
  const prevNow = now, prevMode = mode;
  now = i;
  if (mode === 2 && !off.has(i)) editGrid("place",i,false);
  if (mode === 1 || off.has(i)) mode = 0;
  if (prevMode === mode && !wasPlaying && mode !== 2) {
    window.scheduleSave?.();
    syncSelection(prevNow);
    renderInfo();
    if (!swapStageFrame(prevNow)) paint();
    return;
  }
  if (prevMode === mode && !wasPlaying && mode === 2) {
    window.scheduleSave?.();
    syncSelection(prevNow);
    renderInfo();
    paint();
    return;
  }
  draw();
}
function star(i) {
  fav.has(i) ? fav.delete(i) : fav.add(i);
  window.scheduleSave?.();
  if (filter === 1) {
    renderList();
    syncSelection();
    return;
  }
  const tile = $("pick-" + i)?.parentElement;
  const btn = tile?.querySelector("button.flat");
  if (btn) {
    const on = fav.has(i);
    btn.classList.toggle("gold", on);
    btn.setAttribute("aria-pressed", String(on));
    btn.textContent = on ? "★" : "☆";
  }
  if (i === now) renderActions();
}
function exclude() {
  stop();
  if(!decide([now], off.has(now) ? "keep" : "off")) return;
  mode = 0;
  draw();
  say(off.has(now) ? "已从作品排除，原图仍保留" : "影像已恢复");
}
function visibleFrames(){
  return ids.filter(i=>filter===2 ? off.has(i) : !frames[i].trash && (!filter || fav.has(i)));
}
function step(n) {
  const a=visibleFrames();
  if(!a.length) return say("当前筛选没有影像");
  stop();
  const pos=a.indexOf(now);
  pick(pos<0 ? (n>0?a[0]:a.at(-1)) : a[(pos+n+a.length)%a.length]);
}
function speed(n) {
  delay = n;
  window.scheduleSave?.();
  if (timer) {
    stop();
    toggle();
  }
}
function toggle() {
  if (timer) {
    stop();
    draw();
    return;
  }
  let a = active();
  if (a.length < 2) return say("至少需要两张入选影像");
  mode = 3;
  if (!a.includes(now)) now = a[0];
  timer = setInterval(() => {
    const list = active();
    if (list.length < 2) {
      stop();
      draw();
      return;
    }
    const prevNow = now;
    const nextPos = (list.indexOf(now) + 1) % list.length;
    now = list[nextPos];
    syncSelection(prevNow);
    if (!swapStageFrame(prevNow)) paint();
    prefetchStageFrame(list[(nextPos + 1) % list.length]);
  }, delay);
  draw();
  prefetchStageFrame(a[(a.indexOf(now) + 1) % a.length]);
}
function modal(title, html, ok, action) {
  const wasPlaying = !!timer;
  stop();
  if (wasPlaying) draw();
  $("dlg").innerHTML =
    '<div class="line"><h2>' +
    escapeHTML(title) +
    '</h2><button class="flat" onclick="closeDlg()">关闭 ×</button></div>' +
    html +
    '<footer><span id="taskNote" role="status" hidden></span><button id="dismiss" onclick="closeDlg()">取消</button><button class="pri" id="ok">' +
    escapeHTML(ok) +
    '</button><button hidden class="pri" id="done" onclick="closeDlg()">完成</button></footer>';
  const primary=$("ok"), done=$("done"), status=$("taskNote");
  // Edited export options describe the next output, not the last download.
  $("dlg").querySelectorAll("input,select,textarea").forEach(field=>{
    field.addEventListener("input",()=>{
      if(done.hidden || !$("format") && !$("encoding")) return;
      status.hidden=done.hidden=true;
      $("dismiss").hidden=false;
      primary.textContent=ok;
      primary.classList.add("pri");
    });
  });
  primary.onclick = action;
  $("dlg").showModal();
}
// Scope asynchronous feedback to the dialog that started the operation.
function dialogTask({locked=false, freeze=false}={}) {
  const dlg=$("dlg"), ok=$("ok"), back=$("dismiss"), done=$("done"), note=$("taskNote");
  const x=dlg.querySelector(".line button"), label=ok.textContent;
  const active=()=>dlg.open && ok.isConnected;
  const fields=freeze ? [...dlg.querySelectorAll("input,select,textarea,button")].filter(
    el=>!el.disabled && el!==back && el!==x && el!==done) : [];
  const block=e=>e.preventDefault();
  if(locked) dlg.addEventListener("cancel",block);
  else dlg.preventExit=()=>!confirm("停止当前任务并关闭？已完成的处理结果会保留，未完成的部分需要重新执行。");
  fields.forEach(el=>el.disabled=true);
  x.disabled=locked;
  done.hidden=true;
  back.hidden=locked;
  back.textContent="停止任务";
  ok.classList.add("pri");
  ok.disabled=true;
  ok.textContent="处理中…";
  note.hidden=true;
  function finish(message,repeat,warning=false) {
    dlg.removeEventListener("cancel",block);
    fields.forEach(el=>el.disabled=false);
    if(!active()) return;
    dlg.preventExit=null;
    x.disabled=ok.disabled=false;
    note.hidden=!message;
    note.textContent=message;
    note.classList.toggle("attention",warning);
    back.hidden=!!repeat;
    back.textContent="关闭";
    ok.classList.toggle("pri",!repeat);
    ok.textContent=repeat || label;
    done.hidden=!repeat;
    if(repeat) done.focus({preventScroll:true});
  }
  return { active, finish, fail(error) {
    finish(error.message || String(error),null,true);
    ok.textContent="重试";
  }};
}
function closeDlg() {
  if($("dlg").preventExit?.()) return;
  $("dlg").close();
}
$("dlg").addEventListener("cancel",e=>{
  if($("dlg").preventExit?.()) e.preventDefault();
});
$("dlg").onclose = () => {
  $("dlg").preventExit=null;
  local = false;
  paint();
};
// Project IDs 1–5 are retired. Never reuse them for another location.
const places = {
  0: ["太原", 112.53, 37.835],
  6: ["大同", 113.3, 40.0833],
  7: ["阳泉", 113.58, 37.86],
  8: ["长治", 113.11, 36.19],
  9: ["晋城", 112.85, 35.5],
  10: ["朔州", 112.43, 39.33],
  11: ["晋中", 112.74, 37.69],
  12: ["运城", 111.0, 35.03],
  13: ["忻州", 112.73, 38.42],
  14: ["临汾", 111.52, 36.08],
  15: ["吕梁", 111.13, 37.52],
};
document.onkeydown = (e) => {
  if(e.defaultPrevented || e.isComposing || $("dlg").open ||
    e.target.isContentEditable || e.target.closest?.("input,select,textarea,[role=textbox]")) return;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z") {
    e.preventDefault();
    undo();
    return;
  }
  if (
    $("dlg").open ||
    /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) ||
    e.ctrlKey ||
    e.metaKey || e.altKey
  )
    return;
  if (e.key === "ArrowLeft") step(-1);
  if (e.key === "ArrowRight") step(1);
  if (!e.repeat && e.key.toLowerCase() === "d") exclude();
  if (e.key === "Delete" && !e.repeat && decide([now], "trash")) say("已移入回收站，可撤销");
  if (e.key === " " && e.target.tagName !== "BUTTON") {
    e.preventDefault();
    star(now);
  }
};
