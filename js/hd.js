const hdWorkerURL=new URL('hd-worker.js',document.currentScript.src);
function hd(){
  const f=frames[now], g=current?.grid;
  if(!hasSource(f)) return say('请先取回 AWS 影像，样片和本地 RGB 缺少原始波段');
  let worker=null,hash=null;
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
  processingDialog('一键高清 · '+f.date,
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
          $('ok').textContent='补取四波段并推理';
          $('hdCache').textContent='模型已就绪 · '+hash.slice(0,12)+' · 换框无需重新加载';
          $('hdCache').title='SHA-256 '+hash+(quota?.quota?' · 站点可用约 '+Math.floor((quota.quota-quota.usage)/1048576)+' MiB':'');
        }
        const prior=await AI.find(f,roi,hash);
        signal.throwIfAborted();
        if(prior) return await AI.selectResult(f,prior,out,status);
        const {blob,native}=await inferHD(f,roi,run,signal,status);
        status.textContent='正在保存 AI 版本…';
        await AI.save(f,g,roi,hash,blob,native,out,status);
      }finally{controls.disabled=false;}
    },'开始高清推理');
  const area=bindHDRegion(g,photos[now]);
  $('dlg').addEventListener('close',release,{once:true});
  $('hdModel').onchange=()=>{
    resetSession();
    $('hdCache').removeAttribute('title');
    $('processingStatus').textContent='';
    $('derived').replaceChildren();
  };
  if(!navigator.gpu||!isSecureContext) $('processingStatus').textContent='当前环境不支持安全上下文 WebGPU';
}
