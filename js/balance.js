// Session-only bitmaps keep archive and review data independent of display edits.
const balanceResults = new Map();
function displaySource(i){
  const result = balanceResults.get(mode);
  return (result?.enabled && result.images.get(frames[i])) || photos[i];
}
function updateBalanceButton(){
  const result = balanceResults.get(mode);
  $('balanceButton').textContent = '自动匀色 · ' + (!result ? '关闭' : result.enabled ? '已开启' : '原片');
}
function clearModeBalance(key){
  const result = balanceResults.get(key);
  result?.images.forEach(url=>URL.revokeObjectURL(url));
  balanceResults.delete(key);
}
function resetBalance(){
  for(const key of balanceResults.keys()) clearModeBalance(key);
  updateBalanceButton();
}
function toggleBalance(){
  const result = balanceResults.get(mode);
  if(result) result.enabled = !result.enabled;
  closeDlg();
  draw();
  say(result?.enabled?"已恢复匀色":"已切换至原片");
}
async function balanceInput(i, signal){
  const f=frames[i], {w,h}=f;
  const mask=await preciseMask(f,current.grid,signal);
  signal.throwIfAborted();
  const img=new Image();
  img.src=photos[i];
  await img.decode();
  signal.throwIfAborted();
  const canvas=document.createElement('canvas');
  canvas.width=w; canvas.height=h;
  const ctx=canvas.getContext('2d');
  ctx.drawImage(img,0,0);
  return {mask,ctx,land:isLand(f),pixels:ctx.getImageData(0,0,w,h)};
}
function light(p,j){
  return Math.round(.2126*p[j]+.7152*p[j+1]+.0722*p[j+2]);
}
function matchLight(base,target,histogram,strength){
  const a=base.pixels.data,b=target.pixels.data;
  const ref=[],src=[];
  for(let i=0;i<base.mask.length;i+=Math.max(1,Math.floor(base.mask.length/80000))){
    // Same clear ground class, close chromaticity and modest brightness change.
    const x0=i%base.pixels.width,y0=Math.floor(i/base.pixels.width);
    const k=Math.floor((y0+.5)*target.pixels.height/base.pixels.height)*target.pixels.width+
      Math.floor((x0+.5)*target.pixels.width/base.pixels.width);
    if(![4,5].includes(base.mask[i])||![4,5].includes(target.mask[k]))continue;
    if(base.land===target.land&&base.mask[i]!==target.mask[k])continue;
    const j=i*4,x=light(a,j),y=light(b,k*4);
    if(Math.min(x,y)<18 || Math.max(x,y)>238 || Math.abs(x-y)>40) continue;
    if(Math.abs(a[j]/x-b[k*4]/y)+Math.abs(a[j+2]/x-b[k*4+2]/y)>.22) continue;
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
  if(mode===0) return say('请在双图对比、拼图模式或延时视频中使用自动匀色');
  const scope=mode;
  const selected=[...new Set(scope===3 ? active() : layout())]
    .filter(i=>i!==undefined && hasSource(frames[i]));
  const previous=balanceResults.get(scope);
  const options=selected.map(i=>'<option value="'+i+'" '+(i===now?'selected':'')+'>'+date(i)+' · #'+(i+1)+'</option>').join('');
  processingDialog('自动匀色',
    '<label>基准帧<select id="balanceRef">'+options+'</select></label>'+
    '<label>匹配方法<select id="balanceMethod"><option>均值方差</option><option>直方图</option></select></label>'+
    '<label>强度<input type="range" min="0" max="100" value="60" id="strength" oninput="this.nextElementSibling.value=this.value+\'%\'"><output>60%</output></label>'+
    '<p>'+modes[scope]+' · 仅处理当前选中的 '+selected.length+' 张可用影像（含基准帧）。按需补取云影掩膜，单通道最多修正 18 级。仅本次会话的当前模式生效。</p>'+
    (previous?'<button onclick="toggleBalance()">'+(previous.enabled?'查看原片':'恢复匀色')+'</button> <button onclick="clearModeBalance(mode);closeDlg();draw();say(\'已重置当前模式匀色\')">复位</button>':''),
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
        clearModeBalance(scope);
        balanceResults.set(scope,{images:next,enabled:true});
        draw();
        const summary='已应用匀色 · 已匹配 '+next.size+' 帧';
        if(failures.length){
          status.textContent=summary+' · 跳过 '+failures.length+' 帧：'+failures.join('，');
          return {summary:status.textContent,warning:true,repeat:'重新匀色'};
        }
        $('dlg').close();
        say(summary);
      }finally{
        if(next!==balanceResults.get(scope)?.images) next.forEach(url=>URL.revokeObjectURL(url));
      }
    },'补取并应用');
  if(selected.length<2){
    $('ok').disabled=true;
    $('processingStatus').textContent='当前画面至少需要两张可用的 原始取图帧';
  }
}

async function preciseMask(f,g,signal){
  const hit=await localFrameMask(f,g,true);
  signal.throwIfAborted();
  if(hit)return hit;
  const [plane]=await readBands(f,g,f.w,f.h,['scl'],signal,20);
  const mask=new Uint8Array(plane);
  await saveFrameMask(f,g,mask,true,signal);
  return mask;
}
