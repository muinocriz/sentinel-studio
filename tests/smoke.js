(() => {
  const g = gridFor(0, [112.53, 37.835, 30, 40]);
  if (g.w !== 30000 || g.h !== 40000 || g.epsg !== 32649) throw Error("UTM");
  const items = ["T49SFB", "T49SFC"].map((tile) => ({
    id: tile,
    properties: {
      "s2:product_uri":
        "S2C_MSIL2A_20250419T031601_N0511_R118_" + tile + "_20250419.SAFE",
      datetime: "2025-04-19T03:16:01Z",
      "eo:cloud_cover": 2,
    },
    assets: { visual: {} },
  }));
  if (group(items)[0].tiles.length !== 2) throw Error("pair");
  const count = active().length;
  exclude();
  exclude();
  if (count !== active().length) throw Error("restore");
  console.info("Sentinel Studio smoke OK");
})();
