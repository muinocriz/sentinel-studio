const hdWorkerURL=new URL('hd-worker.js',document.currentScript.src);
function hd(){
  const batch=mode===1||mode===2;
  const indices=[...new Set(layout())].filter(i=>frames[i]);
  const targets=indices.filter(i=>hasSource(frames[i])&&!isLand(frames[i])).map(i=>frames[i]);
  const f=targets[0], g=current?.grid;
  if(!indices.length) return say('请先选好要处理的影像');
  if(!f) return say('所选影像暂不支持高清');
  const crop=batch?framing.box():null;
  const region=crop && (crop[2]<1||crop[3]<1)?crop:null;
  const skipped=indices.length-targets.length;
  let worker=null,hash=null,retry=null;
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
  }
  function resetSession(){
    release();
    $('ok').textContent='开始高清推理';
    $('hdCache').removeAttribute('title');
    $('hdCache').textContent=$('hdModel').files.length?'使用本地模型，不上传':'默认 SEN2SRLite ×4 · 首次约 3.71 MiB';
  }
  processingDialog('一键高清 · '+(batch?modes[mode]+' · '+targets.length+' 张（单张估算）':f.date),
    '<fieldset id="hdOptions">'+hdRegionForm+
    '<div id="hdGeo" aria-live="polite"></div><details><summary>高级设置 · 本地 ONNX</summary>'+
    '<label>选择可信的 RGBN 反射率模型（1×4×128×128 → 1×4×512×512）<input type="file" id="hdModel" accept=".onnx"></label></details></fieldset>'+
    '<p id="hdPlan"></p><b id="hdCache">默认 SEN2SRLite ×4 · 首次约 3.71 MiB</b><br><small>点击开始后自动预检、补取四波段并推理。关闭可取消。运行库由 jsDelivr 提供。尚未验证模型等价性。</small>',
    async(signal,status,out)=>{
      const file=$('hdModel').files[0], roi=area();
      if(file && file.size>256*1024**2) throw Error('请选择不超过 256 MiB 的 ONNX');
      worker ??= new Worker(hdWorkerURL,{type:'module'});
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
            signal.removeEventListener('abort',abort);
            e.data.error?failed(Error(e.data.error)):resolve(e.data);
          };
          try{worker.postMessage(data,data.init?[]:[data.buffer]);}catch(e){failed(e);}
        });
      }
      try{
        if(!hash){
          status.textContent=file?'预检本地模型…':'检查设备并加载 SEN2SRLite ×4，首次需联网…';
          const quota=await navigator.storage?.estimate?.().catch(()=>null);
          ({hash}=await run({init:true,file}));
          signal.throwIfAborted();

          $('hdCache').textContent='模型已就绪 · '+hash.slice(0,12)+' · 换框无需重新加载';
          $('hdCache').title='SHA-256 '+hash+(quota?.quota?' · 站点可用约 '+Math.floor((quota.quota-quota.usage)/1048576)+' MiB':'');
        }
        async function generate(frame,progress,output){
          const {blob,native,previews}=await inferHD(frame,roi,run,signal,progress);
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
          const signature=JSON.stringify([roi,hash]);
          const work=retry?.signature===signature ? retry.frames : targets;
          const remaining=new Set(work), failures=[];
          retry=null;
          for(const [i,frame] of work.entries()){
            signal.throwIfAborted();
            const label=(i+1)+'/'+work.length+' · '+frame.date;
            const progress={set textContent(value){status.textContent=label+' · '+value;}};
            progress.textContent='检查已有版本…';
            try{
              const prior=await AI.find(frame,roi,hash,true);
              signal.throwIfAborted();
              let saved;
              if(prior){
                saved=await AI.selectResult(frame,prior,null,status);
                reused++;
              }else{
                saved=await generate(frame,progress,null);
                created++;
              }
              remaining.delete(frame);
              if(!saved) unsaved.set(frame,AI.selectedFile(frame));
              else unsaved.delete(frame);
            }catch(error){
              signal.throwIfAborted();
              failures.push(label+' '+error.message);
              if(!worker) break;
            }
          }
          if(remaining.size) retry={signature,frames:[...remaining]};
          temporary=unsaved.size;
          rescue(out);
          const pending=remaining.size-failures.length;
          status.textContent='新增 '+created+' 张 · 跳过并复用 '+reused+' 张'+
            (skipped?' · 缺少波段 '+skipped+' 张':'')+
            (temporary?' · '+temporary+' 张未写入本机，请及时另存':'')+
            (pending?' · 未处理 '+pending+' 张':'')+
            (failures.length?' · 失败 '+failures.join('，'):'');
          if(!created && !reused) throw Error(status.textContent);
          const warning=!!(temporary||pending||skipped||failures.length);
          return {warning,repeat:retry?'重试失败及未处理项':'继续超清',summary:(warning?'请核对结果':'批量超清完成')+' · '+status.textContent};
        }
        const prior=await AI.find(f,roi,hash);
        signal.throwIfAborted();
        const saved=prior ? await AI.selectResult(f,prior,out,status) : await generate(f,status,out);
        return {warning:!saved};
      }finally{controls.disabled=false;if(batch && frames.includes(f)) draw();}
    },'开始高清推理');
  const area=bindHDRegion(g,photos[frames.indexOf(f)],region);
  $('dlg').addEventListener('close',release,{once:true});
  $('hdModel').onchange=()=>{
    retry=null;
    resetSession();
    $('hdCache').removeAttribute('title');
    $('processingStatus').textContent='';
    $('derived').replaceChildren();
  };
  if(!navigator.gpu||!isSecureContext) $('processingStatus').textContent='当前环境不支持安全上下文 WebGPU';
}
