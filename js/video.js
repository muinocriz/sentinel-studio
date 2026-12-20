let encoderLibPromise;
function encoderLib() {
  if (window.Mediabunny) return Promise.resolve(window.Mediabunny);
  if (!encoderLibPromise) {
    encoderLibPromise = new Promise((ok, no) => {
      const tag = document.createElement("script");
      tag.src = "./vendor/mediabunny.js";
      tag.onload = () => ok(window.Mediabunny);
      tag.onerror = () => {
        tag.remove();
        encoderLibPromise = null;
        no(Error("编码库加载失败"));
      };
      document.head.append(tag);
    });
  }
  return encoderLibPromise;
}
async function addStaticDuration(source, startSec, durationSec, signal) {
  let elapsed = 0;
  while (elapsed < durationSec - 1e-6) {
    signal?.throwIfAborted();
    const dt = Math.min(1, durationSec - elapsed);
    await source.add(startSec + elapsed, dt);
    elapsed += dt;
  }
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
      let writer, art, exportSession;
      try {
        const { rate, lead, tail } = $("container").selectedIndex===2 ? {rate:1,lead:0,tail:0} : opts();
        if (
          !Number.isInteger(rate) ||
          rate < 1 ||
          rate > 15 ||
          ![lead, tail].every((v) => Number.isFinite(v) && v >= 0 && v <= 10)
        )
          throw Error("请检查速度与延长时长");
        exportSession = createExportSession();
        art = artwork(false, exportSession);
        const { canvas, render, ink } = art,
          format = $("container").selectedIndex,
          entries = {};
        let source,
          bytes = 0,
          clockSec = 0,
          lastNote = 0;
        if (format !== 2) {
          ({writer, source} = await videoWriter(canvas, format));
          await writer.start();
        }
        for (const [j, i] of selected.entries()) {
          ctl.signal.throwIfAborted();
          const nowTs = performance.now();
          if (j === 0 || j === selected.length - 1 || nowTs - lastNote >= 80) {
            msg.textContent = "生成中 " + (j + 1) + " / " + selected.length;
            lastNote = nowTs;
          }
          if (j + 1 < selected.length) exportSession.prefetch(selected[j + 1]);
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
            const endSec = (j + 1) / rate + lead + (j === selected.length - 1 ? tail : 0);
            const dur = endSec - clockSec;
            if (dur > 0) await addStaticDuration(source, clockSec, dur, ctl.signal);
            clockSec = endSec;
          }
          exportSession.evict(i);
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
        exportSession?.dispose?.();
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
  const exportSession = createExportSession();
  const layers = [artwork(preview, exportSession), artwork(preview, exportSession)];
  const specs = indices.map(() => ({pair: indices, vertical}));
  let canvas, barSprite, knobSprite;
  const dispose = () => {
    for (const l of layers) l.dispose?.();
    if (barSprite) barSprite.width = 0;
    if (knobSprite) knobSprite.width = 0;
    if (canvas) canvas.width = 0;
    exportSession.dispose();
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
    const length = vertical ? h : w;
    const cross = vertical ? w : h;
    const radius = Math.min(22*unit,length/2,cross/2);
    const line = Math.min(5*unit,length);
    const blur = 6*unit, pad = Math.ceil(blur * 2 + 2);
    // Pre-render divider bar & handle sprites once to avoid per-frame shadowBlur.
    barSprite = document.createElement("canvas");
    barSprite.width = Math.max(1, Math.ceil(line + pad * 2));
    barSprite.height = Math.max(1, Math.ceil(cross + pad * 2));
    const bctx = barSprite.getContext("2d");
    bctx.fillStyle = "#fff";
    bctx.shadowBlur = blur;
    bctx.shadowColor = "#121212";
    bctx.fillRect(pad, pad, line, cross);
    knobSprite = document.createElement("canvas");
    const knobDim = Math.max(1, Math.ceil(radius * 2 + pad * 2));
    knobSprite.width = knobDim;
    knobSprite.height = knobDim;
    const kctx = knobSprite.getContext("2d");
    const kc = knobDim / 2;
    kctx.fillStyle = "#fff";
    kctx.shadowBlur = blur;
    kctx.shadowColor = "#121212";
    kctx.beginPath();
    kctx.arc(kc, kc, radius, 0, 2*Math.PI);
    kctx.fill();
    kctx.shadowBlur = 0;
    kctx.save();
    kctx.translate(kc, kc);
    kctx.scale(direction%2 ? -radius : radius, radius);
    kctx.beginPath();
    kctx.moveTo(-0.25,-0.45);
    kctx.lineTo(0.25,0);
    kctx.lineTo(-0.25,0.45);
    kctx.strokeStyle = "#121212";
    kctx.lineWidth = 0.16;
    kctx.stroke();
    kctx.restore();
    // Draw fixed chrome once; each frame only updates the image region and shadow bleed strips.
    ctx.drawImage(layers[1].canvas, 0, 0);
    const cw = canvas.width, ch = canvas.height;
    const rx0 = Math.max(0, Math.floor(x - pad)), ry0 = Math.max(0, Math.floor(y - pad));
    const rx1 = Math.min(cw, Math.ceil(x + w + pad)), ry1 = Math.min(ch, Math.ceil(y + h + pad));
    const strips = [];
    if (y > ry0) strips.push([rx0, ry0, rx1 - rx0, Math.ceil(y) - ry0]);
    if (ry1 > y + h) strips.push([rx0, Math.floor(y + h), rx1 - rx0, ry1 - Math.floor(y + h)]);
    if (x > rx0) strips.push([rx0, ry0, Math.ceil(x) - rx0, ry1 - ry0]);
    if (rx1 > x + w) strips.push([Math.floor(x + w), ry0, rx1 - Math.floor(x + w), ry1 - ry0]);
    function draw(frame, totalFrames = 90) {
      const t = frame / (totalFrames - 1);
      const pos = length * (direction%2 ? 1-t : t);
      for (const [sx, sy, sw, sh] of strips) {
        if (sw > 0 && sh > 0) ctx.drawImage(layers[1].canvas, sx, sy, sw, sh, sx, sy, sw, sh);
      }
      if (!vertical) {
        if (pos > 0) ctx.drawImage(layers[0].canvas, x, y, pos, h, x, y, pos, h);
        if (w - pos > 0) ctx.drawImage(layers[1].canvas, x + pos, y, w - pos, h, x + pos, y, w - pos, h);
      } else {
        if (pos > 0) ctx.drawImage(layers[0].canvas, x, y, w, pos, x, y, w, pos);
        if (h - pos > 0) ctx.drawImage(layers[1].canvas, x, y + pos, w, h - pos, x, y + pos, w, h - pos);
      }
      const barPos = Math.max(0, Math.min(length - line, pos - line / 2));
      const knobPos = Math.max(radius, Math.min(length - radius, pos));
      ctx.save();
      ctx.translate(x, y);
      if (vertical) ctx.transform(0, 1, 1, 0, 0, 0);
      ctx.drawImage(barSprite, barPos - pad, -pad);
      ctx.drawImage(knobSprite, knobPos - kc, cross / 2 - kc);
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
  let writer, clip, exportSession, outCanvas, currArt, nextArt;
  try {
    const profile = videoProfile();
    const fps = profile.fps;
    let outW, outH;
    if (mode === 1) {
      status.textContent = "正在合成影像…";
      clip = await prepareWipe(indices, () => ctl.signal.aborted, false);
      ctl.signal.throwIfAborted();
      outW = clip.canvas.width; outH = clip.canvas.height;
      const totalFrames = 3 * fps;
      const session = await videoWriter(clip.canvas, fmt === "webm", profile);
      writer = session.writer;
      await writer.start();
      let lastNote = 0;
      for (let i=0;i<totalFrames;i++) {
        ctl.signal.throwIfAborted();
        clip.draw(i, totalFrames);
        const nowTs = performance.now();
        if (i === 0 || i === totalFrames - 1 || nowTs - lastNote >= 80) {
          status.textContent = "正在生成视频 " + (i+1) + " / " + totalFrames;
          lastNote = nowTs;
        }
        await session.source.add(i/fps,1/fps);
      }
    } else {
      if (indices.length < 2 || indices.includes(undefined))
        throw Error("请补齐拼图后导出视频");
      status.textContent = "正在合成影像…";
      const black = $("transition").value === "black";
      const ordered = [...indices].sort((a,b) => date(a).localeCompare(date(b)));
      const sequence = { all: ordered };
      const scenes = [...ordered.map(i => [i]), indices];
      const count = ordered.length;
      exportSession = createExportSession();
      currArt = artwork(false, exportSession);
      nextArt = black ? null : artwork(false, exportSession);
      await currArt.render(scenes[0], null, sequence);
      ctl.signal.throwIfAborted();
      outCanvas = currArt.canvas.cloneNode(false);
      outW = outCanvas.width; outH = outCanvas.height;
      const ctx = outCanvas.getContext("2d");
      const session = await videoWriter(outCanvas, fmt === "webm", profile);
      writer = session.writer;
      await writer.start();
      let lastNote = 0;
      const note = text => {
        const nowTs = performance.now();
        if (nowTs - lastNote >= 80) { status.textContent = text; lastNote = nowTs; }
      };
      for (let s = 0; s <= count; s++) {
        ctl.signal.throwIfAborted();
        if (s === count) {
          status.textContent = "正在生成最终拼图…";
          ctx.drawImage(currArt.canvas, 0, 0);
          await addStaticDuration(session.source, 60 / fps, 30 / fps, ctl.signal);
          break;
        }
        const start = Math.ceil(s * 60 / count);
        const end = Math.ceil((s + 1) * 60 / count);
        const fade = Math.min(6, Math.floor((end - start) / 2));
        const trans = black ? Math.min(3, fade) : fade;
        const holdEnd = end - trans;
        note("正在生成场景 " + (s + 1) + " / " + (count + 1));
        if (holdEnd > start) {
          ctx.drawImage(currArt.canvas, 0, 0);
          await addStaticDuration(session.source, start / fps, (holdEnd - start) / fps, ctl.signal);
        }
        if (black) {
          if (trans > 0) {
            ctx.drawImage(currArt.canvas, 0, 0);
            ctx.fillStyle = "#000";
            ctx.fillRect(...sequence.area);
            await addStaticDuration(session.source, holdEnd / fps, trans / fps, ctl.signal);
          }
          ctl.signal.throwIfAborted();
          await currArt.render(scenes[s + 1], null, sequence);
        } else {
          ctl.signal.throwIfAborted();
          await nextArt.render(scenes[s + 1], null, sequence);
          for (let f = holdEnd; f < end; f++) {
            ctl.signal.throwIfAborted();
            const remaining = end - f;
            ctx.drawImage(currArt.canvas, 0, 0);
            ctx.globalAlpha = (fade - remaining + 1) / (fade + 1);
            ctx.drawImage(nextArt.canvas, 0, 0);
            ctx.globalAlpha = 1;
            await session.source.add(f / fps, 1 / fps);
          }
          const tmp = currArt;
          currArt = nextArt;
          nextArt = tmp;
        }
      }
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
    currArt?.dispose?.();
    nextArt?.dispose?.();
    if (outCanvas) outCanvas.width = 0;
    exportSession?.dispose?.();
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
  const exportSession = createExportSession();
  const layers = scenes.map(() => artwork(preview, exportSession));
  let canvas;
  const dispose = () => {
    for (const l of layers) l.dispose?.();
    if (canvas) canvas.width = 0;
    exportSession.dispose();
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
