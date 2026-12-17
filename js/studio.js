const photos = [
  "assets/S2B_MSIL2A_20250414T031519_N0511_R118.jpg",
  "assets/S2C_MSIL2A_20250419T031601_N0511_R118.jpg",
  "assets/S2C_MSIL2A_20250429T031601_N0511_R118.jpg",
];
const $ = (id) => document.getElementById(id),
  days = [14, 19, 29],
  date = (i) => frames[i].date,
  modes = ["影像预览", "双图对比", "四季拼图", "延时视频"],
  ids = [0, 1, 2],
  fav = new Set(),
  off = new Set(),
  active = () => ids.filter((i) => !off.has(i)),
  stat = (k, v) =>
    '<div class="stat"><span>' + k + "</span><b>" + v + "</b></div>";
let now = 0,
  mode = 0,
  filter = 0,
  zoom = 1,
  timer,
  delay = 900,
  toastTimer,
  cut = 50,
  local = false;
function say(s) {
  $("toast").textContent = s;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 2900);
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
function draw() {
  $("filter").innerHTML = buttons(["全部", "收藏", "已排除"], filter, "fil");
  $("modes").innerHTML = buttons(modes, mode, "change");
  $("count").textContent = active().length + "/" + ids.length;
  $("cards").innerHTML =
    ids
      .filter((i) => !filter || (filter === 1 ? fav : off).has(i))
      .map(
        (i) =>
          `<div class="tile ${i === now ? "sel" : ""} ${off.has(i) ? "dim" : ""}" onclick="pick(${i})"><img src="${photos[i]}" alt=""><div><time>${date(i)}</time><small>${frames[i].id.slice(0, 3)} · ${off.has(i) ? "已排除" : "真彩色"}</small></div><span class="sp"></span><button class="flat ${fav.has(i) ? "gold" : ""}" aria-label="收藏 ${date(i)}" onclick="event.stopPropagation();star(${i})">${fav.has(i) ? "★" : "☆"}</button></div>`,
      )
      .join("") || "<small>当前筛选下没有影像</small>";
  $("day").textContent = date(now);
  $("scrub").value = now;
  $("status").textContent = off.has(now) ? "已排除" : "已选用";
  $("rt").textContent = mode ? modes[mode] : "当前影像";
  $("info").innerHTML =
    '<div class="gap">' +
    (mode === 0
      ? stat("拍摄日期", date(now)) +
        stat("卫星", frames[now].id.slice(0, 3)) +
        stat("源图幅", frames[now].tiles) +
        stat(
          "区域云 / 云影",
          frames[now].cloud == null
            ? "未知"
            : frames[now].cloud.toFixed(1) +
                "% / " +
                frames[now].shadow.toFixed(1) +
                "%",
        )
      : mode === 1
        ? stat("对比方式", "左右卷帘") +
          stat("入选帧", active().length + " 张") +
          '<p class="hint">使用入选的首尾两帧。拖动画面中间的分隔线查看变化。</p>'
        : mode === 2
          ? stat("年份", "2025") +
            stat("季节候选", active().length ? "1 / 4" : "0 / 4") +
            '<p class="hint">点击不同四月影像更换春季帧。其他季节暂无素材。</p>'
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
  $("actions").innerHTML =
    `<div class="line"><button style="flex:1" onclick="star(now)">${fav.has(now) ? "★ 已收藏" : "☆ 收藏"}</button><button style="flex:1" onclick="exclude()">${off.has(now) ? "恢复此帧" : "排除此帧"}</button></div>`;
  $("play").innerText = timer ? "Ⅱ" : "▶";
  paint();
}
function paint() {
  let a = active(),
    src = (i) => '<img alt="' + date(i) + '" src="' + photos[i] + '">',
    img = src(now);
  if (mode === 1)
    img =
      a.length < 2
        ? '<div class="empty">至少需要两张入选影像</div>'
        : src(a.at(-1)) +
          `<img id="left" src="${photos[a[0]]}" style="clip-path:inset(0 ${100 - cut}% 0 0)"><div class="labels"><b>${date(a[0])}</b><b>${date(a.at(-1))}</b></div><div class="divider" id="edge" style="left:${cut}%"><b>‹ ›</b></div><input class="compare" aria-label="卷帘分界" type="range" min="0" max="100" value="${cut}" oninput="slide(this.value)">`;
  if (mode === 2)
    img =
      '<div class="quarters">' +
      ["春", "夏", "秋", "冬"]
        .map(
          (s, i) =>
            '<div class="season">' +
            (!i && a.length ? src(a.includes(now) ? now : a[0]) : "暂无影像") +
            "<b>" +
            s +
            "</b></div>",
        )
        .join("") +
      "</div>";
  if (mode === 3 && !a.length) img = '<div class="empty">请先恢复影像</div>';
  $("view").innerHTML =
    '<div class="map" id="map">' +
    img +
    ($("guides").checked ? '<div class="safe"></div>' : "") +
    (local ? '<div class="crop"><b>局部示意</b></div>' : "") +
    "</div>";
  $("chip").textContent =
    zoom === 1
      ? ["RGB · 预览", "WIPE · 预览", "四季 · 预览", "PLAY · 预览"][mode]
      : Math.round(zoom * 100) + "%";
  fit();
}
function fit() {
  let v = $("view"),
    m = $("map");
  if (!m) return;
  const ratio = frames[now].w / frames[now].h;
  let h = Math.min(v.clientHeight, v.clientWidth / ratio);
  m.style.height = h + "px";
  m.style.width = h * ratio + "px";
  m.style.transform = "scale(" + zoom + ")";
}
window.onresize = fit;
function slide(x) {
  cut = +x;
  $("edge").style.left = x + "%";
  $("left").style.clipPath = "inset(0 " + (100 - x) + "% 0 0)";
}
function zoomBy(n) {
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
  zoom = 1;
  if (i === 3 && off.has(now)) now = active()[0] ?? now;
  draw();
}
function pick(i) {
  stop();
  now = i;
  if (mode === 1 || off.has(i)) mode = 0;
  draw();
}
function star(i) {
  fav.has(i) ? fav.delete(i) : fav.add(i);
  draw();
}
function exclude() {
  stop();
  off.has(now) ? off.delete(now) : off.add(now);
  mode = 0;
  draw();
  say(off.has(now) ? "已从作品排除，原图仍保留" : "影像已恢复");
}
function step(n) {
  let a = mode === 3 ? active() : ids;
  if (a.length) pick(a[(a.indexOf(now) + n + a.length) % a.length]);
}
function speed(n) {
  delay = n;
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
    now = a[(a.indexOf(now) + 1) % a.length];
    draw();
  }, delay);
  draw();
}
function modal(title, html, ok, action) {
  stop();
  draw();
  $("dlg").innerHTML =
    '<div class="line"><h2>' +
    title +
    '</h2><button class="flat" onclick="closeDlg()">关闭 ×</button></div>' +
    html +
    '<footer><button onclick="closeDlg()">取消</button><button class="pri" id="ok">' +
    ok +
    "</button></footer>";
  $("ok").onclick = action;
  $("dlg").showModal();
}
function closeDlg() {
  $("dlg").close();
}
$("dlg").onclose = () => {
  local = false;
  paint();
};
const places = [
  ["太原", 112.53, 37.835],
  ["北京", 116.391, 39.907],
  ["上海", 121.474, 31.23],
  ["武汉", 114.305, 30.593],
  ["深圳", 114.057, 22.543],
  ["成都", 104.066, 30.572],
];
function hd() {
  mode = 0;
  zoom = 1;
  local = true;
  modal(
    "一键高清 · 参数预览",
    "<p>" +
      date(now) +
      '　原生 10 m → AI 2.5 m</p><div class="seg" id="region"></div><div class="line gap"><div style="width:90px;height:120px;position:relative;overflow:hidden;border-radius:5px"><img width="90" src="' +
      photos[now] +
      '"><div class="crop" id="box"></div></div><div id="calc" style="flex:1;margin-left:14px"></div></div><div class="note">需要重新读取 B04、B03、B02、B08 原始切片。样例 JPG 不能直接用于模型。<br>原型未检测 GPU，不下载、不执行超分。</div>',
    "查看处理步骤",
    () => {
      $("calc").innerHTML =
        "<p>① 检查设备与缓存<br>② 获取同次过境的四波段数据<br>③ 分块推理并裁去重叠边缘<br>④ 与原图卷帘对比，标注 AI 推断</p>";
    },
  );
  region(0);
}
function region(i) {
  $("box").hidden = !!i;
  local = !i;
  paint();
  $("region").innerHTML = buttons(["局部示意", "整帧"], i, "region");
  $("calc").innerHTML =
    stat("范围", i ? "整帧" : "局部") +
    stat(
      "预计输出",
      current ? "待原始数据确认" : i ? "12000 × 16000" : "5520 × 6400",
    ) +
    stat("模型", "SEN2SRLite ×4");
}
function project() {
  modal(
    "项目与归档",
    "<p>太原城区 · 春季观察</p>" +
      stat("入选 / 已排除", active().length + " / " + off.size) +
      stat("收藏", fav.size + " 张") +
      '<label>归档方式<select id="pack"><option>完整离线包</option><option>轻量配置包</option><option>导入历史项目</option></select></label><div id="detail" class="note">交互演示，不读写本地文件。</div>',
    "查看说明",
    () => {
      $("detail").textContent = [
        "含素材、选片、排版和校验清单，换机可复用。",
        "只含配置及素材引用，换机需重新关联。",
        "支持规划中的 .s2proj.zip 和旧版 frames 目录。",
      ][$("pack").selectedIndex];
    },
  );
}
function output() {
  modal(
    "导出作品 · 预览",
    "<p>" +
      modes[mode] +
      "　·　" +
      active().length +
      " 张可用素材</p><label>格式<select><option>" +
      (mode === 3 ? "MP4 · H.264" : "PNG · 高清图片") +
      '</option><option>JPG 图片序列</option></select></label><label>画幅<select><option>预览　竖图</option><option>9:16　竖屏视频</option><option>16:9　横屏</option><option>2.35:1　公众号封面</option></select></label><div class="note">' +
      (mode === 2
        ? "当前缺少其他季节；正式版需补齐或确认留空。"
        : mode === 1 && active().length < 2
          ? "对比需要两张入选影像。"
          : "保留日期与数据来源，辅助线不进入成品。") +
      "<br>此处仅展示设置，不生成文件。</div>",
    "返回工作台",
    closeDlg,
  );
}
document.onkeydown = (e) => {
  if (
    $("dlg").open ||
    /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) ||
    e.ctrlKey ||
    e.metaKey
  )
    return;
  if (e.key === "ArrowLeft") step(-1);
  if (e.key === "ArrowRight") step(1);
  if (e.key.toLowerCase() === "d") exclude();
  if (e.key === " " && e.target.tagName !== "BUTTON") {
    e.preventDefault();
    star(now);
  }
};
