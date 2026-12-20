// Streaming tile-band inference shared across Sentinel-2 and Landsat super-resolution.
// PNG encoding lives in DOM-free js/hd-png.js.
const HD_LIMIT=16384;
function hdSurface(w,h){
  const c=document.createElement('canvas');
  c.width=w;c.height=h;
  const ctx=c.getContext('2d',{willReadFrequently:true});
  if(!ctx) throw Error('无法分配绘图缓冲，请缩小范围');
  return ctx;
}
function hdBudget(roi){
  const {step=10,scale=4}=roi;
  const w=Math.ceil(roi.w/step),h=Math.ceil(roi.h/step);
  const width=Math.round(roi.w*scale/step),height=Math.round(roi.h*scale/step);
  const blocks=Math.ceil(w/96)*Math.ceil(h/96);
  const pad=(roi.inputSide||128)-96;
  const raw=(w+pad)*(h+pad*Math.ceil(h/384))*8;
  const bandBytes=(w+pad)*(Math.min(h,384)+pad)*16;
  const stripRows=Math.min(height,96*scale);
  const stripBytes=width*stripRows*4;
  const low=isLowMemoryDevice();
  const extra=(low?8:32)*1024**2+
    (low&&bandBytes>=8*1024**2?0:bandBytes)+(low&&width>4096?0:stripBytes);
  const buffers=bandBytes+w*h*4+stripBytes+extra;
  return {w,h,width,height,blocks,raw,buffers};
}
async function inferHD(f,roi,run,signal,status,detail){
  const {w,h,width,height}=hdBudget(roi);
  if(width>HD_LIMIT||height>HD_LIMIT||width<4||height<4)
    throw Error('输出尺寸超出支持范围');
  const {scale=4}=roi;
  // Probe the exact native canvas and optional preview downsample strip.
  const surfaces=[];
  function allocate(cols,rows){
    const ctx=hdSurface(cols,rows);
    surfaces.push(ctx.canvas);
    ctx.fillRect(cols-1,rows-1,1,1);
    if(ctx.isContextLost?.() || ctx.getImageData(cols-1,rows-1,1,1).data[3]!==255)
      throw Error('画布读写失败');
    ctx.clearRect(cols-1,rows-1,1,1);
    return ctx;
  }
  try{
    status.textContent='检查原图与条带缓冲…';
    let original,strip;
    try{
      original=allocate(w,h);
      if(Math.max(width,height)>320) strip=allocate(width,Math.min(height,96*scale));
    }catch(error){
      throw Error('无法创建或读写高清工作画布，请缩小范围。'+error.message,{cause:error});
    }
    const {blob,previews}=await renderHDStripes(f,roi,run,signal,status,original,strip,detail);
    surfaces.shift(); // Caller releases the native canvas after saving.
    return {blob,previews,native:original.canvas};
  }finally{
    for(const canvas of surfaces) canvas.width=0;
  }
}
// Share the exact stripe geometry between speculative and normal reads.
function hdReadStripe(f,roi,sy,sources,signal,readRange){
  const {w,h}=hdBudget(roi);
  const pad=(roi.inputSide||128)-96,halo=pad/2,step=roi.step;
  const rows=Math.min(h-sy,384);
  return readBands(f,{...roi,l:roi.l-halo*step,t:roi.t+(halo-sy)*step,w:(w+pad)*step,h:(rows+pad)*step},
    w+pad,rows+pad,['red','green','blue','nir'],signal,step,sources,readRange);
}
async function hdPrepareNext(frame,roi,hash,signal){
  if(await AI.find(frame,roi,hash,true))return null;
  signal.throwIfAborted();
  const sources=await sourceItems(frame,current.grid,signal);
  signal.throwIfAborted();
  const low=isLowMemoryDevice();
  const readRange=hdRangeReader((low?8:32)*1024**2);
  const bands=await hdReadStripe(frame,roi,0,sources,signal,readRange);
  return {sources,bands,readRange};
}
async function renderHDStripes(f,roi,run,signal,status,original,strip,detail){
  const {w,h,width,height,blocks}=hdBudget(roi);
  const {step,scale=4,inputSide:side=128}=roi;
  const pad=side-96,halo=pad/2;
  const controller=new AbortController();
  const cancel=()=>controller.abort(signal.reason);
  signal.throwIfAborted();
  const lookup=performance.now();
  let prepared=run.prefetch?.frame===f?await run.prefetch.task:null;
  run.prefetch=null;
  signal.throwIfAborted();
  const sources=prepared?.sources||await sourceItems(f,current.grid,signal);
  run.timing.read+=performance.now()-lookup;
  signal.throwIfAborted();
  const low=isLowMemoryDevice();
  const readRange=prepared?.readRange||hdRangeReader((low?8:32)*1024**2);
  let writer;
  const longest=Math.max(width,height);
  // Downsample from live strips before PNG assembly, never decode the result here.
  const levels=[];
  for(const [name,limit] of [['preview',2048],['thumb',320]]){
    if(longest<=limit) continue;
    try{
      const k=limit/longest;
      const ctx=hdSurface(Math.max(1,Math.round(width*k)),Math.max(1,Math.round(height*k)));
      ctx.imageSmoothingQuality='high';
      levels.push({ctx,name});
    }catch{ /* Optional display cache. */ }
  }
  signal.addEventListener('abort',cancel,{once:true});
  try{
    if((low&&width>4096)&&typeof CompressionStream==='undefined'&&typeof fflate==='undefined') await ensureFflate();
    writer=(!low||width<=4096)?await hdBackgroundPNG(width,height,signal):hdPNG(width,height);
    signal.throwIfAborted();
    const previews={};
    const stride=w+pad;
    let done=0,valid=0,fused=0,skippedBlocks=0;
    const ahead=!low||(w+pad)*(384+pad)*16<8*1024**2;
    function read(sy){
      if(!sy&&prepared){
        const {bands}=prepared;
        prepared=null;
        return Promise.resolve({bands});
      }
      return hdReadStripe(f,roi,sy,sources,controller.signal,readRange)
        .then(bands=>({bands}),error=>({error}));
    }
    let pending,spare,spareStrip;
    const maxStripBytes=width*Math.min(height,96*scale)*4;
    for(let sy=0;sy<h;sy+=384){
      const rows=Math.min(h-sy,384);
      status.textContent='读取四波段 · '+(sy/384+1)+' / '+Math.ceil(h/384);
      const readStart=performance.now();
      const loaded=await (pending||read(sy));
      run.timing.read+=performance.now()-readStart;
      signal.throwIfAborted();
      if(loaded.error)throw loaded.error;
      const {bands}=loaded;
      pending=ahead&&sy+384<h?read(sy+384):null;
      if(!low&&sy+384>=h)run.prepareNext?.();
      if(detail){
        // Apply the same gain to overlapping context rows to prevent stripe seams.
        for(let j=0;j<rows+pad;j++){
          const y=sy+j-halo;
          if(y<0||y>=detail.height)continue;
          for(let x=0;x<detail.width;x++){
            const value=detail.gains[y*detail.width+x],i=j*stride+x+halo;
            if(!value||!Number.isFinite(bands[0][i]))continue;
            const k=value/128;
            bands[0][i]*=k;bands[1][i]*=k;bands[2][i]*=k;
            fused++;
          }
        }
      }
      const image=original.createImageData(w,rows),origData=image.data;
      const b0=bands[0],b1=bands[1],b2=bands[2];
      for(let y=0;y<rows;y++){
        const rowOff=(y+halo)*stride+halo, pOff=y*w*4;
        for(let x=0;x<w;x++){
          const i=rowOff+x;
          if(!Number.isFinite(b0[i])) continue;
          const p=pOff+x*4;
          origData[p]=b0[i]*850;origData[p+1]=b1[i]*850;origData[p+2]=b2[i]*850;origData[p+3]=255;
          valid++;
        }
      }
      original.putImageData(image,0,sy);
      const planeSize=side*side;
      for(let y=0;y<rows;y+=96){
        const bh=Math.min(96,rows-y),n=Math.min(bh*scale,height-(sy+y)*scale);
        const stripLen=width*n*4;
        let stripBuf;
        if(spareStrip && spareStrip.byteLength===stripLen){
          stripBuf=spareStrip;
          stripBuf.fill(0);
          spareStrip=null;
        }else{
          stripBuf=new Uint8ClampedArray(stripLen);
        }
        // Prepare one input while the model is busy; skip tiles with zero valid pixels.
        const prepare=x=>{
          const bw=Math.min(96,w-x),mask=new Uint8Array(bw*bh);
          let hasValid=0;
          for(let j=0;j<bh;j++){
            const rowOff=(y+halo+j)*stride+x+halo, mOff=j*bw;
            for(let i=0;i<bw;i++){
              if(Number.isFinite(b0[rowOff+i])){mask[mOff+i]=1;hasValid=1;}
            }
          }
          if(!hasValid) return {empty:true,bw};
          const input=spare||new Float32Array(4*planeSize);
          spare=null;
          for(let j=0;j<side;j++){
            const row=Math.min(rows+pad-1,y+j)*stride, pRow=j*side;
            for(let i=0;i<side;i++){
              const k=row+Math.min(w+pad-1,x+i),p=pRow+i;
              input[p]=b0[k]||0;
              input[planeSize+p]=b1[k]||0;
              input[2*planeSize+p]=b2[k]||0;
              input[3*planeSize+p]=bands[3][k]||0;
            }
          }
          return {input,patch:{bw,bh,mask,scale}};
        };
        let next=prepare(0);
        for(let x=0;x<w;x+=96){
          signal.throwIfAborted();
          status.textContent='推理 '+(++done)+' / '+blocks+' · '+Math.floor((done-1)*100/blocks)+'%';
          const cur=next;
          if(cur.empty){
            skippedBlocks++;
            next=x+96<w?prepare(x+96):null;
            continue;
          }
          const tileStart=performance.now();
          const task=run(cur);
          try{next=x+96<w?prepare(x+96):null;}
          catch(error){await task;throw error;}
          const {pixels,input}=await task;
          run.timing.tiles+=performance.now()-tileStart;
          if(input) spare=input;
          // Blit tile RGBA directly into stripBuf without 2D Canvas put/get round-trip.
          const tw=cur.patch.bw*scale, th=Math.min(bh*scale,n);
          const copyCols=Math.min(tw,width-x*scale);
          if(copyCols>0){
            const srcStride=tw*4, copyBytes=copyCols*4, dstStride=width*4, xOff=x*scale*4;
            for(let r=0;r<th;r++){
              stripBuf.set(pixels.subarray(r*srcStride,r*srcStride+copyBytes),r*dstStride+xOff);
            }
          }
        }
        if(levels.length && strip){
          strip.putImageData(new ImageData(stripBuf,width,n),0,0);
          for(const level of levels){
            if(level.failed) continue;
            const {ctx}=level,c=ctx.canvas;
            const start=(sy+y)*scale;
            const top=Math.round(start*c.height/height),end=Math.round((start+n)*c.height/height);
            if(end<=top) continue;
            try{ctx.drawImage(strip.canvas,0,0,width,n,0,top,c.width,end-top);}
            catch{level.failed=true;}
          }
        }
        const pngStart=performance.now();
        const returned=await writer.append(stripBuf,n);
        if(returned && returned.byteLength===maxStripBytes) spareStrip=returned;
        run.timing.png+=performance.now()-pngStart;
      }
    }
    if(detail&&!fused)throw Error('B8 与有效彩色像素无重叠');
    if(!valid) throw Error('范围内没有有效像元');
    signal.throwIfAborted();
    const flush=performance.now();
    const blob=await writer.finish();
    run.timing.png+=performance.now()-flush;
    run.timing.skipped=skippedBlocks;
    for(const {ctx,name,failed} of levels){
      if(failed || ctx.isContextLost?.()) continue;
      try{previews[name]=await canvasBlob(ctx.canvas);}catch{ /* Full PNG still usable. */ }
    }
    return {blob,previews};
  }finally{
    writer?.stop?.();
    signal.removeEventListener('abort',cancel);
    controller.abort();
    for(const {ctx} of levels) ctx.canvas.width=0;
  }
}
// One pending stripe at most. If startup fails, keep the synchronous writer.
async function hdBackgroundPNG(width,height,signal){
  let worker,rejectTask,failed;
  function stop(reason){
    worker?.terminate();
    signal.removeEventListener('abort',abort);
    const pendingReject=rejectTask;
    rejectTask=null;
    if(pendingReject) pendingReject(reason||Error('PNG 编码已停止'));
  }
  function abort(){stop(signal.reason);}
  function send(data,transfer=[]){
    return new Promise((resolve,reject)=>{
      signal.throwIfAborted();
      if(failed)throw failed;
      rejectTask=reject;
      worker.onmessage=({data})=>{
        rejectTask=null;
        if(data.error)reject(Error(data.error));else resolve(data);
      };
      worker.postMessage(data,transfer);
    });
  }
  try{
    worker=new Worker(new URL('hd-png-worker.js',hdWorkerURL));
    signal.addEventListener('abort',abort,{once:true});
    worker.onerror=worker.onmessageerror=()=>{
      failed=Error('PNG 编码线程不可用，请重试');
      rejectTask?.(failed);
    };
    await send({init:true,width,height});
  }catch{
    stop();
    signal.throwIfAborted();
    if(typeof CompressionStream==='undefined'&&typeof fflate==='undefined') await ensureFflate();
    return hdPNG(width,height);
  }
  let pending;
  async function drain(){
    if(!pending) return null;
    const res=await pending;
    pending=null;
    if(res?.error) throw res.error;
    signal.throwIfAborted();
    return res?.pixels||null;
  }
  return {
    async append(pixels,rows){
      const reused=await drain();
      pending=send({pixels,rows},[pixels.buffer]).then(r=>({pixels:r.pixels}),error=>({error}));
      return reused;
    },
    async finish(){
      await drain();
      return (await send({finish:true})).blob;
    },
    stop
  };
}
