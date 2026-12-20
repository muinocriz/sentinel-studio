// Store PNG as a sequence of IDAT chunks from one zlib stream.
// Only the current stripe needs a canvas, with no second rendering on download.
const HD_LIMIT=16384;
const hdCRC=Uint32Array.from({length:256},(_,i)=>{
  for(let j=0;j<8;j++) i=(i>>>1)^((i&1)?0xedb88320:0);
  return i;
});
function hdPNG(width,height){
  const parts=[new Uint8Array([137,80,78,71,13,10,26,10])];
  function chunk(tag,bytes){
    const header=new Uint8Array(8),tail=new Uint8Array(4);
    new DataView(header.buffer).setUint32(0,bytes.length);
    header.set(new TextEncoder().encode(tag),4);
    let crc=-1;
    for(const a of [header.subarray(4),bytes]){
      for(let i=0;i<a.length;i++) crc=(crc>>>8)^hdCRC[(crc^a[i])&255];
    }
    new DataView(tail.buffer).setUint32(0,~crc);
    parts.push(header,bytes,tail);
  }
  const ihdr=new Uint8Array(13),view=new DataView(ihdr.buffer);
  view.setUint32(0,width);view.setUint32(4,height);ihdr.set([8,6],8);
  chunk('IHDR',ihdr);
  const stream=new fflate.Zlib({level:6},data=>chunk('IDAT',data));
  // PNG predictors use the previous unfiltered scanline, even across stripes.
  const prev=new Uint8Array(width*4);
  const sub=new Uint8Array(prev.length),up=new Uint8Array(prev.length);
  function filterRow(row,scan,offset){
    let rawScore=0,subScore=0,upScore=0;
    for(let i=0;i<row.length;i++){
      const v=row[i];
      sub[i]=v-(i>=4?row[i-4]:0);
      up[i]=v-prev[i];
      // Score residuals as signed bytes, as recommended for adaptive filters.
      rawScore+=Math.abs((v<<24)>>24);
      subScore+=Math.abs((sub[i]<<24)>>24);
      upScore+=Math.abs((up[i]<<24)>>24);
    }
    const method=rawScore<=Math.min(subScore,upScore)?0:subScore<=upScore?1:2;
    scan[offset]=method;
    scan.set(method===0?row:method===1?sub:up,offset+1);
    prev.set(row);
  }
  let rows=0;
  return {
    append(ctx,n){
      const stride=width*4;
      for(let y=0;y<n;y+=32){
        const count=Math.min(32,n-y);
        const pixels=ctx.getImageData(0,y,width,count).data;
        const scan=new Uint8Array((stride+1)*count);
        for(let k=0;k<count;k++) filterRow(pixels.subarray(k*stride,(k+1)*stride),scan,k*(stride+1));
        rows+=count;
        stream.push(scan,rows===height);
      }
    },
    finish(){
      if(rows!==height) throw Error('PNG 行数不完整');
      chunk('IEND',new Uint8Array());
      return new Blob(parts,{type:'image/png'});
    }
  };
}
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
  const stripBytes=width*Math.min(height,384)*4;
  const low=isLowMemoryDevice();
  const extra=scale===4?((low?8:40)*1024**2+
    (low&&bandBytes>=8*1024**2?0:bandBytes)+(low&&width>4096?0:stripBytes)):0;
  const buffers=bandBytes+w*h*4+stripBytes+extra;
  return {w,h,width,height,blocks,raw,buffers};
}
async function inferHD(f,roi,run,signal,status,detail){
  const {w,h,width,height}=hdBudget(roi);
  if(width>HD_LIMIT||height>HD_LIMIT||width<4||height<4)
    throw Error('输出尺寸超出支持范围');
  // Probe the exact surfaces and reuse them for inference.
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
    status.textContent='检查原图与条带画布…';
    let original,tile,strip;
    try{
      original=allocate(w,h);
      tile=allocate(384,384);
      strip=allocate(width,Math.min(height,384));
    }catch(error){
      throw Error('无法创建或读写高清工作画布，请缩小范围。'+error.message,{cause:error});
    }
    const {blob,previews}=await renderHDStripes(f,roi,run,signal,status,original,tile,strip,detail);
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
  const readRange=hdRangeReader(8*1024**2);
  const bands=await hdReadStripe(frame,roi,0,sources,signal,readRange);
  return {sources,bands,readRange};
}
async function renderHDStripes(f,roi,run,signal,status,original,tile,strip,detail){
  const {w,h,width,height,blocks}=hdBudget(roi);
  const {step,scale,inputSide:side=128}=roi;
  const pad=side-96,halo=pad/2,blockSize=side*scale,margin=halo*scale;
  const parallel=scale===4&&!isLand(f);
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
  const readRange=prepared?.readRange||(parallel?hdRangeReader((low?8:32)*1024**2):undefined);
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
    writer=parallel&&(!low||width<=4096)?await hdBackgroundPNG(width,height,signal):hdPNG(width,height);
    signal.throwIfAborted();
    const previews={};
    const stride=w+pad;
    let done=0,valid=0,fused=0;
    const ahead=parallel&&(!low||(w+pad)*(384+pad)*16<8*1024**2);
    function read(sy){
      if(!sy&&prepared){
        const {bands}=prepared;
        prepared=null;
        return Promise.resolve({bands});
      }
      return hdReadStripe(f,roi,sy,sources,controller.signal,readRange)
        .then(bands=>({bands}),error=>({error}));
    }
    let pending,spare;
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
      if(parallel&&!low&&sy+384>=h)run.prepareNext?.();
      if(detail){
        // Apply the same gain to overlapping context rows to prevent stripe seams.
        for(let j=0;j<rows+pad;j++){
          const y=sy+j-halo;
          if(y<0||y>=detail.height)continue;
          for(let x=0;x<detail.width;x++){
            const value=detail.gains[y*detail.width+x],i=j*stride+x+halo;
            if(!value||!Number.isFinite(bands[0][i]))continue;
            for(let c=0;c<3;c++)bands[c][i]*=value/128;
            fused++;
          }
        }
      }
      const image=original.createImageData(w,rows);
      for(let y=0;y<rows;y++) for(let x=0;x<w;x++){
        const i=(y+halo)*stride+x+halo,p=4*(y*w+x);
        if(!Number.isFinite(bands[0][i])) continue;
        for(let c=0;c<3;c++) image.data[p+c]=bands[c][i]*850;
        image.data[p+3]=255;
        valid++;
      }
      original.putImageData(image,0,sy);
      for(let y=0;y<rows;y+=96){
        const bh=Math.min(96,rows-y),n=Math.min(bh*scale,height-(sy+y)*scale);
        strip.clearRect(0,0,width,n);
        if(parallel){
          // Prepare one input while the single model is busy. Keep submission ordered.
          const prepare=x=>{
            const bw=Math.min(96,w-x),mask=new Uint8Array(bw*bh);
            const input=spare||new Float32Array(4*side*side);
            spare=null;
            for(let j=0;j<side;j++){
              const row=Math.min(rows+pad-1,y+j)*stride;
              for(let i=0;i<side;i++){
                const k=row+Math.min(w+pad-1,x+i),p=j*side+i;
                for(let c=0;c<4;c++)input[c*side*side+p]=bands[c][k]||0;
              }
            }
            for(let j=0;j<bh;j++)for(let i=0;i<bw;i++)
              mask[j*bw+i]=Number.isFinite(bands[0][(y+halo+j)*stride+x+halo+i]);
            return {input,patch:{bw,bh,mask}};
          };
          let next=prepare(0);
          for(let x=0;x<w;x+=96){
            signal.throwIfAborted();
            status.textContent='推理 '+(++done)+' / '+blocks+' · '+Math.floor((done-1)*100/blocks)+'%';
            const tileStart=performance.now();
            const task=run(next);
            try{next=x+96<w?prepare(x+96):null;}
            catch(error){await task;throw error;}
            const {pixels,input}=await task;
            run.timing.tiles+=performance.now()-tileStart;
            spare=input;
            const block=new ImageData(pixels,Math.min(96,w-x)*scale,bh*scale);
            strip.putImageData(block,x*scale,0);
          }
        }else for(let x=0;x<w;x+=96){
          signal.throwIfAborted();
          status.textContent='推理 '+(++done)+' / '+blocks+' · '+Math.floor((done-1)*100/blocks)+'%';
          const input=new Float32Array(4*side*side);
          for(let j=0;j<side;j++) for(let i=0;i<side;i++){
            const k=Math.min(rows+pad-1,y+j)*stride+Math.min(w+pad-1,x+i);
            for(let c=0;c<4;c++) input[c*side*side+j*side+i]=bands[c][k]||0;
          }
          const {values}=await run(input);
          const bw=Math.min(96,w-x);
          const block=tile.createImageData(bw*scale,bh*scale);
          for(let j=0;j<block.height;j++) for(let i=0;i<block.width;i++){
            if(!Number.isFinite(bands[0][(y+halo+Math.floor(j/scale))*stride+x+halo+Math.floor(i/scale)])) continue;
            const k=(j+margin)*blockSize+i+margin,p=4*(j*block.width+i);
            for(let c=0;c<3;c++) block.data[p+c]=values[c*blockSize*blockSize+k]*850;
            block.data[p+3]=255;
          }
          strip.putImageData(block,x*scale,0);
        }
        const pngStart=performance.now();
        await writer.append(strip,n);
        run.timing.png+=performance.now()-pngStart;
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
    }
    if(detail&&!fused)throw Error('B8 与有效彩色像素无重叠');
    if(!valid) throw Error('范围内没有有效像元');
    signal.throwIfAborted();
    const flush=performance.now();
    const blob=await writer.finish();
    run.timing.png+=performance.now()-flush;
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
    return hdPNG(width,height);
  }
  let pending;
  async function drain(){
    const error=await pending;
    if(error)throw error;
    signal.throwIfAborted();
  }
  return {
    async append(ctx,rows){
      await drain();
      const pixels=ctx.getImageData(0,0,width,rows).data;
      pending=send({pixels,width,rows},[pixels.buffer]).then(()=>null,error=>error);
    },
    async finish(){
      await drain();
      return (await send({finish:true})).blob;
    },
    stop
  };
}
