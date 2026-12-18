async function encoderLib() {
  if (window.Mediabunny) return window.Mediabunny;
  await new Promise((ok, no) => {
    let tag = document.createElement("script");
    tag.src = "./vendor/mediabunny.js";
    tag.onload = ok;
    tag.onerror = () => no(Error("编码库加载失败"));
    document.head.append(tag);
  });
  return window.Mediabunny;
}
function videoDialog() {
  const selected = active();
  if (selected.length < 2) return say("延时至少需要两张入选帧");
  modal(
    "延时视频 · " + selected.length + " 张",
    '<label>标题<input id="headline" maxlength="80"></label><div class="row">' +
      sizes() +
      '<label>每秒图片数<input id="speed" type="number" min="1" max="15" value="4"></label></div><div class="row"><label>首帧延长（秒）<input id="lead" type="number" min="0" max="10" value="0"></label><label>末帧延长（秒）<input id="tail" type="number" min="0" max="10" value="1"></label></div><label>导出<select id="container"><option>MP4 · H.264</option><option>WebM · VP9</option><option>JPEG 序列 ZIP</option></select></label>' + exportLayers() + '<small id="fontState" role="status"></small><div class="note" id="estimate"></div><p id="encoding">按拍摄时间等时播放，观测间隔可能不同。关闭将取消。</p>',
    "生成并下载",
    async () => {
      const stem = workExportStem(),
        msg = $("encoding"),
        ctl = new AbortController();
      $("dlg").addEventListener("close", () => ctl.abort(), { once: true });
      const fields = [...$("dlg").querySelectorAll("select,input,.osmStyles button,#ok")];
      fields.forEach((e) => (e.disabled = true));
      let writer;
      try {
        const { rate, lead, tail } = opts();
        if (
          !Number.isInteger(rate) ||
          rate < 1 ||
          rate > 15 ||
          ![lead, tail].every((v) => Number.isFinite(v) && v >= 0 && v <= 10)
        )
          throw Error("请检查速度与延长时长");
        const { canvas, render, ink } = artwork(),
          format = $("container").selectedIndex,
          entries = {};
        let source,
          bytes = 0,
          clock = 0;
        if (format !== 2) {
          const m = await encoderLib(),
            codec = format ? "vp9" : "avc",
            bitrate = 5000000;
          if (
            !(await m.canEncodeVideo(codec, {
              width: canvas.width,
              height: canvas.height,
              bitrate,
            }))
          )
            throw Error("浏览器不支持该编码，请尝试小图、WebM 或图片序列");
          writer = new m.Output({
            format: format ? new m.WebMOutputFormat() : new m.Mp4OutputFormat(),
            target: new m.BufferTarget(),
          });
          source = new m.CanvasSource(canvas, { codec, bitrate });
          writer.addVideoTrack(source, { frameRate: 30 });
          await writer.start();
        }
        for (const [j, i] of selected.entries()) {
          ctl.signal.throwIfAborted();
          msg.textContent = "生成中 " + (j + 1) + " / " + selected.length;
          await render([i]);
          const w = canvas.width,
            h = canvas.height,
            c = canvas.getContext("2d");
          c.fillStyle = ink;
          c.fillRect(0, h - 6, (w * (j + 1)) / selected.length, 6);
          if (format === 2) {
            const buf = new Uint8Array(
              await (await canvasBlob(canvas, "image/jpeg")).arrayBuffer(),
            );
            bytes += buf.length;
            if (bytes > 256 * 1024 ** 2)
              throw Error("超过 256 MiB，请分批导出");
            entries[String(j + 1).padStart(5, "0") + "_" + date(i) + ".jpg"] =
              buf;
          } else {
            const until = Math.round(
              ((j + 1) / rate + lead + (j === selected.length - 1 ? tail : 0)) *
                30,
            );
            while (clock < until) {
              ctl.signal.throwIfAborted();
              await source.add(clock++ / 30, 1 / 30);
            }
          }
        }
        ctl.signal.throwIfAborted();
        if (writer) {
          await writer.finalize();
          ctl.signal.throwIfAborted();
          download(
            new Blob([writer.target.buffer], {
              type: format ? "video/webm" : "video/mp4",
            }),
            stem + "." + (format ? "webm" : "mp4"),
          );
        } else
          download(
            new Blob([fflate.zipSync(entries, { level: 0 })], {
              type: "application/zip",
            }),
            stem + "-frames.zip",
          );
        msg.textContent = "生成完成，已请求浏览器下载。";
      } catch (e) {
        msg.textContent = e.message;
        if (writer)
          try {
            await writer.cancel();
          } catch {}
      } finally {
        fields.forEach((e) => (e.disabled = false));
      }
    },
  );
  prepareExportFont().catch(() => {});
  function opts() {
    return {
      rate: $("speed").valueAsNumber,
      lead: $("lead").valueAsNumber,
      tail: $("tail").valueAsNumber,
    };
  }
  $("headline").value =
    design.title ?? document.querySelector("h1").textContent;
  $("speed").value = Math.max(1, Math.round(1000 / delay));
  function update() {
    const { rate, lead, tail } = opts();
    $("estimate").textContent =
      "时长约 " +
      (selected.length / rate + lead + tail).toFixed(2) +
      " 秒 · 30 fps · " +
      date(selected[0]) +
      " 至 " +
      date(selected.at(-1));
  }
  $("dlg").oninput = update;
  update();
}
