// Projected rectangles stay stable across dates. Geographic bounds drive the catalogue.
const endpoint =
  "https://earth-search.aws.element84.com/v1/collections/sentinel-2-c1-l2a/items";
const zoneCRS = (code) =>
  "+proj=utm +zone=" +
  (code % 100) +
  (code >= 32700 ? " +south" : "") +
  " +datum=WGS84 +units=m";
let draft = {
    city: 0,
    method: 0,
    values: [112.53, 37.835, 30, 40],
    cloud: 100,
  },
  results = [],
  searchAbort;
function gridFor(i, [x, y, u, v]) {
  if (
    ![x, y, u, v].every(Number.isFinite) ||
    x <= -180 ||
    x >= 180 ||
    y < -79 ||
    y > 83
  )
    throw Error("请检查经纬度");
  if (i === 2 && !(u > x && u < 180 && v < y && v >= -79))
    throw Error("右下角应在左上角的东南方");
  const epsg =
      (y < 0 ? 32700 : 32600) +
      1 +
      Math.floor(((i === 2 ? (x + u) / 2 : x) + 180) / 6),
    proj = proj4("EPSG:4326", zoneCRS(epsg));
  let [l, t] = proj.forward([x, y]),
    w = u * 1000,
    h = v * 1000;
  if (i === 2) {
    const pts = [
      [x, y],
      [u, v],
      [x, v],
      [u, y],
    ].map((p) => proj.forward(p));
    l = Math.min(...pts.map((p) => p[0]));
    t = Math.max(...pts.map((p) => p[1]));
    w = Math.max(...pts.map((p) => p[0])) - l;
    h = t - Math.min(...pts.map((p) => p[1]));
  } else if (!i) {
    l -= w / 2;
    t += h / 2;
  }
  if (!(w >= 100 && h >= 100 && w <= 200000 && h <= 200000))
    throw Error("当前支持 0.1–200 km 的宽和高");
  l = Math.floor(l / 10) * 10;
  t = Math.ceil(t / 10) * 10;
  w = Math.ceil(w / 10) * 10;
  h = Math.ceil(h / 10) * 10;
  const pts = [
    [l, t],
    [l + w, t],
    [l, t - h],
    [l + w, t - h],
  ].map((p) => proj.inverse(p));
  const lon = pts.map((p) => p[0]),
    lat = pts.map((p) => p[1]);
  if (Math.max(...lon) - Math.min(...lon) > 10) throw Error("暂不支持跨日期线");
  return {
    epsg,
    l,
    t,
    w,
    h,
    bbox: [
      Math.min(...lon),
      Math.min(...lat),
      Math.max(...lon),
      Math.max(...lat),
    ],
  };
}
// Preserve existing numeric city IDs in older projects.
const CUSTOM_AREA = -1;
function areaPreset(config) {
  const place = places[config.city];
  if (!place) return CUSTOM_AREA;
  // Old versions retained the last preset even after the centre was edited.
  if (config.method === 0 && config.values &&
      (config.values[0] !== place[1] || config.values[1] !== place[2])) return CUSTOM_AREA;
  if (config.method !== 0 && config.grid) {
    const g = config.grid;
    const [x,y] = proj4("EPSG:4326", zoneCRS(g.epsg), place.slice(1));
    if (Math.hypot(x-g.l-g.w/2, y-g.t+g.h/2)>20) return CUSTOM_AREA;
  }
  return config.city;
}
function recognizeCenter() {
  const method=+$("xy").dataset.method;
  const values=[...$("xy").querySelectorAll("input")].map(e=>e.valueAsNumber);
  let city=CUSTOM_AREA;
  try {
    const grid=method ? currentGrid() : null;
    city=Object.keys(places).map(Number).find(id=>
      areaPreset({city:id,method,values,grid})===id) ?? CUSTOM_AREA;
  } catch { /* An incomplete corner cannot identify a city. */ }
  $("city").value=city;
  updateAreaField();
}
function areaTitle(config) {
  return config && areaPreset(config)===CUSTOM_AREA && config.title!=="自定义区域"
    ? String(config.title || "").slice(0,64) : "";
}
function updateAreaField() {
  $("areaNameRow").hidden=+$("city").value!==CUSTOM_AREA;
}
function selectedAreaTitle() {
  return +$("city").value===CUSTOM_AREA ? $("areaName").value.trim() : "";
}
function area(supplement=false) {
  const initial=draft;
  if(supplement && current?.grid) draft={...current};
  // Compute at dialog open, including for tabs left open past Beijing midnight.
  const beijingNow = Date.now() + 8 * 3600000;
  const queryDate = daysAgo => new Date(beijingNow - daysAgo * 86400000)
    .toISOString().slice(0, 10);
  modal(
    supplement ? "为当前项目补充影像" : "取景与查询影像",
    `<div class="row"><label>城市中心<select id="city"><option value="-1">自定义区域</option>${Object.entries(places).map(([i, p]) => '<option value="' + i + '">' + p[0] + "</option>").join("")}</select></label><label>取景方式<select id="method"><option>中心点＋距离</option><option>左上角＋距离</option><option>左上角＋右下角</option></select></label></div><label id="areaNameRow" hidden>区域名称<input id="areaName" maxlength="64" placeholder="留空显示自定义区域"></label><div id="xy"></div><div class="note" id="dims"></div><details id="mapFields" ontoggle="mapToggle()"><summary style="cursor:pointer;margin:10px 0">地图预览与框选 · OpenStreetMap</summary></details><div class="row"><label>起始日期<input type="date" id="from" value="${queryDate(30)}"></label><label>结束日期<input type="date" id="to" value="${queryDate(0)}"></label><label>图幅云量上限 %<input type="number" id="cloud" min="0" max="100" value="${draft.cloud}"></label></div><div class="row"><select id="sampling"><option>全部过境</option><option>每月优选（避开条带风险，优先 Sentinel-2）</option></select><a href="https://browser.dataspace.copernicus.eu/" target="_blank" rel="noopener">CDSE 官网登录 ↗</a></div><details id="cdsePanel"><summary>CDSE 授权（Sentinel-2 原产品及 Landsat 8/9 B8）</summary></details><details><summary style="cursor:pointer;margin:10px 0">月份与最小时间间隔</summary><div class="row"><label>月份（逗号分隔，空为全年）<input id="months" placeholder="5,6,7,8,9"></label><label>最小间隔（天）<input id="interval" type="number" min="0" value="0"></label></div></details><p id="note">自动联合检索 Sentinel-2 与 Landsat。按北京时间，结果云量取相交图幅最大值。</p><div id="hits"></div><div id="batch"></div>`,
    "查询目录",
    search,
  );
  if (current?.grid) {
    $("dims").after(Object.assign(document.createElement("button"),{
      id:"restoreGrid",textContent:"恢复原项目范围",onclick:()=>{
        resetPick();
        $("city").value=areaPreset(current);
        $("areaName").value=areaTitle(current);
        $("method").selectedIndex=current.method;
        coords(null,current.values);
        preserved=current.grid;
        invalidate();
      }
    }));
  }
  if(supplement) $("cloud").value=draft.cloud;
  const apply=document.createElement("button");
  apply.id="applyArea";
  apply.textContent="应用取景";
  $("ok").before(apply);
  apply.insertAdjacentHTML("afterend",'<select id="loadMode" aria-label="载入方式" hidden><option value="append">追加影像（自动去重）</option><option value="replace">替换影像（新建项目）</option></select><button hidden class="pri" id="finish"></button>');
  renderPendingDownloads();
  apply.onclick=()=>{
    try {
      const grid=currentGrid();
      draft={...initial,title:selectedAreaTitle(),city:+$("city").value,method:+$("xy").dataset.method,
        values:[...$("xy").querySelectorAll("input")].map(e=>e.valueAsNumber),grid};
      $("dlg").close("area");
      say("已应用取景 · "+grid.w/1000+" × "+grid.h/1000+" km");
    } catch(error) { $("note").textContent=error.message; }
  };
  $("dlg").returnValue="";
  $("dlg").addEventListener("close",()=>{
    if(!["area","loaded"].includes($("dlg").returnValue)) draft=initial;
  },{once:true});
  $("dlg").classList.add("wide");
  setupCDSE();

  $("city").value = areaPreset(draft);
  $("areaName").value=areaTitle(draft);
  $("method").selectedIndex = draft.method;
  $("city").onchange = () => {
    resetPick();
    if (+$("city").value === CUSTOM_AREA) {
      invalidate();
      return;
    }
    $("method").selectedIndex = 0;
    coords();
  };
  $("method").onchange = () => {
    let g;
    try {
      g = currentGrid();
    } catch (error) {
      $("method").selectedIndex = +$("xy").dataset.method;
      $("dims").textContent = error.message;
      return;
    }
    coords(g);
  };
  $("dlg").oninput = (ev) => {
    if (ev.target.closest("#xy")) {
      preserved = null;
      recognizeCenter();
      resetPick();
    }
    if (!ev.target.closest("#hits,#batch,#loadMode")) invalidate();
  };
  coords(null, draft.values);
  // Dates reset on open. Do not carry a hidden month filter into the new range.
  $("months").value = "";
  $("interval").value = draft.interval || 0;
  $("sampling").selectedIndex = draft.monthly ? 1 : 0;
  preserved = draft.grid;
  invalidate();
}
$("dlg").addEventListener("close", () => {
  searchAbort?.abort();
  $("dlg").classList.remove("wide");
  $("dlg").oninput = null;
});
let preserved;
function currentGrid() {
  if (preserved) return preserved;
  return gridFor(
    +$("xy").dataset.method,
    [...$("xy").querySelectorAll("input")].map((e) => e.valueAsNumber),
  );
}
function invalidate() {
  updateAreaField();
  searchAbort?.abort();
  $("hits").innerHTML = $("batch").innerHTML = "";
  $("ok").disabled = false;

  $("note").textContent="自动检索 Sentinel-2 与 Landsat · 北京时间 · 早期影像可能不连续";
  try {
    const g = currentGrid();
    if($("restoreGrid")) $("restoreGrid").textContent=sameProjectGrid(g)
      ? "恢复原项目范围" : "范围不同，无法追加 · 恢复原项目范围";
    mapRefresh(g);
    $("dims").textContent =
      [10,30].map(m=>(m===10?"Sentinel-2":"Landsat")+" "+Math.round(g.w/m)+" × "+Math.round(g.h/m)+" px").join(" · ")+" · EPSG:"+g.epsg;
  } catch (e) {
    $("dims").textContent = e.message;
  }
}
function coords(g, values) {
  preserved = g;
  const i = $("method").selectedIndex,
    p = places[+$("city").value],
    a = i ? "左上" : "中心";
  let pos = values || (p ? [p[1], p[2], 30, 40] : draft.values);
  if (g) {
    let inv = proj4("EPSG:4326", zoneCRS(g.epsg));
    pos =
      i === 2
        ? [g.bbox[0], g.bbox[3], g.bbox[2], g.bbox[1]]
        : [
            ...inv.inverse([g.l + (i ? 0 : g.w / 2), g.t - (i ? 0 : g.h / 2)]),
            g.w / 1000,
            g.h / 1000,
          ];
  }
  $("xy").dataset.method = i;
  $("xy").innerHTML = [
    a + "经度",
    a + "纬度",
    i === 2 ? "右下经度" : "宽 km",
    i === 2 ? "右下纬度" : "高 km",
  ]
    .map(
      (s, j) =>
        (j % 2 ? "" : '<div class="row">') +
        "<label>" +
        s +
        '<input type="number" step="any" value="' +
        Number(pos[j].toFixed(7)) +
        '"></label>' +
        (j % 2 ? "</div>" : ""),
    )
    .join("");
  invalidate();
}
function group(items) {
  const sets = new Map();
  for (const it of items) {
    const p = it.properties,
      n = p["s2:product_uri"]?.split("_");
    if (!n || n.length < 7 || !it.assets.visual) continue;
    const key = n.slice(0, 5).join("_"),
      tile = n[5],
      tiles = sets.get(key) || new Map();
    if (!tiles.has(tile) || it.id > tiles.get(tile).id) tiles.set(tile, it);
    sets.set(key, tiles);
  }
  return [...sets]
    .map(([id, m]) => {
      let tiles = [...m.values()],
        date = new Date(Date.parse(tiles[0].properties.datetime) + 28800000)
          .toISOString()
          .slice(0, 10);
      return {
        id,
        tiles,
        date,
        cloud: Math.max(
          ...tiles.map((t) => t.properties["eo:cloud_cover"] ?? 100),
        ),
      };
    })
    .sort((a, b) => a.id.split("_")[2].localeCompare(b.id.split("_")[2]));
}
async function catalogPage(url,signal){
  for(let attempt=0;attempt<3;attempt++){
    signal.throwIfAborted();
    const ctrl=new AbortController(),abort=()=>ctrl.abort();
    const timer=setTimeout(abort,25000);
    signal.addEventListener("abort",abort,{once:true});
    try{
      const response=await fetch(url,{signal:ctrl.signal});
      if(!response.ok){
        const status=response.status;
        throw Object.assign(Error("目录 HTTP "+status),{permanent:status<500 && status!==408 && status!==429});
      }
      const data=await response.json();
      if(!Array.isArray(data.features)) throw Error("目录返回格式异常");
      return data;
    }catch(error){
      signal.throwIfAborted();
      if(error.permanent) throw error;
      if(attempt===2) throw Error((ctrl.signal.aborted?"目录请求超时":error instanceof TypeError?"网络或跨域请求失败":error.message)+"，已重试 2 次");
    }finally{
      clearTimeout(timer);
      signal.removeEventListener("abort",abort);
    }
    await new Promise(resolve=>setTimeout(resolve,750*2**attempt));
  }
}
async function search() {
  invalidate();
  const ctrl = (searchAbort = new AbortController());
  const stop=document.createElement("button"), pages=new AbortController();
  stop.type="button";
  stop.textContent="结束检索并使用已有结果";
  stop.disabled=true;
  ctrl.signal.addEventListener("abort",()=>{stop.remove(); pages.abort();},{once:true});
  stop.onclick=()=>{
    stop.disabled=true;
    $("note").textContent="正在停止检索并筛选已有结果…";
    pages.abort();
  };
  try {
    const g = currentGrid(),
      from = $("from").value,
      to = $("to").value,
      cloud = $("cloud").valueAsNumber;
    const months = $("months").value.trim()
        ? $("months")
            .value.trim()
            .split(/[,，\s]+/)
            .map(Number)
        : [],
      interval = $("interval").valueAsNumber;
    if (
      months.some((m) => !Number.isInteger(m) || m < 1 || m > 12) ||
      !Number.isInteger(interval) ||
      interval < 0
    )
      throw Error("请检查月份与间隔");
    const first = Date.parse(from + "T00:00:00+08:00"),
      end = Date.parse(to + "T23:59:59.999+08:00");
    if (!(first <= end && cloud >= 0 && cloud <= 100))
      throw Error("日期或云量无效");


    draft = {
      sensor:"auto",
      title: selectedAreaTitle(),
      city: +$("city").value,
      method: $("method").selectedIndex,
      values: [...$("xy").querySelectorAll("input")].map(
        (e) => e.valueAsNumber,
      ),
      from,
      to,
      cloud,
      grid: g,
      months,
      interval,
      monthly: $("sampling").selectedIndex === 1,
    };
    $("ok").disabled = true;
    $("note").after(stop);
    const sources=[
      {name:"Sentinel-2",url:endpoint,year:2015,rows:group,items:[]},
      {name:"Landsat",url:landsatCatalog,year:1982,rows:landRows,items:[]}
    ];
    const offset=8*3600000, windows=[];
    for(let start=first;start<=end;){
      const local=new Date(start+offset), month=local.getUTCMonth()+1;
      local.setUTCDate(1);
      local.setUTCMonth(month);
      const next=local.getTime()-offset;
      if(start>=Date.parse("1982-01-01T00:00:00+08:00") &&
          (!months.length || months.includes(month))){
        const label=new Date(start+offset).toISOString().slice(0,7);
        windows.push({start,last:Math.min(end,next-1),label});
      }
      start=next;
    }
    if(!windows.length) throw Error(end < Date.parse("1982-01-01T00:00:00+08:00")
      ? "无可检索月份，目录从 1982 年开始"
      : `所选月份（${months.join("、")}）与可检索日期范围无交集，请调整日期或清空月份`);
    let completed=0,count=0,currentMonth="";
    let nextWindow=0;
    for(const source of sources) source.months=new Map(
      windows.filter(w=>Number(w.label.slice(0,4))>=source.year).map(w=>[w.label,"pending"])
    );
    function progress(){
      if(pages.signal.aborted) return;
      $("note").textContent="正在查 "+currentMonth+" · 已完整查完 "+completed+"/"+windows.length+
        " 个所选月份 · 已读取 "+count+" 个图幅 · "+sources.map(s=>s.name+" "+(s.state||"待查")).join(" / ")+
        " · 关闭将放弃结果";
    }
    const maxParallel=Math.min(4,windows.length);
    async function runWindowWorker(){
      while(!pages.signal.aborted){
        const idx=nextWindow++;
        if(idx>=windows.length) break;
        const {start,last,label}=windows[idx];
        currentMonth=label;
        const available=sources.filter(s=>+label.slice(0,4)>=s.year);
        const running=available;
        if(!running.length) continue;
        running.forEach(s=>{s.months.set(label,"partial");s.state=label+" 查询中";});
        progress();
        let failedAny=false;
        await Promise.all(running.map(async s=>{
          try{
            let next=s.url+"?"+new URLSearchParams({bbox:g.bbox.join(","),
              datetime:new Date(start).toISOString()+"/"+new Date(last).toISOString(),limit:100});
            const seen=new Set();
            while(next){
              const abs=new URL(next,s.url).href;
              if(seen.has(abs)||new URL(abs).origin!==new URL(s.url).origin) throw Error("分页链接异常");
              seen.add(abs);
              const data=await catalogPage(abs,pages.signal);
              if(pages.signal.aborted) return;
              s.items.push(...data.features);
              count+=data.features.length;
              stop.disabled=!count;
              next=data.links?.find(l=>l.rel==="next")?.href;
              s.state=next?label+" 第 "+seen.size+" 页已读":label+" 完成";
              progress();
            }
            s.months.set(label,"complete");
          }catch(error){
            if(pages.signal.aborted) return;
            failedAny=true;
            s.months.set(label,"failed");
            s.lastError=error.message;
            s.state=label+" 失败";
            progress();
          }
        }));
        if(pages.signal.aborted) break;
        if(!failedAny) completed++;
        progress();
      }
    }
    await Promise.all(Array.from({length:maxParallel},runWindowWorker));
    if(ctrl.signal.aborted) return;
    const warnings=[], grouped=[];
    for(const s of sources){
      for(const [state,title] of [["failed","失败"],["partial","未查完"],["pending","未检索"]]){
        const labels=[...s.months].filter(([,v])=>v===state).map(([label])=>label);
        if(!labels.length) continue;
        const example=labels.slice(0,4).join("、")+(labels.length>4?" 等":"");
        warnings.push(s.name+" "+title+" "+labels.length+" 个月（"+example+
          (state==="failed"?"，最近错误 "+s.lastError:"")+"）");
      }
      try{
        const rows=s.rows(s.items);
        if(s.items.length && !rows.length) warnings.push(s.name+" 无兼容图幅");
        for(const row of rows) grouped.push(row);
      }catch(error){warnings.push(s.name+" 分组失败（"+error.message+"）");}
    }
    // Only interval sampling in all-passes mode uses a cloud penalty.
    const score=r=>r.cloud+(isLand(r)?3:0);
    const overCloud=grouped.filter(r=>r.cloud>cloud).length;
    const rank=(a,b)=>Number(gapRisk(a))-Number(gapRisk(b))||score(a)-score(b)||Number(isLand(a))-Number(isLand(b))||a.date.localeCompare(b.date);
    results = grouped.filter(
      (r) =>
        r.cloud <= cloud &&
        (!months.length || months.includes(+r.date.slice(5, 7))),
    );
    let intervalNote = "";
    if ($("sampling").selectedIndex) {
      const { picked, missed } = selectMonthly(results, interval);
      results = picked;
      if (missed.length) intervalNote = " · 因最小间隔未选中 " +
        missed.length + " 个月（" + missed.join("、") + "）";
    } else if (interval) {
      const selected = [];
      for (const r of results.sort(rank))
        if (
          selected.every(
            (j) =>
              Math.abs(Date.parse(r.date) - Date.parse(j.date)) >=
              interval * 86400000,
          )
        )
          selected.push(r);
      results = selected;
    }
    results.sort((a,b)=>a.date.localeCompare(b.date)||rank(a,b));
    $("note").textContent =
      (pages.signal.aborted? "已提前结束 · ":"")+
      "已完整查完 "+completed+"/"+windows.length+" 个月 · "+count+" 个图幅 · "+
      "图幅云量超限已排除 "+overCloud+" 组 · "+
      (warnings.length?"结果不完整："+warnings.join("，")+"，可重新查询 · ":"")+
      (results.length ? "勾选后取图 · " : "无匹配结果，请调整条件重新查询 · ") +
      results.length + " 组过境 · 图幅最大云量，区域覆盖待取图确认" + intervalNote;
    for (const [i, r] of results.entries()) {
      const label = document.createElement("label");
      label.innerHTML = '<input type="checkbox" value="' + i + '">';
      label.append(
        r.date +
          " · " +
          satelliteLabel(r) + (gapRisk(r)?" · 条带缺失风险":"") + (isLand(r)?" · 30 m":" · 10 m") +
          " · " +
          r.tiles.length +
          " 幅 · " +
          r.cloud.toFixed(1) +
          "%",
      );
      $("hits").append(label);
    }
    if (results.length && window.batchUI) batchUI();
  } catch (e) {
    if (!ctrl.signal.aborted)
      $("note").textContent = "查询未完成：" + e.message;
  } finally {
    stop.remove();
    if (!ctrl.signal.aborted) $("ok").disabled = false;
  }
}
function gapRisk(r) {
  return r.id.startsWith("L7_C2_") && r.date >= "2003-05-31";
}
function selectMonthly(rows, interval = 0) {
  // Each prefix keeps the best feasible sequence. The compatible prefix
  // ends before this month and no later than date minus the minimum gap.
  const sorted = rows.slice().sort((a, b) => a.date.localeCompare(b.date));
  const month = (r) => r.date.slice(0, 7);
  const available = new Set(sorted.map(month));
  const best = [{ count: 0, risk: 0, cost: 0, landsat: 0 }];
  const compare = (a, b) =>
    b.count - a.count ||
    a.risk - b.risk ||
    a.landsat - b.landsat ||
    a.cost - b.cost;
  let end = 0;
  for (const row of sorted) {
    const cutoff = Date.parse(row.date) - interval * 86400000;
    while (
      end < sorted.length &&
      month(sorted[end]) < month(row) &&
      Date.parse(sorted[end].date) <= cutoff
    )
      end++;
    const prev = best[end];
    const take = {
      prev,
      row,
      count: prev.count + 1,
      risk: prev.risk + Number(gapRisk(row)),
      cost: prev.cost + row.cloud,
      landsat: prev.landsat + Number(isLand(row)),
    };
    const skip = best[best.length - 1];
    best.push(compare(take, skip) < 0 ? take : skip);
  }
  const picked = [];
  for (let node = best[best.length - 1]; node.row; node = node.prev) {
    picked.push(node.row);
    available.delete(month(node.row));
  }
  return { picked, missed: [...available] };
}
