const hdWorkerURL=new URL('hd-worker.js',document.currentScript.src);
let hdPosition=[.5,.5];
function hd(){
  const f=frames[now], g=current?.grid;
  if(!hasSource(f)) return say('请先取回 AWS 影像，样片和本地 RGB 缺少原始波段');
  const W=Math.floor(g.w/10),H=Math.floor(g.h/10);
  const w=Math.min(384,W),h=Math.min(384,H);
  let x=Math.round(hdPosition[0]*(W-w)), y=Math.round(hdPosition[1]*(H-h));
  function area(){
    if($('hdArea').selectedIndex===1) return g;
    return {l:g.l+x*10,t:g.t-y*10,w:w*10,h:h*10,epsg:g.epsg};
  }
  function describe(){
    const roi=area(), width=roi.w/10,height=roi.h/10;
    const [lon,lat]=proj4(zoneCRS(g.epsg),'EPSG:4326',[roi.l+roi.w/2,roi.t-roi.h/2]);
    $('hdAxes').hidden=roi===g;
    Object.assign($('hdRect').style,{left:x/W*100+'%',top:y/H*100+'%',width:w/W*100+'%',height:h/H*100+'%'});
    $('hdGeo').textContent='中心经度 '+lon.toFixed(5)+'° · 纬度 '+lat.toFixed(5)+'° · '+(roi.w*roi.h/1e6).toFixed(2)+' km²';
    const oversized=width>1024||height>1024;
    $('hdPlan').textContent=width+' × '+height+' → '+width*4+' × '+height*4+
      ' px · 含缓冲原始约 '+((width+32)*(height+32)*8/1048576).toFixed(1)+
      ' MiB，实际流量随分块变化。'+(oversized?'整帧超过实验上限，请选局部。':'');
    $('ok').disabled=oversized||!width||!height||!navigator.gpu||!isSecureContext;
  }
  let worker=null,hash=null;
  function release(){
    worker?.terminate();
    worker=null;
    hash=null;
  }
  function resetSession(){
    release();
    $('ok').textContent='加载并预检模型';
    $('hdCache').textContent=$('hdModel').files.length?'使用本地模型，不上传':'默认 SEN2SRLite ×4 · 首次约 3.71 MiB';
  }
  processingDialog('一键高清 · '+f.date,
    '<fieldset id="hdOptions"><label>范围<select id="hdArea"><option>局部</option><option>整帧</option></select></label>'+
    '<div id="hdAxes"><div tabindex="0" id="hdMap" aria-label="移动高清区域，用方向键微调，按住 Shift 加速"><img id="hdImage" draggable="false" alt="当前帧"><div id="hdRect"></div></div><small>点击定位或拖动选框，方向键微调</small></div>'+
    '<div id="hdGeo" aria-live="polite"></div><details><summary>高级设置 · 本地 ONNX</summary>'+
    '<label>选择可信的 RGBN 反射率模型（1×4×128×128 → 1×4×512×512）<input type="file" id="hdModel" accept=".onnx"></label></details></fieldset>'+
    '<p id="hdPlan"></p><b id="hdCache">默认 SEN2SRLite ×4 · 首次约 3.71 MiB</b><br><small>按需从 jsDelivr 加载运行库。尚未验证模型等价性。</small>',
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
          if(!confirm('模型已就绪。补取当前选区的四波段并推理？')){
            status.textContent='已暂停，可调整选区后直接推理';
            return;
          }
        }
        const w=roi.w/10,h=roi.h/10,stride=w+32;
        status.textContent='读取原生四波段…';
        const bands=await readBands(f,{...roi,l:roi.l-160,t:roi.t+160,w:roi.w+320,h:roi.h+320},stride,h+32,['red','green','blue','nir'],signal);
        const canvas=document.createElement('canvas');
        canvas.width=w*4;canvas.height=h*4;
        const ctx=canvas.getContext('2d'),native=document.createElement('canvas');
        native.width=w;native.height=h;
        const original=native.getContext('2d'),image=original.createImageData(w,h);
        const pixel=(arr,i)=>[0,1,2].map(c=>arr[c][i]*850);
        for(let y=0;y<h;y++) for(let x=0;x<w;x++){
          const i=(y+16)*stride+x+16;
          if(Number.isFinite(bands[0][i])) image.data.set([...pixel(bands,i),255],4*(y*w+x));
        }
        original.putImageData(image,0,0);
        let done=0,valid=0;
        for(let y=0;y<h;y+=96) for(let x=0;x<w;x+=96){
          status.textContent='推理 '+(++done)+' / '+Math.ceil(w/96)*Math.ceil(h/96);
          const input=new Float32Array(4*128*128);
          for(let j=0;j<128;j++) for(let i=0;i<128;i++){
            const k=Math.min(h+31,y+j)*stride+Math.min(w+31,x+i);
            for(let c=0;c<4;c++) input[c*16384+j*128+i]=bands[c][k]||0;
          }
          const {values}=await run(input);
          const block=ctx.createImageData(Math.min(96,w-x)*4,Math.min(96,h-y)*4);
          for(let j=0;j<block.height;j++) for(let i=0;i<block.width;i++){
            if(!Number.isFinite(bands[0][(y+16+(j>>2))*stride+x+16+(i>>2)])) continue;
            const k=(j+64)*512+i+64,p=4*(j*block.width+i);
            for(let c=0;c<3;c++) block.data[p+c]=values[c*262144+k]*850;
            block.data[p+3]=255; valid++;
          }
          ctx.putImageData(block,x*4,y*4);
        }
        if(!valid) throw Error('范围内没有有效像元');
        const label='Sentinel-2 原生 10 m，AI 推断至 2.5 m';
        ctx.fillStyle='#102420';ctx.fillRect(0,canvas.height-28,canvas.width,28);
        ctx.fillStyle='white';ctx.font='16px sans-serif';ctx.fillText(label,5,canvas.height-8,canvas.width-10);
        const wrap=document.createElement('div'),slide=document.createElement('input');
        wrap.style.cssText='position:relative;line-height:0';
        native.style.cssText='width:100%;position:absolute;inset:0;image-rendering:pixelated';
        slide.type='range';slide.style.width='100%';slide.setAttribute('aria-label','原图比例');
        slide.oninput=()=>native.style.clipPath='inset(0 '+(100-slide.value)+'% 0 0)';
        slide.oninput();
        presentRaster(canvas,out,f.id+'-AI-'+roi.l+'-'+roi.t+'-'+hash.slice(0,12));
        wrap.append(canvas,native);out.prepend(wrap,slide);
        status.textContent='左原图 · 右 AI 推断 · 模型 '+hash.slice(0,12);
      }finally{controls.disabled=false;}
    },'加载并预检模型');
  const map=$('hdMap'),rect=$('hdRect');
  $('hdImage').src=photos[now];
  function move(left,top){
    if($('hdOptions').disabled) return;
    x=Math.max(0,Math.min(W-w,Math.round(left)));
    y=Math.max(0,Math.min(H-h,Math.round(top)));
    if(W>w) hdPosition[0]=x/(W-w);
    if(H>h) hdPosition[1]=y/(H-h);
    describe();
  }
  function point(e){
    const b=map.getBoundingClientRect();
    return [(e.clientX-b.left)*W/b.width,(e.clientY-b.top)*H/b.height];
  }
  let offset;
  map.onpointerdown=e=>{
    if(!e.isPrimary||e.button!==0||$('hdOptions').disabled) return;
    const [a,b]=point(e);
    offset=e.target===rect?[a-x,b-y]:[w/2,h/2];
    map.setPointerCapture(e.pointerId);
    move(a-offset[0],b-offset[1]);
  };
  map.onpointermove=e=>{
    if(!map.hasPointerCapture(e.pointerId)) return;
    const [a,b]=point(e);
    move(a-offset[0],b-offset[1]);
  };
  map.onkeydown=e=>{
    const d=e.shiftKey?10:1;
    const delta={ArrowLeft:[-d,0],ArrowRight:[d,0],ArrowUp:[0,-d],ArrowDown:[0,d]}[e.key];
    if(delta){e.preventDefault();move(x+delta[0],y+delta[1]);}
  };
  $('hdArea').onchange=describe;
  $('dlg').addEventListener('close',release,{once:true});
  $('hdModel').onchange=()=>{
    resetSession();
    $('hdCache').removeAttribute('title');
    $('processingStatus').textContent='';
    $('derived').replaceChildren();
  };
  describe();
  if(!navigator.gpu||!isSecureContext) $('processingStatus').textContent='当前环境不支持安全上下文 WebGPU';
}
