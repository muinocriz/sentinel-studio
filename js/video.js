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
      '<label>每秒图片数<input id="speed" type="number" min="1" max="15" value="4"></label></div><div class="row"><label>首帧延长（秒）<input id="lead" type="number" min="0" max="10" value="0"></label><label>末帧延长（秒）<input id="tail" type="number" min="0" max="10" value="1"></label></div><label>导出<select id="container"><option>MP4 · H.264</option><option>WebM · VP9</option><option>JPEG 序列 ZIP</option></select></label>' + exportLayers() + '<small id="fontState" role="status"></small><div class="note" id="estimate" role="status"></div><p id="encoding">按拍摄时间等时播放，观测间隔可能不同。关闭将取消。</p>',
    "生成并下载",
    async () => {
      if(!update() || !outputBudget(true)) return;
      const stem = workExportStem(),
        msg = $("encoding"),
        ctl = new AbortController();
      const onClose = () => ctl.abort();
      $("dlg").addEventListener("close", onClose);
      const task=dialogTask({freeze:true});
      let receipt;
      let writer, art;
      try {
        const { rate, lead, tail } = $("container").selectedIndex===2 ? {rate:1,lead:0,tail:0} : opts();
        if (
          !Number.isInteger(rate) ||
          rate < 1 ||
          rate > 15 ||
          ![lead, tail].every((v) => Number.isFinite(v) && v >= 0 && v <= 10)
        )
          throw Error("请检查速度与延长时长");
        art = artwork();
        const { canvas, render, ink } = art,
          format = $("container").selectedIndex,
          entries = {};
        let source,
          bytes = 0,
          clock = 0;
        if (format !== 2) {
          ({writer, source} = await videoWriter(canvas, format));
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
        const outW = canvas.width, outH = canvas.height;
        if (writer) {
          await writer.finalize();
          ctl.signal.throwIfAborted();
          receipt=download(
            new Blob([writer.target.buffer], {
              type: format ? "video/webm" : "video/mp4",
            }),
            stem + "." + (format ? "webm" : "mp4"),
          );
        } else
          receipt=download(
            new Blob([fflate.zipSync(entries, { level: 0 })], {
              type: "application/zip",
            }),
            stem + "-frames.zip",
          );
        commitOutputSettings();
        msg.textContent = "生成完成";
        task.finish(selected.length+" 张 · "+outW+" × "+outH+" px · "+receipt,"再次下载");
      } catch (e) {
        task.fail(e);
        msg.textContent = e.message;
        if (writer)
          try {
            await writer.cancel();
          } catch {}
      } finally {
        $("dlg").removeEventListener("close", onClose);
        art?.dispose?.();
      }
    },
  );
  prepareExportAI(selected);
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
  $("speed").value = Math.max(1, Math.min(15, Math.round(1000 / delay)));
  function update() {
    updateVideoControls();
    const { rate, lead, tail } = opts();
    const estimate=$("estimate");
    const sequence=$("container").selectedIndex===2;
    for(const id of ["speed","lead","tail"]) $(id).disabled=sequence;
    if(sequence){
      estimate.textContent="JPEG 序列 · "+selected.length+" 张，不使用播放速度和首尾停留时间";
      return true;
    }
    if(!Number.isInteger(rate)||rate<1||rate>15||![lead,tail].every(v=>Number.isFinite(v)&&v>=0&&v<=10)){
      estimate.textContent="每秒图片数须为 1–15 的整数，首尾延长各为 0–10 秒，请补全有效值";
      return false;
    }
    estimate.textContent =
      "时长约 " +
      (selected.length / rate + lead + tail).toFixed(2) +
      " 秒 · 30 fps · " +
      date(selected[0]) +
      " 至 " +
      date(selected.at(-1));
    return true;
  }
  $("dlg").oninput = update;
  update();
}

async function videoWriter(canvas, format, {fps: frameRate, bitrate} = videoProfile()) {
  const m = await encoderLib(),
    codec = format ? "vp9" : "avc";
  if (
    !(await m.canEncodeVideo(codec, {
      width: canvas.width,
      height: canvas.height,
      bitrate,
    }))
  )
    throw Error("浏览器不支持该编码，请降低视频分辨率或切换编码格式");
  const writer = new m.Output({
    format: format ? new m.WebMOutputFormat() : new m.Mp4OutputFormat(),
    target: new m.BufferTarget(),
  });
  const source = new m.CanvasSource(canvas, { codec, bitrate });
  writer.addVideoTrack(source, { frameRate });
  return {writer, source};
}

// Keep both full compositions fixed. Only the image rectangle is wiped.
async function prepareWipe(indices, cancelled, preview) {
  const direction = $("direction").selectedIndex;
  const vertical = direction >= 2;
  const layers = [artwork(preview), artwork(preview)];
  const specs = indices.map(() => ({pair: indices, vertical}));
  let canvas;
  const dispose = () => {
    for (const l of layers) l.dispose?.();
    if (canvas) canvas.width = 0;
  };
  try {
    for (const [k,i] of indices.entries()) {
      if (cancelled?.()) throw new DOMException("已取消", "AbortError");
      await layers[k].render([i], specs[k]);
    }
    const [x,y,w,h] = specs[0].bounds;
    if (specs[1].bounds.some((v,k) => Math.abs(v-specs[0].bounds[k]) > 1))
      throw Error("两张影像画幅不一致，请选择相同画幅的影像");
    canvas = layers[0].canvas.cloneNode(false);
    const ctx = canvas.getContext("2d");
    const unit = Math.min(canvas.width,canvas.height)/1080;
    function draw(frame, totalFrames = 90) {
      const t = frame / (totalFrames - 1);
      const length = vertical ? h : w;
      const pos = length * (direction%2 ? 1-t : t);
      ctx.drawImage(layers[1].canvas,0,0);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x,y,vertical ? w : pos,vertical ? pos : h);
      ctx.clip();
      ctx.drawImage(layers[0].canvas,0,0);
      ctx.restore();
      ctx.save();
      ctx.translate(x,y);
      if (vertical) ctx.transform(0,1,1,0,0,0);
      const cross = vertical ? w : h;
      const radius = Math.min(22*unit,length/2,cross/2);
      const line = Math.min(5*unit,length);
      ctx.fillStyle = "#fff";
      ctx.shadowBlur = 6*unit;
      ctx.shadowColor = "#121212";
      ctx.fillRect(Math.max(0,Math.min(length-line,pos-line/2)),0,line,cross);
      ctx.translate(Math.max(radius,Math.min(length-radius,pos)),cross/2);
      ctx.beginPath();
      ctx.arc(0,0,radius,0,2*Math.PI);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.scale(direction%2 ? -radius : radius,radius);
      ctx.beginPath();
      ctx.moveTo(-0.25,-0.45);
      ctx.lineTo(0.25,0);
      ctx.lineTo(-0.25,0.45);
      ctx.strokeStyle = "#121212";
      ctx.lineWidth = 0.16;
      ctx.stroke();
      ctx.restore();
    }
    return {canvas,draw,dispose};
  } catch (e) {
    dispose();
    throw e;
  }
}

async function exportMotion(indices, stem, fmt) {
  const dialog = $("dlg"), status = $("result");
  const ctl = new AbortController();
  const abort = () => ctl.abort();
  dialog.addEventListener("close",abort);
  const task=dialogTask({freeze:true});
  let writer, clip;
  try {
    status.textContent = "正在合成影像…";
    clip = await prepareMotion(indices, () => ctl.signal.aborted);
    ctl.signal.throwIfAborted();
    const outW = clip.canvas.width, outH = clip.canvas.height;
    const profile = videoProfile();
    const fps = profile.fps;
    const totalFrames = 3 * fps;
    const session = await videoWriter(clip.canvas, fmt === "webm", profile);
    writer = session.writer;
    await writer.start();
    for (let i=0;i<totalFrames;i++) {
      ctl.signal.throwIfAborted();
      clip.draw(i, totalFrames);
      status.textContent = "正在生成视频 " + (i+1) + " / " + totalFrames;
      await session.source.add(i/fps,1/fps);
    }
    await writer.finalize();
    ctl.signal.throwIfAborted();
    const receipt=download(new Blob([writer.target.buffer],{type:"video/"+fmt}),stem+"."+fmt);
    commitOutputSettings();
    status.textContent = "视频生成完成";
    task.finish("3 秒 · "+outW+" × "+outH+" px · "+receipt,"再次下载");
  } catch (error) {
    task.fail(error);
    status.textContent = error.message;
    if (writer) try { await writer.cancel(); } catch {}
  } finally {
    dialog.removeEventListener("close",abort);
    clip?.dispose?.();
  }
}


async function prepareMotion(indices, cancelled, preview = false) {
  if (mode === 1) return prepareWipe(indices, cancelled, preview);
  if (indices.length < 2 || indices.includes(undefined))
    throw Error("请补齐拼图后导出视频");
  const black = $("transition").value === "black";
  // Sort a copy for playback. Keep the manual order for the final grid.
  const ordered = [...indices].sort((a,b) => date(a).localeCompare(date(b)));
  const sequence = { all: ordered };
  const scenes = [...ordered.map(i => [i]), indices];
  const layers = scenes.map(() => artwork(preview));
  let canvas;
  const dispose = () => {
    for (const l of layers) l.dispose?.();
    if (canvas) canvas.width = 0;
  };
  try {
    for (const [k, scene] of scenes.entries()) {
      if (cancelled()) throw new DOMException("已取消", "AbortError");
      await layers[k].render(scene, null, sequence);
    }
    canvas = layers[0].canvas.cloneNode(false);
    const ctx = canvas.getContext("2d");
    function draw(frame) {
      const count=ordered.length;
      const scene=Math.min(count,Math.floor(frame*count/60));
      const start=Math.ceil(scene*60/count), end=Math.ceil((scene+1)*60/count);
      const fade=Math.min(6,Math.floor((end-start)/2));
      const remaining=end-frame;
      ctx.drawImage(layers[scene].canvas, 0, 0);
      if (scene === count) return;
      if (black && remaining <= Math.min(3,fade)) {
        ctx.fillStyle = "#000";
        ctx.fillRect(...sequence.area);
      } else if (!black && remaining <= fade) {
        ctx.globalAlpha = (fade-remaining+1)/(fade+1);
        ctx.drawImage(layers[scene + 1].canvas, 0, 0);
        ctx.globalAlpha = 1;
      }
    }
    return {canvas, draw, dispose};
  } catch (e) {
    dispose();
    throw e;
  }
}
