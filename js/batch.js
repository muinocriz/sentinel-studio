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
  frames = list.sort((a, b) => a.date.localeCompare(b.date));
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
  document.querySelector("h1").textContent = title;
  document.querySelector("h1 + small").textContent = config.grid
    ? config.grid.w / 1000 + " × " + config.grid.h / 1000 + " km"
    : list[0].url
      ? "太原 · 30 × 40 km"
      : "本地素材";
  document.querySelector(".navhint").textContent =
    list[0].date + " — " + list.at(-1).date;
  document.querySelector("aside:last-child .info").textContent =
    "Contains modified Copernicus Sentinel data · " +
    list[0].date.slice(0, 4) +
    "–" +
    list.at(-1).date.slice(0, 4);
  draw();
}
function batchUI() {
  $("batch").innerHTML =
    '<div class="row gap"><button id="all">全选</button><select id="width"><option>720</option><option selected>1080</option><option>1440</option></select><button id="load" class="pri">取图</button></div><label>云量统计<select id="cloudMode"><option value="fast">区域快速估算（约 100 米）</option><option value="full">区域原精度</option><option value="catalog">仅图幅最大云量（跳过 SCL）</option></select></label><div id="progress" class="info"></div><button hidden id="finish">打开成功帧</button>';
  if (current?.grid && JSON.stringify(current.grid) === JSON.stringify(draft.grid))
    $("cloudMode").value = current.cloudMode || "full";
  $("all").onclick = () => {
    let a = [...document.querySelectorAll("#hits input")],
      on = a.some((e) => !e.checked);
    a.forEach((e) => (e.checked = on));
  };
  $("load").onclick = downloadRows;
}
$("dlg").addEventListener("close", () => queue?.abort());
const memory = new Map();
async function downloadRows() {
  if (queue) {
    queue.abort();
    return;
  }
  const rows = [...document.querySelectorAll("#hits input:checked")].map(
    (e) => results[e.value],
  );
  if (!rows.length) {
    $("progress").textContent = "请先勾选日期";
    return;
  }
  const ctrl = (queue = new AbortController()),
    config = { ...draft, width: +$("width").value, cloudMode: $("cloudMode").value },
    list = [],
    errors = [],
    progress = $("progress");
  const fields = [
    ...document.querySelectorAll("#dlg input,#dlg select,#all,#ok"),
  ];
  fields.forEach((e) => (e.disabled = true));
  $("load").textContent = "停止";
  $("finish").hidden = true;
  let cursor = 0;
  async function take(row) {
    const key = JSON.stringify([
      ...(config.cloudMode === 'full' ? [] : [config.cloudMode]),
      config.grid,
      config.width,
      row.tiles.map((t) => t.id),
    ]);
    progress.textContent =
      row.date + " · 已完成 " + list.length + "/" + rows.length;
    try {
      let frame =
        (current?.width === config.width &&
          (current.cloudMode || 'full') === config.cloudMode &&
          JSON.stringify(current.grid) === JSON.stringify(config.grid) &&
          frames.find((f) => f.id === row.id)) ||
        memory.get(key) ||
        (await window.restoreFrame?.(key));
      ctrl.signal.throwIfAborted();
      if (!frame) {
        for (let retry = 0; retry < 2; retry++) {
          try {
            frame = await mosaic(row, config.grid, config.width, ctrl.signal, config.cloudMode);
            break;
          } catch (e) {
            if (retry || ctrl.signal.aborted || e.message.includes("覆盖"))
              throw e;
            await new Promise((r) => setTimeout(r, 1300));
          }
        }
        frame.key = key;
        await window.cacheFrame?.(frame);
      }
      memory.set(key, frame);
      list.push(frame);
    } catch (e) {
      if (ctrl.signal.aborted) return;
      errors.push(row.date + " " + e.message);
    }
    progress.textContent = "已处理 " + (list.length + errors.length) + "/" + rows.length;
  }
  async function consume() {
    while (!ctrl.signal.aborted && cursor < rows.length)
      await take(rows[cursor++]);
  }
  const parallel = navigator.deviceMemory <= 4 ? 2 : 3;
  await Promise.all(Array.from({ length: Math.min(parallel, rows.length) }, consume));
  const order = new Map(rows.map((row, i) => [row.id, i]));
  list.sort((a, b) => order.get(a.id) - order.get(b.id));
  queue = null;
  if (!progress.isConnected) return;
  fields.forEach((e) => (e.disabled = false));
  $("load").textContent = "取图";
  progress.textContent =
    "成功 " +
    list.length +
    " 张，失败 " +
    errors.length +
    " 张。" +
    errors.join("；");
  if (list.length) {
    $("finish").hidden = false;
    $("finish").onclick = () => {
      openDownloads(list, config);
      closeDlg();
    };
  }
}
