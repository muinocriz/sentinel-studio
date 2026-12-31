// Capture the title, project and local time once, before rendering or encoding.
function workExportStem() {
  // Keep the displayed title intact. Leave room for timestamps and archive suffixes.
  const title = Array.from(($("headline")?.value || "").normalize("NFC")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").trim())
    .slice(0, 76).join("").replace(/[.\s]+$/, "");
  const localOnly = !current?.grid && frames[0]?.id?.startsWith("LOC_");
  const region = localOnly ? "自定义" : (places[areaPreset(current ?? { city: 0 })]?.[0] || "自定义");
  const time = new Date();
  const two = n => String(n).padStart(2, "0");
  const day = time.getFullYear() + two(time.getMonth() + 1) + two(time.getDate());
  const clock = two(time.getHours()) + two(time.getMinutes()) + two(time.getSeconds());
  return [title || region, day, clock].join("-");
}

let exportFontPromise, exportFontFallback = false;
function prepareExportFont(forceRetry = false) {
  const status = $("fontState");
  if (forceRetry) exportFontFallback = false;
  if (exportFontFallback) {
    if (status) status.textContent = "已使用系统字体（离线或字体源不可达）";
    return Promise.resolve(false);
  }
  if (!exportFontPromise) {
    const file = "Variable/WOFF2/TTF/Subset/SourceHanSansCN-VF.ttf.woff2";
    const urls = ["https://cdn.jsdelivr.net/gh/adobe-fonts/source-han-sans@2.005R/", "https://raw.githubusercontent.com/adobe-fonts/source-han-sans/release/"];
    const face = new FontFace("StudioHan", urls.map(base => 'url("'+base+file+'")').join(", "), {weight:"100 900"});
    let timer;
    exportFontPromise = Promise.race([
      face.load().then(font => { document.fonts.add(font); return true; }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(Error("字体加载超时")), 8000); })
    ]).finally(() => clearTimeout(timer)).catch(err => {
      exportFontPromise = null;
      throw err;
    });
  }
  if (status) status.textContent = "正在加载思源黑体…";
  return exportFontPromise.then(() => {
    if(status) status.textContent = "思源黑体已加载 · 中英数";
    return true;
  }, () => {
    exportFontFallback = true;
    if(status) status.textContent = "思源黑体加载失败，已使用系统字体继续导出";
    return false;
  });
}
const seasons = ["春", "夏", "秋", "冬"];
let design = {};
function pair() {
  const a = active();
  if (a.length < 2) return [];
  const x = a.includes(design.left) ? design.left : a[0];
  return [
    x,
    a.includes(design.right) && design.right !== x
      ? design.right
      : a.filter((i) => i !== x).at(-1),
  ];
}
function seasonIndex(i) {
  return Math.floor((Number(date(i).slice(5, 7)) % 12) / 3 + 3) % 4;
}
function frameYear(i) {
  return date(i).slice(0, 4);
}
function seasonBase() {
  return /^\d{4}$/.test(design.seasonBase) ? String(design.seasonBase) : frameYear(now);
}
function seasonOptions(i, year) {
  return active()
    .filter(j => seasonIndex(j) === i && (!year || frameYear(j) === year))
    .sort((x, y) => (frames[x].cloud ?? 101) - (frames[y].cloud ?? 101));
}
function legacyQuarters() {
  const base = seasonBase();
  return seasons.map((name, i) => {
    const chosen = design[name];
    const pool = seasonOptions(i);
    if (pool.includes(chosen) && (design.seasonBase || frameYear(chosen) === base))
      return chosen;
    return pool.find(j => frameYear(j) === base);
  });
}
// Persist stable frame IDs so append, merge and reordering preserve cell assignments.
const collageHistory = new WeakMap();
function collage(){
  const stored=design.collage;
  if(stored && collageHistory.has(stored)) return stored;
  const legacy=design.seasonBase || seasons.some(k=>Number.isInteger(design[k]));
  const initial=legacy?legacyQuarters():active().slice(0,4);
  const ids=Array.isArray(stored?.cells)?stored.cells:initial.map(i=>frames[i]?.id);
  const c=design.collage={
    cells:Array.from({length:16},(_,i)=>ids[i]??null),
    template:["square","row","column","nine","sixteen"].includes(stored?.template)?stored.template:"square",
    count:Number.isInteger(stored?.count)?Math.max(2,Math.min(11,stored.count)):4,
    color:/^#[a-f0-9]{6}$/i.test(String(stored?.color))?String(stored.color):"#ffffff",
    width:Number.isInteger(stored?.width)?Math.max(0,Math.min(32,stored.width)):6,
    outer:stored?.outer!==false, dates:stored?.dates!==false, full:stored?.full===true
  };
  collageHistory.set(c,{pos:0,undo:[]});
  return c;
}
function collageGrid(){
  const c=collage();
  const [cols,rows]={square:[2,2],row:[c.count,1],column:[1,c.count],nine:[3,3],sixteen:[4,4]}[c.template];
  return {cols,rows,n:cols*rows};
}
function collageIndices(){
  const byId=new Map(active().map(i=>[frames[i].id,i]));
  return collage().cells.slice(0,collageGrid().n).map(id=>byId.get(id));
}
function editGrid(action,value,refresh=true){
  const c=collage(), state=collageHistory.get(c), {n}=collageGrid(), p=state.pos;
  const used=collageIndices();
  if(action==="undo"){
    const last=state.undo.pop();
    if(last){Object.assign(c,last.c);state.pos=last.pos}
  }else if(action==="focus"){
    state.pos=value;
  }else{
    if(["place","swap","sort","fill","template","count"].includes(action)){
      state.undo.push({c:{cells:c.cells.slice(),template:c.template,count:c.count},pos:p});
      if(state.undo.length>32)state.undo.shift();
    }
    switch(action){
      case "template": c.count=Math.min(11,n);c.template=value;break;
      case "count": c.count=Math.min(11,Math.max(2,n+value));break;
      case "place":
        c.cells[p]=frames[value]?.id??null;
        if(value!==null){
          const empty=collageIndices().indexOf(undefined);
          if(empty>=0)state.pos=empty;
        }
        break;
      case "swap":
        [c.cells[p],c.cells[value]]=[c.cells[value],c.cells[p]];
        state.pos=value;break;
      case "sort":{
        const filled=used.filter(i=>i!==undefined).sort((a,b)=>date(a).localeCompare(date(b)));
        c.cells.splice(0,n,...filled.map(i=>frames[i]?.id??null),...Array(n-filled.length).fill(null));
        break;
      }
      case "fill":{
        const pool=active().filter(i=>!used.includes(i));
        used.forEach((i,k)=>{if(i===undefined&&pool.length)c.cells[k]=frames[pool.shift()].id});
        if(collageIndices().includes(undefined))say("入选影像不足，可手动重复选用同一张");
        break;
      }
      case "reset": Object.assign(c,{width:6,color:"#ffffff",outer:true,dates:true});break;
      default: c[action]=value;
    }
  }
  state.pos=Math.min(state.pos,collageGrid().n-1);
  if(refresh){
    if(action==="focus" && mode===2){
      const btns=document.querySelectorAll(".quarters button");
      btns.forEach((b,idx)=>b.setAttribute("aria-pressed",String(idx===state.pos)));
      $("info").innerHTML='<div class="gap">'+collagePanel()+"</div>";
    }else draw();
  }
}
function collagePanel(){
  const c=collage(), {pos,undo}=collageHistory.get(c), {n}=collageGrid(), list=collageIndices();
  const btn=(name,code,sel=false,disabled=false)=>`<button type="button" ${disabled?"disabled":""} ${sel?'aria-pressed="true" style="background:#23496f;color:white"':""} onclick="${code}">${name}</button>`;
  return `<div class="line">${btn("兴趣区域","editGrid('full',false)",!c.full)}${btn("全域","editGrid('full',true)",c.full)}</div>
    <small>${c.full?"忽略兴趣框，保留原设置":framing.box()[2]===1&&framing.box()[3]===1?"当前未裁切，可在兴趣区域设置比例":"所有格子共用兴趣框"}</small>
    <div class="line" style="flex-wrap:wrap">${Object.entries({square:"2×2",row:"单行",column:"单列",nine:"3×3",sixteen:"4×4"}).map(([k,v])=>btn(v,"editGrid('template','"+k+"')",c.template===k)).join("")}</div>
    ${["row","column"].includes(c.template)?`<div class="line">${btn("−","editGrid('count',-1)",false,n<=2)}${n} 格${btn("＋","editGrid('count',1)",false,n>=11)}</div>`:""}
    <small>已选 ${list.filter(i=>i!==undefined).length}/${n} · 暂存 ${c.cells.slice(n).filter(Boolean).length} 格</small>
    <div class="line">${btn("补齐空格","editGrid('fill')")}${btn("日期升序","editGrid('sort')")}</div>
    <label class="line">第 ${pos+1} 格<select style="min-width:0;flex:1" onchange="editGrid('place',this.value===''?null:+this.value)"><option value="">空格</option>${active().map(i=>`<option value="${i}" ${list[pos]===i?"selected":""}>${escapeHTML(date(i))} · #${i+1}</option>`).join("")}</select></label>
    <small>点格后从影像库选图，拖动格子换位</small>
    <div class="line">${btn("前移","editGrid('swap',"+(pos-1)+")",false,!pos)}${btn("后移","editGrid('swap',"+(pos+1)+")",false,pos===n-1)}${btn("清空","editGrid('place',null)")}</div>
    <div class="line">边框<input aria-label="边框色" type="color" value="${c.color}" oninput="collage().color=this.value;fit();scheduleSave()">${btn("黑","editGrid('color','#000000')")}${btn("白","editGrid('color','#ffffff')")}</div>
    <label class="line">粗细<input style="min-width:0;flex:1" type="range" min="0" max="32" value="${c.width}" oninput="collage().width=+this.value;this.nextElementSibling.textContent=this.value+' px';fit();scheduleSave()"><small>${c.width} px</small></label>
    <div class="line">${["outer","dates"].map((k,j)=>`<label><input type="checkbox" ${c[k]?"checked":""} onchange="editGrid('${k}',this.checked)">${j?"拍摄日期":"外框"}</label>`).join("")}</div>
    <div class="line">${btn("撤销排版","editGrid('undo')",false,!undo.length)}${btn("重置样式","editGrid('reset')")}</div>`;
}
function gridDrop(event,k){
  event.preventDefault();
  const data=event.dataTransfer.getData("application/x-studio-cell");
  if(!data)return;
  const [kind,i]=data.split(":");
  if(!Number.isInteger(+i)||+i<0)return;
  if(kind==="slot"&&+i<collageGrid().n){
    editGrid("focus",+i,false);editGrid("swap",k);
  }else if(kind==="frame"&&active().includes(+i)){
    editGrid("focus",k,false);pick(+i);
  }
}
function gridPreview(src){
  const c=collage(), {pos}=collageHistory.get(c), {cols,rows}=collageGrid();
  return `<div class="quarters" style="grid-template:repeat(${rows},minmax(0,1fr))/repeat(${cols},minmax(0,1fr))">${collageIndices().map((i,k)=>
    `<button type="button" class="season" aria-pressed="${pos===k}" aria-label="第 ${k+1} 格 ${i===undefined?'空':escapeHTML(date(i))}" draggable="true" ondragstart="event.dataTransfer.setData('application/x-studio-cell','slot:${k}')" ondragover="event.preventDefault()" ondrop="gridDrop(event,${k})" onclick="editGrid('focus',${k});document.querySelectorAll('.quarters button')[${k}].focus({preventScroll:true})">${i===undefined?'＋ '+(k+1):src(i)+(c.dates?'<b>'+escapeHTML(date(i))+'</b>':'')}</button>`).join("")}</div>`;
}
function selectFrame(key, label, list, value) {
  return (
    '<label class="line">' +
    label +
    "<select onchange=\"design['" +
    key +
    "']=+this.value;draw()\">" +
    (list
      .map(
        (i) =>
          '<option value="' +
          i +
          '" ' +
          (value === i ? "selected" : "") +
          ">" +
          escapeHTML(date(i)) +
          "</option>",
      )
      .join("") || "<option>缺帧</option>") +
    "</select></label>"
  );
}
function selectionPanel() {
  if (mode === 1) {
    const [a, b] = pair();
    return a === undefined
      ? "需至少两帧"
      : selectFrame("left", "左", active(), a) +
          selectFrame(
            "right",
            "右",
            active().filter((x) => x !== a),
            b,
          ) +
          stat(
            "日期间隔",
            Math.abs(Date.parse(date(a)) - Date.parse(date(b))) / 86400000 +
              " 天",
          );
  }
  return collagePanel();
}
function imageAt(i) {
  const img = new Image();
  const lut=balanceLut(i);
  img.src = photos[i];
  return img.decode().then(() => lut ? balancedCanvas(img,lut) : img);
}
function createExportSession() {
  const osm = studioOSM.snapshot();
  const cache = new Map();
  function load(i) {
    if (!cache.has(i)) {
      cache.set(i, imageAt(i).catch(err => { cache.delete(i); throw err; }));
    }
    return cache.get(i);
  }
  function prefetch(i) {
    if (i === undefined || cache.has(i)) return;
    load(i).catch(() => {});
  }
  function evict(i) {
    const p = cache.get(i);
    if (!p) return;
    cache.delete(i);
    p.then(img => { if (img instanceof HTMLCanvasElement) img.width = 0; }, () => {});
  }
  function dispose() {
    for (const p of cache.values()) {
      p.then(img => { if (img instanceof HTMLCanvasElement) img.width = 0; }, () => {});
    }
    cache.clear();
    osm.dispose?.();
  }
  return { osm, measurements:measurementSnapshot(), imageAt: load, prefetch, evict, dispose };
}
function canvasBlob(c, type = "image/png") {
  return new Promise((ok, no) =>
    c.toBlob((v) => (v ? ok(v) : no(Error("画布导出失败"))), type, 0.95),
  );
}
function commitOutputSettings(){
  if ($("stillRatio") && !videoProfile()) {
    design.still = {ratio:$("stillRatio").value,tier:$("stillTier").value,short:$("stillShort").value};
  }
  Object.assign(design,{size:$("size").selectedOptions[0].dataset.auto?"auto":$("size").value,
    title:$("headline").value,caption:$("caption").value});
  scheduleSave();
}
function layout() {
  return mode === 1 ? pair() : mode === 2 ? collageIndices() : [now];
}
function artwork(preview = false, shared = null) {
  const history=!!$("landExport")?.dataset.pitch&&$("landExport").value==="history";
  const commonStep=Number($("landExport")?.dataset.pitch);
  const skipAI=history||$("exportAI")?.dataset.original==="1";
  const video = videoProfile();
  const [width,height] = video ? [video.width,video.height] : $("size").value.split("x").map(Number);
  const scale = preview ? Math.min(1,1920/Math.max(width,height)) : 1;
  const w = Math.max(1,Math.round(width*scale)), h = Math.max(1,Math.round(height*scale)),

    title = $("headline").value.trim(),
    vertical = $("split")?.value === "v";
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d"),
    unit = Math.min(w, h) / 1080;
  const dark = $("paper").value === "dark", paper = dark ? "#121212" : "#ffffff", ink = dark ? "#ffffff" : "#121212";
  const crop = framing.box();
  const ownOsm = !shared, osm = shared ? shared.osm : studioOSM.snapshot();
  const measurements=shared?.measurements||measurementSnapshot();
  const loadImage = shared ? shared.imageAt : imageAt;
  if (!ctx) throw Error("无法创建导出画布，请选择较小画幅");
  ctx.imageSmoothingQuality = "high";
  let ready;
  return {
    ink, canvas,
    async render(indices, wipe, sequence, progress=()=>{}) {
      progress("加载字体与画布…");
      await (ready ||= prepareExportFont());
      ctx.fillStyle = paper;
      ctx.fillRect(0, 0, w, h);
      function label(text, x, y, size, max, color = ink) {
        ctx.font = "600 " + Math.round(unit * size) + "px StudioHan, sans-serif";
        ctx.fillStyle = color;
        ctx.fillText(text, x, y, max);
      }
      const top = (title ? 96 : (wipe || sequence) ? 24 : 0) * unit,
        foot = ((osm.enabled ? 84 : 56) + (wipe ? 58 : 0)) * unit;
      if (sequence) sequence.area = [24*unit, top, w-48*unit, h-top-foot];
      if (title) label(title, 30 * unit, 64 * unit, 44, w - 60 * unit);
      const grid=mode===2 && indices.length>1;
      const style=grid?collage():null;
      const cols=grid?collageGrid().cols:indices.length===2&&!vertical?2:1;
      const rows=indices.length/cols, margin=wipe||sequence?24*unit:0;
      const availableW=w-2*margin, availableH=h-top-foot;
      let cw=availableW/cols,ch=availableH/rows,ox=margin,oy=top,gap=0;
      if(grid){
        const edge=style.outer?2:0;
        const maxGapW=cols+edge-1>0?Math.max(0,availableW/(cols+edge-1)/2):Infinity;
        const maxGapH=rows+edge-1>0?Math.max(0,availableH/(rows+edge-1)/2):Infinity;
        gap=Math.max(0,Math.min(style.width*scale,maxGapW,maxGapH));
        const aspect=frames[now].w*crop[2]/(frames[now].h*crop[3]);
        cw=Math.min((availableW-gap*(cols-1+edge))/cols,(availableH-gap*(rows-1+edge))/rows*aspect);
        ch=cw/aspect;
        const gw=cols*cw+gap*(cols-1+edge),gh=rows*ch+gap*(rows-1+edge);
        ox=(w-gw)/2;oy=top+(availableH-gh)/2;
        ctx.fillStyle=style.color;
        ctx.fillRect(ox,oy,gw,gh);
        if(style.outer){ox+=gap;oy+=gap}
      }
      for (const [k, i] of indices.entries()) {
        const x=ox+(k%cols)*(cw+gap), y=oy+Math.floor(k/cols)*(ch+gap);
        const pad=grid?0:4;
        ctx.fillStyle = paper;
        ctx.fillRect(x+pad/2,y+pad/2,cw-pad,ch-pad);
        if (i === undefined) {
          label(
            "第 "+(k+1)+" 格 · 缺少影像",
            x + 24 * unit,
            y + 60 * unit,
            26,
            Math.max(1,cw - 50 * unit),
          );
          continue;
        }
        progress("渲染影像 "+(k+1)+" / "+indices.length);
        let img = await loadImage(i);
        const tempCanvases=[];
        if(!shared && img instanceof HTMLCanvasElement) tempCanvases.push(img);
        try {
          if(history&&current?.grid&&commonStep>0){
            // Match the coarsest stored display frame without manufacturing detail.
            const base=document.createElement("canvas");
            base.width=Math.max(1,Math.round(current.grid.w/commonStep));
            base.height=Math.max(1,Math.round(current.grid.h/commonStep));
            tempCanvases.push(base);
            const down=base.getContext("2d");
            down.imageSmoothingQuality="high";
            down.drawImage(img,0,0,base.width,base.height);
            img=base;
          }
          const [sx,sy,sw,sh]=crop;
          const ratio=Math.min((cw-pad)/(img.width*sw),(ch-pad)/(img.height*sh));
          const iw=img.width*ratio, ih=img.height*ratio;
          const left=x+(cw-iw*sw)/2, topEdge=y+(ch-ih*sh)/2;
          ctx.save();
          ctx.beginPath();
          ctx.rect(left,topEdge,iw*sw,ih*sh);
          ctx.clip();
          ctx.drawImage(img,sx*img.width,sy*img.height,sw*img.width,sh*img.height,left,topEdge,iw*sw,ih*sh);
          progress("合成影像与地图图层 "+(k+1)+" / "+indices.length);
          if(!skipAI) await AI.overlay(ctx,i,left-sx*iw,topEdge-sy*ih,iw,ih,crop);
          await osm.draw(ctx,left,topEdge,iw*sw,ih*sh,crop);
          measurements(ctx,left,topEdge,iw*sw,ih*sh,crop);
          ctx.restore();
          if (wipe) wipe.bounds = [left, topEdge, iw*sw, ih*sh];
        } finally {
          for(const tc of tempCanvases) tc.width=0;
        }
        if (wipe) continue;
        if(mode===2 && !collage().dates)continue;
        if(grid){
          const u=Math.min(unit,cw/220,ch/85);
          ctx.fillStyle=paper+"e6";
          ctx.fillRect(x+8*u,y+8*u,198*u,46*u);
          label(date(i),x+17*u,y+41*u,28*u/unit,180*u);
          continue;
        }
        ctx.fillStyle = paper + "e6";
        ctx.fillRect(
          x + 15 * unit,
          y + 15 * unit,
          Math.min(cw - 30 * unit, 295 * unit),
          55 * unit,
        );
        label(
          date(i),
          x + 30 * unit,
          y + 53 * unit,
          29,
          cw - 60 * unit,
        );
      }
      if (wipe) {
        indices = wipe.pair;
        const names = wipe.vertical ? ["上", "下"] : ["左", "右"];
        indices.forEach((i,k) => label(names[k] + "  " + date(i),
          24*unit + k*w/2, h-foot+40*unit, 29, w/2-48*unit));
      }
      if (sequence) indices = sequence.all;
      const years = [
        ...new Set(
          indices
            .filter((i) => i !== undefined)
            .map((i) => date(i).slice(0, 4)),
        ),
      ];
      label(
        imageryCredit(indices.map(i=>frames[i]).filter(Boolean))+" ("+years.join(", ")+")",
        24 * unit,
        h - (osm.enabled ? 46 : 17) * unit,
        22,
        w - 48 * unit,
        ink,
      );
      if(osm.enabled) label("现况地图 © OpenStreetMap contributors · openstreetmap.org/copyright",
        24*unit,h-17*unit,22,w-48*unit);
      return canvas;
    },
    dispose() {
      if (ownOsm) osm.dispose?.();
      canvas.width = 0;
    },
  };
}
async function output() {
  if (mode === 3 && window.videoDialog) return videoDialog();
  const indices = layout();
  if (!indices.length || !indices.some((i) => i !== undefined))
    return say("请先选择足够的有效帧");
  if (mode === 0 && off.has(now)) return say("请先恢复这张影像");
  const isGrid = mode === 2;
  const missing = isGrid && indices.includes(undefined);
  const videoName = isGrid ? "拼图" : "卷帘";
  const videoOptions = mode === 1 || isGrid
    ? ["mp4","webm"].map(fmt =>
      `<option value="${fmt}" ${missing ? "disabled" : ""}>${videoName} ${fmt === "mp4" ? "MP4 · H.264" : "WebM · VP9"}</option>`).join("")
    : "";
  const motionControl = isGrid
    ? '<label>转场<select id="transition"><option value="fade">淡入淡出</option><option value="black">黑屏转场 · 0.1 秒</option></select></label>'
    : '<label>卷帘方向<select id="direction"><option>从左到右</option><option>从右到左</option><option>从上到下</option><option>从下到上</option></select></label>';
  modal(
    "导出 · " + modes[mode],
    `<div class="exportGrid"><div><label>标题<input id="headline" maxlength="80"></label><div class="row">${stillControls()}${mode === 1 ? '<label>排列<select id="split"><option value="h">左右</option><option value="v">上下</option></select></label>' : ""}<label>格式<select id="format"><option>PNG</option><option>JPG</option><option>图文 ZIP</option>${videoOptions}</select></label></div><div id="motion" hidden>${motionControl}<button type="button" id="replay">重播</button> <small>3 秒 · ${isGrid ? "30 fps · 按日期均分前 2 秒，拼图 1 秒" : "单程 · 预览 30 fps · 导出 60 fps"}</small></div>${exportLayers()}<small role="status" id="fontState"></small></div><div><div id="preview" style="text-align:center"></div><label>图注<textarea id="caption" rows="2" style="display:block;width:100%"></textarea></label><small id="result">${indices.includes(undefined) ? "静态图保留空位，请补齐拼图后导出视频。" : ""}按所选画幅等比留边。图文包包含 PNG 和 Markdown。</small></div></div>`,
    "下载作品",
    async () => {
      if(!outputBudget(true)) return;
      if(isMotion()) return exportMotion(indices,workExportStem(),$("format").value);
      const task=dialogTask({freeze:true});
      let receipt, art;
      try {
        const stem = workExportStem(),
          fmt = $("format").value;
        const note=$("taskNote");
        const progress=value=>{note.hidden=false;note.textContent=value;};
        art = artwork();
        const c = await art.render(indices,null,null,progress);
        if(!task.active()) return;
        const outW = c.width, outH = c.height;
        progress("正在编码 "+fmt+"…");
        const png = await canvasBlob(
          c,
          fmt === "JPG" ? "image/jpeg" : "image/png",
        );
        if(!task.active()) return;
        if (fmt === "图文 ZIP") {
          const md = [
            "# " + $("headline").value,
            `![对比图](${encodeURIComponent(stem).replaceAll("(", "%28").replaceAll(")", "%29")}.png)`,
            $("caption").value,
            indices
              .map((i) =>
                i === undefined ? "缺帧" : date(i) + " · " + frames[i].id,
              )
              .join("\n\n"),
          ].join("\n\n");
          progress("正在打包图文…");
          await ensureFflate();
          const bytes=new Uint8Array(await png.arrayBuffer());
          if(!task.active()) return;
          receipt=download(
            new Blob([
              fflate.zipSync(
                {
                  [stem + ".png"]: bytes,
                  "caption.md": fflate.strToU8(md),
                },
                { level: 0 },
              ),
            ]),
            stem + "-post.zip",
          );
        } else receipt=download(png, stem + "." + fmt.toLowerCase());
        commitOutputSettings();
        task.finish("图片生成完成 · "+outW+" × "+outH+" px · "+receipt,"再次下载");
      } catch (e) {
        task.fail(e);
      } finally {
        art?.dispose?.();
      }
    },
  );
  $("headline").value =
    design.title ?? document.querySelector("h1").textContent;
  $("caption").value = design.caption ?? "";
  for (const [id,key] of [["stillRatio","ratio"],["stillTier","tier"]]) {
    const select=$(id);
    if ([...select.options].some(o=>o.value===design.still?.[key])) select.value=design.still[key];
  }
  if (+design.still?.short>0) $("stillShort").value=design.still.short;
  const isMotion = () => ["mp4","webm"].includes($("format").value);
  const hint = $("result").textContent;
  let version = 0, animation, activeClip, activeArt, debounceTimer;
  function cleanupPreview() {
    activeClip?.dispose?.(); activeClip = null;
    activeArt?.dispose?.(); activeArt = null;
  }
  $("replay").onclick = () => animation?.();
  $("dlg").addEventListener("close", () => {
    version++;
    clearTimeout(debounceTimer);
    cleanupPreview();
  }, { once:true });
  async function preview() {
    const box = $("preview"),
      n = ++version;
    updateVideoControls();
    if (!isMotion() && !$("size").value) { cleanupPreview(); box.textContent="请填写有效的短边尺寸"; return; }
    let clip = null, art = null;
    try {
      const moving = isMotion();
      animation = null;
      $("motion").hidden = !moving;
      if ($("split")) $("split").parentElement.style.display = moving ? "none" : "";
      $("caption").parentElement.style.display = moving ? "none" : "";
      $("result").textContent = moving ? "关闭窗口可取消生成。" : hint;
      let c;
      if (moving) {
        clip = await prepareMotion(indices, () => n !== version, true);
        c = clip.canvas;
      } else {
        art = artwork(true);
        c = await art.render(indices);
      }
      if (n !== version || !$("dlg").open) {
        clip?.dispose?.();
        art?.dispose?.();
        return;
      }
      cleanupPreview();
      activeClip = clip;
      activeArt = art;
      if (moving) {
        let request;
        animation = () => {
          cancelAnimationFrame(request);
          const start = performance.now();
          function tick() {
            if (n !== version || !box.isConnected) return;
            const t = Math.min(1, (performance.now()-start)/3000);
            clip.draw(Math.min(89, Math.floor(t*90)));
            if (t < 1) request = requestAnimationFrame(tick);
          }
          tick();
        };
        animation();
      }

      box.replaceChildren(c);
    } catch (e) {
      clip?.dispose?.();
      art?.dispose?.();
      if (n === version) box.textContent = e.message;
    }
  }
  $("dlg").oninput = null;
  await prepareExportAI(indices,async()=>{
    $("dlg").oninput = e => {
      if (e?.target?.id === "caption") return;
      clearTimeout(debounceTimer);
      const delayMs = e?.target?.matches?.("input[type=text],input[type=number],input[type=range],input:not([type])") ? 180 : 0;
      if (delayMs) debounceTimer = setTimeout(preview, delayMs);
      else preview();
    };
    await preview();
  });
}
async function prepareExportAI(indices,onReady=()=>{}) {
  const button = $("ok"), status = $("exportAI");
  const selected = indices.filter(i => i !== undefined);
  const land=$("landExport");
  if ($("stillRatio")) {
    status.indices=selected;
    if (!land.dataset.pitch) land.value="visual";
  }
  if(land&&selected.some(i=>isLand(frames[i]))&&current?.grid){
    land.parentElement.hidden=false;
    const grid=current.grid;
    const pitch=selected.reduce((p,i)=>Math.max(p,grid.w/frames[i].w,grid.h/frames[i].h),30);
    land.dataset.pitch=pitch;
    land.options[0].textContent="历史一致性 · 约 "+pitch.toFixed(1)+" m 展示网格，关闭 AI";
    land.onchange=()=>{updateEnhancedSize();outputBudget();};
  }
  button.disabled = true;
  try {
    await AI.waitForExport(selected);
    if (!button.isConnected || !$("dlg").open) return false;
    const crop = framing.box();
    const enhanced = selected.filter(i => AI.exportLayersFor(i,crop).length);
    status.textContent = `可用 AI 超清 ${enhanced.length}/${selected.length} 张 · 含局部叠加`;
    if ($("stillRatio")) {
      status.enhanced=enhanced;
      updateEnhancedSize();
    }
    if (enhanced.length) {
      if (!$("stillRatio")) {
      const size = $("size");
      const option = new Option();
      option.dataset.auto = "1";
      size.add(option,0);
      size.selectedIndex = 0;
      updateEnhancedSize();
      }
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "查看超清影像日期";
      details.append(summary, enhanced.map(date).join("、"));
      status.append(details);
    }
    outputBudget();
    button.disabled = false;
  } catch (error) {
    if(!button.isConnected || !$("dlg").open) return;
    const retry=document.createElement("button"),base=document.createElement("button");
    retry.textContent="重新读取 AI 版本";
    base.textContent="本次不叠加 AI，继续导出";
    retry.onclick=()=>{
      status.textContent="正在重新读取…";
      prepareExportAI(indices,onReady);
    };
    base.onclick=()=>{
      status.dataset.original="1";
      status.textContent="本次导出不叠加任何 AI 增强";
      button.disabled=false;
      onReady();
    };
    status.replaceChildren(error.message," ",retry,base);
    return;
  }
  return onReady();
}
// Working dimensions in metres. Round the selected footprint to even pixels.
function stillControls(){
  return `<div class="row" id="stillOptions">
    <label>画幅<select id="stillRatio"><option value="0">按排版比例</option>
    <option>3:4</option><option>9:16</option><option>16:9</option><option>2.35:1</option><option>4:3</option><option>1:1</option></select></label>
    <label>分辨率<select id="stillTier"><option value="auto">自动 · 按取景内最清晰素材</option>
    <option value="original">原图尺寸 · 按展示帧</option>
    ${[720,1080,1440,2160,4320,6480].map(n=>'<option value="'+n+'">短边 '+n+' px</option>').join("")}
    <option value="custom">自定义短边</option></select></label>
    <label style="display:none">短边（px）<input type="number" id="stillShort" min="1" step="1" value="4320"></label>
    <span hidden><select id="size"><option data-auto="1"></option></select></span>
  </div>`;
}
function updateStillSize(){
  const status=$("exportAI"), grid=current?.grid, land=$("landExport");
  const history=land.dataset.pitch && land.value==="history";
  const tier=$("stillTier").value, short=$("stillShort");
  short.parentElement.style.display=tier==="custom"?"":"none";
  short.disabled=tier!=="custom" || !!videoProfile();
  const crop=framing.box();
  const [, , sw, sh]=crop;
  const vertical=$("split")?.value==="v";
  const {cols,rows}=mode===2?collageGrid():{cols:mode===1&&!vertical?2:1,rows:mode===1&&vertical?2:1};
  const selected=status.indices?.length?status.indices:[now];
  let source=frames[selected[0]];
  for(const i of selected) if(frames[i].w*frames[i].h>source.w*source.h) source=frames[i];
  let w=source.w,h=source.h;
  if(history) {
    w=grid.w/+land.dataset.pitch;
    h=grid.h/+land.dataset.pitch;
  } else if(grid && tier!=="original" && !status.dataset.original){
    for(const i of status.enhanced||[]){
      const landsat=isLand(frames[i]);
      for(const {roi} of AI.exportLayersFor(i,crop)){
        const step=roi.step || (landsat ? 30 : 10);
        const scale=roi.scale || (landsat ? 3 : 4);
        const pitch=step/scale;
        if(grid.w/pitch>w){w=grid.w/pitch;h=grid.h/pitch;}
      }
    }
  }
  w=Math.max(1,Math.round(w*sw))*cols;
  h=Math.max(1,Math.round(h*sh))*rows;
  const [a,b]=$("stillRatio").value.split(":").map(Number);
  const ratio=a?a/b:w/h;
  const fit=tier==="auto"||tier==="original";
  const edge=fit?Math.max(h,w/ratio)*Math.min(1,ratio):tier==="custom"?short.valueAsNumber:+tier;
  const width=Math.round(edge*Math.max(1,ratio)), height=Math.round(edge*Math.max(1,1/ratio));
  const option=$("size").options[0];
  option.value=(fit||Number.isSafeInteger(edge))&&[width,height].every(n=>Number.isSafeInteger(n)&&n>0)
    ?width+"x"+height:"";
  option.text=option.value;
  $("size").dataset.cell=Math.floor(width/cols)+" × "+Math.floor(height/rows);
}
function updateEnhancedSize() {
  if ($("stillRatio")) return updateStillSize();
  const size = $("size"), option = size.options[0];
  if (!option.dataset.auto) return;
  const [, , sw, sh] = framing.box();
  const grid = current.grid;
  const moving = ["mp4","webm"].includes($("format")?.value);
  const vertical = $("split")?.value === "v";
  const cols = moving?1:mode===2?collageGrid().cols:mode===1&&!vertical?2:1;
  const rows = moving?1:mode===2?collageGrid().rows:mode===1&&vertical?2:1;
  const land=$("landExport");
  const mixed=!!land?.dataset.pitch;
  const history=mixed&&land.value==="history";
  const pitch=mixed?(history?Number(land.dataset.pitch):10):5;
  const w=Math.max(1,Math.round(grid.w*sw/(pitch*2)))*2*cols;
  const h=Math.max(1,Math.round(grid.h*sh/(pitch*2)))*2*rows;
  option.value = w+"x"+h;
  option.text = (mixed?(history?"统一网格 · ":"10 m 画幅 · "):"超清 2 倍 · ")+w+" × "+h;
}
function videoProfile() {
  const timelapse = $("container");
  if (timelapse ? timelapse.selectedIndex === 2 : !["mp4","webm"].includes($("format")?.value)) return null;
  const tier = $("videoTier").selectedIndex;
  const short = [1080,1440,2160][tier];
  const wipe = !timelapse && mode === 1;
  const rates = timelapse ? [10,20,40] : wipe ? [12,24,50] : [8,16,35];
  let ratio = Number($("videoRatio").value);
  if (!ratio) {
    const [, , sw, sh] = framing.box();
    ratio = current.grid.w * sw / (current.grid.h * sh);
  }
  const even = n => Math.round(n/2)*2;
  return {
    width: ratio >= 1 ? even(short*ratio) : short,
    height: ratio >= 1 ? short : even(short/ratio),
    fps: wipe ? 60 : 30, bitrate: rates[tier]*1000000,
  };
}
function outputBudget(ask=false){
  const video=videoProfile();
  const [w,h]=video?[video.width,video.height]:$("size").value.split("x").map(Number);
  const sequence=$("container")?.selectedIndex===2;
  const surfaces=video ? ($("container")?3:mode===2?collageGrid().n+3:4) : sequence?3:2;
  const mib=Math.ceil(w*h*4*surfaces/1048576);
  const box=$("budget");
  const invalid=![w,h].every(v=>Number.isSafeInteger(v)&&v>0);
  const risk=mib>=Math.min(512,(navigator.deviceMemory||4)*96)||Math.max(w,h)>8192;
  box.textContent=invalid?"画幅无效，请调整比例":
    (risk?"高负载 · ":"")+w+" × "+h+" px"+(!video && $("stillRatio") && mode===2?" · 单格上限 "+$("size").dataset.cell+" px（未扣留白和边框）":"")+" · 按 "+surfaces+" 个 RGBA 画布估算约 "+mib+
    " MiB，不含解码、增强图层和编码开销"+(sequence?" · "+active().length+" 帧，JPEG 合计上限 256 MiB":"");
  box.classList.toggle("attention",risk||invalid);
  if(!ask) return;
  return !invalid && (!risk || confirm(box.textContent+"。内存不足可能导致页面无响应，继续导出？"));
}
function updateVideoControls() {
  const profile = videoProfile();
  if ($("stillOptions")) {
    $("stillOptions").style.display=profile?"none":"";
    const land=$("landExport"), kind=profile?"motion":"still";
    if(land.dataset.kind!==kind){
      if(land.dataset.kind) land.dataset[land.dataset.kind]=land.value;
      land.value=land.dataset[kind]||(profile?"history":"visual");
      land.dataset.kind=kind;
    }
    updateStillSize();
  }
  outputBudget();
  $("size").parentElement.style.display = profile ? "none" : "";
  $("videoOptions").hidden = !profile;
  if (profile) $("videoSpecs").textContent =
    profile.width+" × "+profile.height+" · "+profile.fps+" fps · "+profile.bitrate/1000000+" Mbps";
}
function measurementData(){
  const g=studioOSM.grid();
  if(!g||![g.w,g.h].every(v=>Number.isFinite(v)&&v>0))return {lines:[],rings:[]};
  const key=JSON.stringify([g.epsg,g.l,g.t,g.w,g.h]);
  return {g,lines:distanceTool.read(g,key),rings:rangeTools.read(g,key)};
}
function measurementOptions(){
  const {lines,rings}=measurementData();
  const option=(id,title,count)=>'<label><input type="checkbox" id="'+id+'" '+
    (count&&mode<2?'checked':count?'':'disabled')+'> '+title+'（'+count+'）</label>';
  return '<div>测量标注 '+option('outDistance','测距线与累计距离',lines.length)+
    option('outRanges','范围圈与半径',rings.length)+
    '<small>仅影响本次导出，编辑请返回单图。</small></div>';
}
function measurementSnapshot(){
  const {g,lines,rings}=measurementData();
  const paths=$("outDistance")?.checked?lines:[];
  const circles=$("outRanges")?.checked?rings:[];
  // Coordinates are metres from the full grid’s top left. The caller clips each image.
  return function draw(ctx,left,top,w,h,[sx,sy,sw,sh]){
    if(!paths.length&&!circles.length)return;
    const dx=w/sw/g.w,dy=h/sh/g.h;
    const X=p=>left+p.x*dx-sx*w/sw,Y=p=>top+p.y*dy-sy*h/sh;
    const u=Math.min(w,h)/540;
    ctx.save();
    ctx.font="600 "+16*u+"px StudioHan, sans-serif";
    ctx.textAlign="center";ctx.textBaseline="middle";
    const captions=[];
    function point(p,color){
      ctx.beginPath();ctx.arc(X(p),Y(p),4*u,0,2*Math.PI);
      ctx.fillStyle=color;ctx.fill();ctx.strokeStyle="white";ctx.lineWidth=u;ctx.stroke();
    }
    for(const a of circles){
      ctx.beginPath();ctx.ellipse(X(a),Y(a),a.r*dx,a.r*dy,0,0,2*Math.PI);
      ctx.fillStyle=a.color;ctx.globalAlpha=a.opacity;ctx.fill();ctx.globalAlpha=1;
      ctx.strokeStyle=a.color;ctx.lineWidth=2*u;ctx.stroke();point(a,a.color);
      const y=Y(a)-a.r*dy;
      captions.push([X(a),y<top?Y(a)+20*u:y,"R"+a.id+" · "+rangeTools.fmt(a.r)]);
    }
    for(const line of paths){
      let total=0;
      ctx.beginPath();ctx.moveTo(X(line[0]),Y(line[0]));
      for(let i=1;i<line.length;i++){
        const p=line[i],q=line[i-1];
        total+=Math.hypot(p.x-q.x,p.y-q.y);ctx.lineTo(X(p),Y(p));
      }
      ctx.lineJoin="round";ctx.lineWidth=3*u;ctx.strokeStyle="#ffbf69";ctx.stroke();
      for(const p of line)point(p,"#ffbf69");
      const end=line.at(-1);
      captions.push([X(end),Y(end),"累计 "+distanceTool.fmt(total)]);
    }
    const placed=[];
    for(const [x,y,label] of captions){
      if(x<left||x>left+w||y<top||y>top+h)continue;
      const width=Math.min(w,ctx.measureText(label).width+18*u);
      const tx=Math.max(left,Math.min(left+w-width,x-width/2));
      let ty=y<top+40*u?y+9*u:y-38*u;
      for(let i=0;i<placed.length&&placed.some(b=>Math.abs(ty-b.y)<30*u&&tx<b.right&&tx+width>b.x);i++)
        ty=top+(ty-top+32*u)%(h-30*u);
      placed.push({x:tx,y:ty,right:tx+width});
      ctx.fillStyle="#090c12e6";ctx.fillRect(tx,ty,width,28*u);
      ctx.fillStyle="white";ctx.fillText(label,tx+width/2,ty+14*u,width-10*u);
    }
    ctx.restore();
  };
}
function exportLayers(){
  const darkPaper = document.documentElement.dataset.theme === 'dark';
  const ratios = current?.grid?.w && current.grid.h ? '<option value="0">按取景比例</option>' : '';
  return '<div id="videoOptions" hidden><div class="row"><label>视频画幅<select id="videoRatio">'+ratios+
    '<option value="0.75">3:4</option><option value="0.5625">9:16</option><option value="1.7777777778">16:9</option><option value="2.35">2.35:1</option><option value="1.3333333333">4:3</option><option value="1">1:1</option></select></label>'+
    '<label>视频分辨率<select id="videoTier"><option>1080P</option><option selected>2K · 1440P</option><option>4K · 2160P</option></select></label></div><small id="videoSpecs"></small></div>'+
    '<label hidden>跨年代输出<select id="landExport"><option value="history">历史一致性</option><option value="visual">视觉高清 · 使用已选 AI 版本</option></select><small>历史模式按最粗展示帧统一采样，保留匀色。视觉模式未增强区域保留展示帧。视频画幅独立设置。</small></label><div class="exportLayers"><label class="paperChoice">背景<select id="paper"><option value="light">白色</option><option value="dark"'+(darkPaper?' selected':'')+'>Android 黑</option></select></label><small>'+framing.summary()+'</small>'+studioOSM.options()+measurementOptions()+'</div><p id="budget" role="status"></p><div class="note" id="exportAI" role="status">正在读取 AI 超清版本…</div>';
}
function sizes() {
  return '<label>画幅<select id="size"><option value="1080x1440">3:4</option><option value="1080x1920">9:16</option><option value="1920x1080">16:9</option><option value="1880x800">2.35:1</option><option value="1440x1080">4:3</option><option value="1080x1080">1:1</option><option value="720x960">3:4 小图</option></select></label>';
}
