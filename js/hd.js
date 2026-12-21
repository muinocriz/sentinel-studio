const hdWorkerURL=new URL('hd-worker.js',document.currentScript.src);
function landModelKey(frame){
  if(!isLand(frame))return null;
  return {5:'L5',7:'L7',8:'OLI',9:'OLI'}[frame.id[1]]||null;
}
function hd(profile){
  const batch=mode===1||mode===2;
  const indices=[...new Set(layout())].filter(i=>frames[i]);
  const available=indices.map(i=>frames[i]).filter(hasSource);
  if(!profile&&available.some(isLand)){
    const mixed=available.some(f=>!isLand(f));
    modal('选择高清模型',
      '<label>本次处理的数据源和倍率<select id="sourceModel">'+
      (available.some(f=>panEligible(f)&&f.panPixels)?'<option value="pan">L7–9 · B8 融合后 ×3（5 m 输出网格，实验）</option>':'')+
      (available.some(landModelKey)?'<option value="auto">Landsat · 内置轻量 ×3 · 10 m 网格（实验）</option>':'')+
      (available.some(panEligible)&&!available.some(f=>panEligible(f)&&f.panPixels)?'<option value="pan">L7–9 · B8 融合后 ×3（5 m 输出网格，实验）</option>':'')+
      '<option value="local">Landsat · 本地 RGBN ×3 · 10 m 网格</option>'+
      '<option value="local160">Landsat · 本地 RGBN ×3 · 160 → 480（需 ONNX）</option>'+
      '<option value="experimental">Landsat · SEN2SRLite ×4 · 7.5 m 网格（跨传感器实验）</option>'+
      (mixed?'<option value="s2">Sentinel-2 · ×4 · 2.5 m 网格</option>':'')+
      '</select></label><p>内置 ×3 仅用同一区域四景模拟 90→30 m 训练，未验证真实 10 m 细节。×4 未针对 Landsat 训练，可能产生虚假地物。像素间距不代表实测分辨率。</p>'+
      (available.some(f=>isLand(f)&&!landModelKey(f))?'<p>Landsat 4 无专用权重，自动模式会跳过。可选本地 ×3 或实验 ×4。</p>':'')+
      (mixed?'<p>每次仅处理选定来源，其他来源请另行处理。</p>':''),
      '下一步 · 选区',()=>hd($('sourceModel').value));
    return;
  }
  const pan=profile==='pan';
  const auto=profile==='auto'||pan;
  const side=profile==='local160'?160:128;
  const land=auto||side===160||profile==='local'||profile==='experimental';
  const scale=(auto||side===160||profile==='local')?3:4,step=pan?15:land?30:10;
  const targets=available.filter(item=>(!pan||panEligible(item))&&isLand(item)===land&&(!auto||landModelKey(item)));
  const f=targets[0], g=current?.grid;
  if(!indices.length) return say('请先选好要处理的影像');
  if(!f) return say('所选影像暂不支持高清');
  const crop=batch?framing.box():null;
  const region=crop && (crop[2]<1||crop[3]<1)?crop:null;
  const skipped=indices.length-targets.length;
  let reference=false, initialized=false;
  let worker=null,hash=null,retry=null,loadedKey=null;
  const unsaved=new Map();
  function rescue(out){
    if(!unsaved.size) return;
    const files=[...unsaved.entries()];
    const note=document.createElement('p');
    note.textContent='以下结果仅在本次会话有效，请立即另存';
    out.append(note);
    for(const [frame,file] of files){
      const button=document.createElement('button');
      button.textContent=frame.date+' · 另存 PNG';
      button.onclick=()=>note.textContent=download(file.blob,file.name);
      out.append(button);
    }
    if(files.length<2) return;
    const all=document.createElement('button');
    all.textContent='打包另存全部临时 PNG';
    all.onclick=async()=>{
      all.disabled=true;
      try{
        if(files.reduce((n,[,f])=>n+f.blob.size,0)>256*1024**2) throw Error('超过 256 MiB，请逐张另存');
        const entries={};
        for(const [i,[,file]] of files.entries()){
          if(!out.isConnected || !$('dlg').open) return;
          entries[(i+1)+'-'+file.name]=new Uint8Array(await file.blob.arrayBuffer());
        }
        await ensureFflate();
        if(out.isConnected && $('dlg').open)
          note.textContent=download(new Blob([fflate.zipSync(entries,{level:0})]),'AI-'+files[0][1].name.slice(0,-4)+'.zip');
      }catch(err){note.textContent=err.message;}
      finally{all.disabled=false;}
    };
    out.append(all);
  }
  function release(){
    worker?.terminate();
    worker=null;
    hash=null;
    loadedKey=null;
  }
  const hint=auto?'按卫星自动选择 ×3 · 单个模型约 34 KiB':scale===3?'请选择本地 RGBN ×3 ONNX':'默认 SEN2SRLite ×4 · 469 KiB，预检失败尝试原版 3.71 MiB';
  function resetSession(){
    release();
    $('ok').textContent='开始高清推理';
    $('hdCache').removeAttribute('title');
    $('hdCache').textContent=$('hdModel').files.length?'使用本地模型，不上传':hint;
  }
  processingDialog('一键高清 · '+(batch?modes[mode]+' · '+targets.length+' 张（单张估算）':f.date),
    '<fieldset id="hdOptions">'+hdRegionForm+
    (side===160?'<p>适用于已转换为 RGB、近红外顺序的四通道 ×3 ONNX。归一化与逆归一化需封装在模型内。未内置 Land2Sent 权重，不能直接读取训练检查点。</p>':'')+
    (pan?'<p>优先在线获取 B8（已授权的 CDSE 可能消耗额度），也可指定本地同景 B8。单边上限 37.5 km。仅 RGB 注入可用细节，缺口保留重采样值。内置模型未针对融合输入训练，5 m 为输出间距。</p><label>本地 Collection 2 B8.TIF（可选，多选）<input type="file" multiple id="hdPanFiles" accept=".tif,.tiff"></label>':'')+
    '<div id="hdGeo" aria-live="polite"></div><details ' + (auto?"hidden":scale===3?"open":"") + '><summary>本地 ONNX · ×'+scale+'</summary>'+
    '<label>选择可信的 RGBN 反射率模型（1×4×'+side+'×'+side+' → 1×4×'+(side*scale)+'×'+(side*scale)+'）<input type="file" id="hdModel" accept=".onnx"></label></details></fieldset>'+
    '<p id="hdPlan"></p><b id="hdCache">'+hint+'</b><br><small>点击开始后自动预检、补取四波段并推理。关闭可取消。运行库由 jsDelivr 提供。尚未验证模型等价性。</small>',
    async(signal,status,out)=>{
      const file=$('hdModel').files[0], roi=area();
      if(side===160)roi.inputSide=side;
      if(pan&&Math.max(roi.w,roi.h)>37500)throw Error('B8 融合请缩小至单边 37.5 km 以内');
      if(!auto&&scale===3&&!file) throw Error("请先选择本地四波段 ×3 ONNX 模型");
      if(file && file.size>256*1024**2) throw Error('请选择不超过 256 MiB 的 ONNX');
      const controls=$('hdOptions');
      controls.disabled=true;
      function run(data){
        return new Promise((resolve,reject)=>{
          const abort=()=>{release();reject(signal.reason);};
          signal.throwIfAborted();
          signal.addEventListener('abort',abort,{once:true});
          const failed=error=>{
            signal.removeEventListener('abort',abort);
            if(!signal.aborted) resetSession();
            reject(error);
          };
          worker.onerror=()=>failed(Error('Worker 加载或设备运行失败，请重试'));
          worker.onmessage=e=>{
            if(e.data.progress){
              if(!signal.aborted) $('hdCache').textContent=e.data.progress;
              return;
            }
            if(e.data.deviceLost){
              failed(Error('WebGPU 设备已丢失，请重试 · '+e.data.deviceLost));
              return;
            }
            signal.removeEventListener('abort',abort);
            e.data.error?failed(Error(e.data.error)):resolve(e.data);
          };
          try{worker.postMessage(data,data.init?[]:data.patch?[data.input.buffer,data.patch.mask.buffer]:[data.buffer]);}catch(e){failed(e);}
        });
      }
      const lookahead=new AbortController();
      const stopAhead=()=>lookahead.abort();
      signal.addEventListener('abort',stopAhead,{once:true});
      const started=performance.now();
      const timing=run.timing={read:0,tiles:0,png:0,skipped:0};
      function elapsed(){
        const seconds=ms=>(ms/1000).toFixed(1)+' 秒';
        return ' · 总用时 '+seconds(performance.now()-started)+' · 读带等待 '+seconds(timing.read)+
          ' · 图块推理与回传 '+seconds(timing.tiles)+' · PNG 提交与等待 '+seconds(timing.png)+
          (timing.skipped?' · 跳过空块 '+timing.skipped:'');
      }
      async function ensureModel(frame){
        const key=auto?landModelKey(frame):null;
        if(auto&&!key)throw Error('缺少该传感器的模型');
        if(key!==loadedKey){hash=null;loadedKey=null;}
        if(!hash){
          signal.throwIfAborted();
          worker ??= new Worker(hdWorkerURL,{type:'module'});
          status.textContent=file?'预检本地模型…':auto?'预检 '+satelliteLabel(frame)+' ×3…':'检查设备并加载 SEN2SRLite ×4，首次需联网…';
          const quota=await navigator.storage?.estimate?.().catch(()=>null);
          signal.throwIfAborted();
          try{
            ({hash}=await run({init:true,file,scale,key,side,reference}));
          }catch(error){
            signal.throwIfAborted();
            // Only switch before the first successful initialization in this selection.
            if(file||scale!==4||reference||initialized) throw error;
            status.textContent='优化版预检失败，尝试原版 SEN2SRLite ×4…';
            worker=new Worker(hdWorkerURL,{type:'module'});
            try{
              ({hash}=await run({init:true,scale,key,side,reference:true}));
              reference=true;
            }catch(fallback){
              signal.throwIfAborted();
              throw Error('优化版：'+error.message+' · 原版：'+fallback.message);
            }
          }
          initialized=true;
          loadedKey=key;
          signal.throwIfAborted();

          $('hdCache').textContent=(file?'本地 · ':auto?key+' ×3 · ':reference?'已回退原版 ×4 · ':'优化版 ×4 · ')+'模型已就绪 · '+hash.slice(0,12)+' · 换框无需重新加载';
          $('hdCache').title='SHA-256 '+hash+(quota?.quota?' · 站点可用约 '+Math.floor((quota.quota-quota.usage)/1048576)+' MiB':'');
        }
      }
      try{
        async function generate(frame,progress,output){
          let detail;
          if(pan){
            progress.textContent='匹配同日全色波段…';
            detail=await panDetail(frame,roi,signal,[...$('hdPanFiles').files]);
            if(!detail.gains)throw Error((detail.reason||'没有 B8')+'，可改用本地 B8 或常规 ×3');
          }
          const {blob,native,previews}=await inferHD(frame,roi,run,signal,progress,detail);
          try{
            signal.throwIfAborted();
            progress.textContent='正在保存 AI 版本…';
            return await AI.save(frame,g,roi,hash,blob,native,output,status,previews);
          }finally{
            native.width=0;
          }
        }
        if(batch){
          let reused=0,created=0,temporary=0;
          const signature=JSON.stringify([roi,profile]);
          const isRetry=retry?.signature===signature;
          if(!isRetry) unsaved.clear();
          const work=isRetry ? retry.frames : targets;
          const remaining=new Set(work), failures=[];
          retry=null;
          for(const [i,frame] of work.entries()){
            signal.throwIfAborted();
            const label=(i+1)+'/'+work.length+' · '+frame.date;
            const progress={set textContent(value){status.textContent=label+' · '+value;}};
            progress.textContent='检查已有版本…';
            try{
              await ensureModel(frame);
              const prior=pan&&$("hdPanFiles").files.length?null:await AI.find(frame,roi,hash,true);
              signal.throwIfAborted();
              let saved;
              if(prior){
                saved=await AI.selectResult(frame,prior,null,status);
                reused++;
              }else{
                const upcoming=work[i+1];
                run.prepareNext=()=>{
                  if(!upcoming||isLand(upcoming)||lookahead.signal.aborted)return;
                  const task=hdPrepareNext(upcoming,roi,hash,lookahead.signal).catch(()=>null);
                  run.prefetch={frame:upcoming,task};
                };
                saved=await generate(frame,progress,null);
                created++;
              }
              remaining.delete(frame);
              if(!saved) unsaved.set(frame,AI.selectedFile(frame));
              else unsaved.delete(frame);
            }catch(error){
              run.prefetch=null;
              signal.throwIfAborted();
              failures.push(label+' '+error.message);
              if(!worker && !auto) break;
            }
          }
          if(remaining.size) retry={signature,frames:[...remaining]};
          temporary=unsaved.size;
          rescue(out);
          const pending=remaining.size-failures.length;
          status.textContent='新增 '+created+' 张 · 跳过并复用 '+reused+' 张'+
            (skipped?' · 未适配或其他来源 '+skipped+' 张':'')+
            (temporary?' · '+temporary+' 张未写入本机，请及时另存':'')+
            (pending?' · 未处理 '+pending+' 张':'')+
            (failures.length?' · 失败 '+failures.join('，'):'');
          status.textContent+=elapsed();
          if(!created && !reused) throw Error(status.textContent);
          const warning=!!(temporary||pending||skipped||failures.length);
          return {warning,repeat:retry?'重试失败及未处理项':'继续超清',summary:(warning?'请核对结果':'批量超清完成')+' · '+status.textContent};
        }
        await ensureModel(f);
        const prior=pan&&$("hdPanFiles").files.length?null:await AI.find(f,roi,hash);
        signal.throwIfAborted();
        const saved=prior ? await AI.selectResult(f,prior,out,status) : await generate(f,status,out);
        if(scale===4)status.textContent+=elapsed();
        return {warning:!saved};
      }finally{
        signal.removeEventListener('abort',stopAhead);
        stopAhead();
        run.prefetch=null;
        controls.disabled=false;
        if(batch && frames.includes(f))draw();
      }
    },'开始高清推理');
  const area=bindHDRegion(g,photos[frames.indexOf(f)],region,step,scale,side);
  $('dlg').addEventListener('close',release,{once:true});
  $('hdModel').onchange=()=>{
    reference=false;
    initialized=false;
    retry=null;
    resetSession();
    $('hdCache').removeAttribute('title');
    $('processingStatus').textContent='';
    $('derived').replaceChildren();
  };
  if(pan)$('hdPanFiles').onchange=$('hdModel').onchange;
  if(!navigator.gpu||!isSecureContext) $('processingStatus').textContent='当前环境不支持安全上下文 WebGPU';
}
