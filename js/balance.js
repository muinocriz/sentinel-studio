// Session-only bitmaps keep archive and review data independent of display edits.
let balanced=new Map(), showBalanced=false;
function displaySource(i){
  return (mode!==2 && showBalanced && balanced.get(frames[i])) || photos[i];
}
function resetBalance(){
  balanced.forEach(url=>URL.revokeObjectURL(url));
  balanced.clear();
  showBalanced=false;
  $('balanceButton').textContent='自动匀色 · 关闭';
}
function toggleBalance(){
  showBalanced=!showBalanced;
  $('balanceButton').textContent=showBalanced?'自动匀色 · 已开启':'自动匀色 · 原片';
  closeDlg();
  draw();
}
async function balanceInput(i, signal){
  const f=frames[i], {w,h}=f;
  const [mask]=await readBands(f,current.grid,w,h,['scl'],signal,20);
  signal.throwIfAborted();
  const img=new Image();
  img.src=photos[i];
  await img.decode();
  signal.throwIfAborted();
  const canvas=document.createElement('canvas');
  canvas.width=w; canvas.height=h;
  const ctx=canvas.getContext('2d');
  ctx.drawImage(img,0,0);
  return {mask,ctx,pixels:ctx.getImageData(0,0,w,h)};
}
function light(p,j){
  return Math.round(.2126*p[j]+.7152*p[j+1]+.0722*p[j+2]);
}
function matchLight(base,target,histogram,strength){
  const a=base.pixels.data,b=target.pixels.data;
  const ref=[],src=[];
  for(let i=0;i<base.mask.length;i+=Math.max(1,Math.floor(base.mask.length/80000))){
    // Same clear ground class, close chromaticity and modest brightness change.
    if(base.mask[i]!==target.mask[i] || ![4,5].includes(base.mask[i])) continue;
    const j=i*4,x=light(a,j),y=light(b,j);
    if(Math.min(x,y)<18 || Math.max(x,y)>238 || Math.abs(x-y)>40) continue;
    if(Math.abs(a[j]/x-b[j]/y)+Math.abs(a[j+2]/x-b[j+2]/y)>.22) continue;
    ref.push(x); src.push(y);
  }
  if(src.length<100) throw Error('稳定晴空样本不足');
  function stats(values){
    const mean=values.reduce((s,v)=>s+v,0)/values.length;
    const sd=Math.sqrt(values.reduce((s,v)=>s+(v-mean)**2,0)/values.length);
    return {mean,sd};
  }
  const r=stats(ref),s=stats(src);
  if(Math.min(s.sd,r.sd)<2) throw Error('样本亮度变化不足');
  const lut=new Float32Array(256);
  if(histogram){ref.sort((x,y)=>x-y);src.sort((x,y)=>x-y);}
  let end=0;
  for(let v=0;v<256;v++){
    const start=end;
    if(histogram) while(end<src.length && src[end]<=v) end++;
    const mapped=histogram?ref[Math.min(src.length-1,Math.floor((start+end)/2))]:r.mean+(v-s.mean)*r.sd/s.sd;
    lut[v]=strength*Math.max(-18,Math.min(18,mapped-v));
  }
  for(let j=0;j<b.length;j+=4){
    const delta=lut[light(b,j)];
    for(let k=0;k<3;k++) b[j+k]+=delta;
  }
  target.ctx.putImageData(target.pixels,0,0);
}
function openBalance(){
  const selected=active().filter(i=>hasSource(frames[i]));
  const options=selected.map(i=>'<option value="'+i+'" '+(i===now?'selected':'')+'>'+date(i)+' · #'+(i+1)+'</option>').join('');
  processingDialog('自动匀色',
    '<label>基准帧<select id="balanceRef">'+options+'</select></label>'+
    '<label>匹配方法<select id="balanceMethod"><option>均值方差</option><option>直方图</option></select></label>'+
    '<label>强度<input type="range" min="0" max="100" value="60" id="strength" oninput="this.nextElementSibling.value=this.value+\'%\'"><output>60%</output></label>'+
    '<p>优先复用缓存，按需补取 '+selected.length+' 帧的 SCL，单通道最多修正 18 级。仅本次会话生效，四季拼图与 NDVI 保留原始数据。</p>'+
    (balanced.size?'<button onclick="toggleBalance()">'+(showBalanced?'查看原片':'恢复匀色')+'</button> <button onclick="resetBalance();closeDlg();draw()">复位</button>':''),
    async(signal,status)=>{
      const ref=+$('balanceRef').value, strength=+$('strength').value/100;
      const histogram=$('balanceMethod').selectedIndex===1;
      const next=new Map(), skipped=[];
      try{
        const reference=frames[ref];
        const targets=selected.filter(i=>i!==ref);
        const serial=reference.w*reference.h>2400000 || navigator.deviceMemory<=4;
        const limit=Math.min(targets.length,serial?1:2);
        status.textContent='读取基准帧 '+reference.date;
        const base=await balanceInput(ref,signal);
        // Matching only needs the reference mask and pixel buffer.
        base.ctx.canvas.width=0;
        let cursor=0,finished=0;
        const progress=()=>{
          status.textContent='匀色 '+finished+' / '+targets.length+' · 最多同时处理 '+limit+' 帧';
        };
        async function consume(){
          while(cursor<targets.length && !signal.aborted){
            const n=cursor++, i=targets[n], frame=frames[i];
            let target;
            try{
              if(frame.w!==reference.w || frame.h!==reference.h) throw Error('尺寸不同');
              target=await balanceInput(i,signal);
              signal.throwIfAborted();
              matchLight(base,target,histogram,strength);
              const blob=await canvasBlob(target.ctx.canvas);
              signal.throwIfAborted();
              next.set(frame,URL.createObjectURL(blob));
            }catch(e){
              if(signal.aborted) return;
              skipped[n]=frame.date+' '+e.message;
            }finally{
              if(target) target.ctx.canvas.width=0;
              finished++;
              if(!signal.aborted) progress();
            }
          }
        }
        progress();
        await Promise.all(Array.from({length:limit},consume));
        signal.throwIfAborted();
        const failures=skipped.filter(Boolean);
        if(!next.size) throw Error(failures.join('，')||'无可用目标帧');
        resetBalance(); balanced=next;
        toggleBalance();
        say('已匹配 '+next.size+' 帧'+(failures.length?'，跳过 '+failures.join('，'):''));
      }finally{
        if(next!==balanced) next.forEach(url=>URL.revokeObjectURL(url));
      }
    },'补取并应用');
  if(selected.length<2){
    $('ok').disabled=true;
    $('processingStatus').textContent='至少需要两张入选的 AWS 取图帧';
  }
}
