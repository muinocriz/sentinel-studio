let sceneMap, outline, point, corner;
function mapInit() {
  $("mapFields").insertAdjacentHTML(
    "afterbegin",
    '<div id="geo" style="height:240px;margin:10px 0"></div><div class="line"><small id="mapNote">底图来自 OpenStreetMap，红框为目标网格</small><button id="beginBox">选两个角点</button></div>',
  );
  sceneMap = L.map("geo", { doubleClickZoom: false }).setView(
    [37.835, 112.53],
    10,
  );
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18,
    attribution:
      '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  })
    .on("tileerror", () => {
      if ($("mapNote"))
        $("mapNote").textContent = "底图未加载，仍可直接输入坐标";
    })
    .addTo(sceneMap);
  outline = L.polygon([], {
    color: "#e54935",
    weight: 2,
    interactive: false,
  }).addTo(sceneMap);
  $("beginBox").onclick = () => {
    if (queue) return;
    resetPick();
    point = true;
    $("mapNote").textContent = "单击第一个角，再单击对角。可拖动地图定位。";
  };
  sceneMap.on("click", ({ latlng }) => {
    if (!point || queue) return;
    if (point === true) {
      point = latlng;
      corner = L.circleMarker(latlng, { radius: 5 }).addTo(sceneMap);
      return;
    }
    const values = [
      Math.min(point.lng, latlng.lng),
      Math.max(point.lat, latlng.lat),
      Math.max(point.lng, latlng.lng),
      Math.min(point.lat, latlng.lat),
    ];
    resetPick();
    $("city").value = CUSTOM_AREA;
    $("method").selectedIndex = 2;
    coords(null, values);
    recognizeCenter();
    $("mapNote").textContent = "坐标已回填，请检查取景范围。";
  });
}
function resetPick() {
  if (corner) corner.remove();
  corner = point = null;
}
function mapRefresh(g) {
  if (!sceneMap || !$("mapFields")?.open) return;
  const { l, t, w, h, epsg } = g;
  const inv = proj4("EPSG:4326", zoneCRS(epsg));
  outline.setLatLngs(
    [
      [l, t],
      [l + w, t],
      [l + w, t - h],
      [l, t - h],
    ].map((p) => inv.inverse(p).reverse()),
  );
  sceneMap
    .invalidateSize()
    .fitBounds(outline.getBounds(), { padding: [12, 12], animate: false });
}
let mapLoading = null;
async function mapToggle() {
  if (!$("mapFields")?.open) return;
  if (!sceneMap) {
    if (!mapLoading) mapLoading = ensureLeaflet().finally(() => { mapLoading = null; });
    try {
      await mapLoading;
    } catch (e) {
      if ($("mapFields")?.open) say(e.message);
      return;
    }
    if (!$("mapFields")?.open || !$("dlg")?.open || sceneMap) return;
    mapInit();
  }
  try {
    mapRefresh(currentGrid());
  } catch {}
}
$("dlg").addEventListener("close", () => {
  resetPick();
  sceneMap?.remove();
  sceneMap = outline = null;
});
