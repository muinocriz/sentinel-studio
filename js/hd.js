const hdWorkerURL=new URL('hd-worker.js',document.currentScript.src);
let hdPosition=[50,50];
function hd(){
  const f=frames[now], g=current?.grid;
  if(!hasSource(f)) return say('请先取回 AWS 影像，样片和本地 RGB 缺少原始波段');
  const W=Math.floor(g.w/10),H=Math.floor(g.h/10);
  function area(){
    const all=$('hdArea').selectedIndex===1;
    const w=all?W:Math.min(384,W),h=all?H:Math.min(384,H);
    hdPosition=['hdX','hdY'].map(id=>+$(id).value);
    const [x,y]=hdPosition.map((v,i)=>Math.round(v*(i?H-h:W-w)/100));
    return {l:g.l+x*10,t:g.t-y*10,w:w*10,h:h*10,epsg:g.epsg};
  }
  function describe(){
    const roi=area(), w=roi.w/10,h=roi.h/10;
    $('hdAxes').hidden=$('hdArea').selectedIndex===1;
    $('hdPlan').textContent=w+' × '+h+' → '+w*4+' × '+h*4+
      ' px · 含缓冲原始约 '+((w+32)*(h+32)*8/1048576).toFixed(1)+
      ' MiB，实际流量随分块变化。无推断缓存。'+
      (w>1024||h>1024?'整帧超过实验上限，请选局部。':'');
    $('ok').disabled=w>1024||h>1024||!w||!h||!navigator.gpu||!isSecureContext;
  }
  processingDialog('一键高清 · '+f.date,
    '<fieldset id="hdOptions"><label>范围<select id="hdArea"><option>局部</option><option>整帧</option></select></label>'+
    '<div id="hdAxes">'+['X','Y'].map((axis,i)=>'<label>'+axis+' 位置<input type="range" id="hd'+axis+'" value="'+hdPosition[i]+'"></label>').join('')+'</div>'+
    '<label>可选：使用本地 ONNX 替代默认模型<input type="file" id="hdModel" accept=".onnx"></label></fieldset>'+
    '<p id="hdPlan"></p><small>默认 SEN2SRLite ×4，首次约 3.71 MiB，校验后缓存。自选文件仅限可信 RGBN 反射率模型，输入 1×4×128×128，输出 1×4×512×512。按需从 jsDelivr 加载 ONNX Runtime Web。本地文件不会上传。尚未验证 SEN2SRLite 等价性。</small>',
    async(signal,status,out)=>{
      const file=$('hdModel').files[0], roi=area();
      if(file && file.size>256*1024**2) throw Error('请选择不超过 256 MiB 的 ONNX');
      const worker=new Worker(hdWorkerURL,{type:'module'});
      const controls=$('hdOptions');
      controls.disabled=true;
      function run(data){
        return new Promise((resolve,reject)=>{
          const abort=()=>{worker.terminate();reject(signal.reason);};
          signal.throwIfAborted();
          signal.addEventListener('abort',abort,{once:true});
          worker.onerror=()=>reject(Error('Worker 加载或设备运行失败'));
          worker.onmessage=e=>{
            signal.removeEventListener('abort',abort);
            e.data.error?reject(Error(e.data.error)):resolve(e.data);
          };
          worker.postMessage(data,data.init?[]:[data.buffer]);
        });
      }
      try{
        status.textContent=file?'预检本地模型…':'检查设备并加载 SEN2SRLite ×4，首次需联网…';
        const quota=await navigator.storage?.estimate?.();
        const {hash}=await run({init:true,file});
        signal.throwIfAborted();
        if(!confirm('模型 SHA-256 '+hash+'\n'+(quota?.quota?'站点可用约 '+Math.floor((quota.quota-quota.usage)/1048576)+' MiB。':'')+'补取四波段并推理？')){status.textContent='已取消';return;}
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
      }finally{worker.terminate();controls.disabled=false;}
    },'加载并预检模型');
  $('hdOptions').oninput=describe;
  describe();
  if(!navigator.gpu||!isSecureContext) $('processingStatus').textContent='当前环境不支持安全上下文 WebGPU';
}
