// Keep display edits independent of the original project frames.
const balanceResults=new Map();
const balancePreviewCache=new Map();
const balanceLutIds=new WeakMap();
let balanceLutSerial=0;
function balanceLutId(lut){
  let id=balanceLutIds.get(lut);
  if(!id){id=++balanceLutSerial;balanceLutIds.set(lut,id);}
  return id;
}
function clearBalancePreviewCache(){
  for(const c of balancePreviewCache.values()) c.width=0;
  balancePreviewCache.clear();
}
function balanceLut(i){
  const result=balanceResults.get(mode);
  return result?.enabled && result.images.get(frames[i]);
}
async function balancedCanvas(img,lut,active=()=>true){
  const w=img.naturalWidth||img.width,h=img.naturalHeight||img.height;
  const canvas=document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  const started=performance.now();
  const record=balanceResults.get(mode);
  const count=kind=>{
    if(record){
      record[kind]=(record[kind]||0)+1;
      record.renderMs=(record.renderMs||0)+performance.now()-started;
    }
    return canvas;
  };
  if(navigator.gpu){
    const task=balanceQueue.then(()=>{
      if(!active()) return false;
      return balanceGPU(img,lut,canvas).then(()=>true);
    });
    balanceQueue=task.catch(()=>{});
    try{
      const ran=await task;
      if(!ran){canvas.width=0;return null;}
      return count('gpu');
    }catch{
      if(!active()){canvas.width=0;return null;}
      canvas.getContext('2d').clearRect(0,0,w,h);
    }
  }
  const work=document.createElement('canvas');
  work.width=w;work.height=h;
  try{
    const wctx=work.getContext('2d',{willReadFrequently:true});
    wctx.drawImage(img,0,0);
    const rows=Math.max(1,Math.floor(1000000/w));
    for(let y=0;y<h;y+=rows){
      if(!active()){canvas.width=0;return null;}
      const rh=Math.min(rows,h-y);
      const pixels=wctx.getImageData(0,y,w,rh),b=pixels.data;
      for(let j=0;j<b.length;j+=4){
        const lum=(54*b[j]+183*b[j+1]+19*b[j+2]+128)>>8;
        const delta=lut[lum];
        b[j]+=delta;
        b[j+1]+=delta;
        b[j+2]+=delta;
      }
      wctx.putImageData(pixels,0,y);
      if(y+rows<h)await new Promise(resolve=>setTimeout(resolve,0));
    }
    if(!active()){canvas.width=0;return null;}
    canvas.getContext('2d').drawImage(work,0,0);
  }finally{work.width=0;}
  return count('cpu');
}
async function balancePreview(img,i){
  const lut=balanceLut(i),src=img.src;
  if(!lut||!img.isConnected)return;
  const active=()=>img.isConnected&&img.src===src&&balanceLut(i)===lut;
  const w=img.naturalWidth||img.width,h=img.naturalHeight||img.height;
  const cacheKey=src+'|'+w+'x'+h+'|'+balanceLutId(lut);
  try{
    let source=balancePreviewCache.get(cacheKey);
    let canvas;
    if(source && source.width===w && source.height===h){
      balancePreviewCache.delete(cacheKey);
      balancePreviewCache.set(cacheKey,source);
      canvas=document.createElement('canvas');
      canvas.width=w;canvas.height=h;
      canvas.getContext('2d').drawImage(source,0,0);
    }else{
      canvas=await balancedCanvas(img,lut,active);
      if(!canvas)return;
      if(w*h<=4200000){
        const snap=document.createElement('canvas');
        snap.width=w;snap.height=h;
        snap.getContext('2d').drawImage(canvas,0,0);
        balancePreviewCache.set(cacheKey,snap);
        while(balancePreviewCache.size>24){
          const first=balancePreviewCache.keys().next().value;
          balancePreviewCache.get(first).width=0;
          balancePreviewCache.delete(first);
        }
      }
    }
    if(active()){
      canvas.setAttribute('aria-label',img.alt);
      if(img.dataset.aiId!==undefined){
        canvas.style.cssText=img.style.cssText;
        if(img.balanced){img.balanced.width=0;img.balanced.remove();}
        img.after(canvas);
        img.balanced=canvas;
        img.style.opacity='0';
      }else img.replaceWith(canvas);
    }else{
      canvas.width=0;
    }
  }catch(e){if(img.isConnected)say('匀色预览失败，显示原片 · '+e.message);}
}
function updateBalanceButton(){
  const result = balanceResults.get(mode);
  $('balanceButton').textContent = '自动匀色 · ' + (!result ? '关闭' : result.enabled ? '已开启' : '原片');
}
function clearModeBalance(key){
  balanceResults.delete(key);
  clearBalancePreviewCache();
}
function resetBalance(){
  for(const key of balanceResults.keys()) clearModeBalance(key);
  clearBalancePreviewCache();
  updateBalanceButton();
}
function toggleBalance(){
  const result = balanceResults.get(mode);
  if(result) result.enabled = !result.enabled;
  clearBalancePreviewCache();
  closeDlg();
  draw();
  say(result?.enabled?"已恢复匀色":"已切换至原片");
}
async function balanceSample(i,policy,signal,stats){
  const f=frames[i],g=current.grid;
  if(isAlos(f))policy='rgb';
  const scale=Math.min(1,Math.sqrt(78000/(f.w*f.h)));
  const w=Math.max(1,Math.floor(f.w*scale)),h=Math.max(1,Math.floor(f.h*scale));
  const sample={id:f.id,itemIds:f.itemIds,w,h};
  const saved=await frameSamples(f);
  signal.throwIfAborted();
  const kinds=policy==='auto'?['precise','quick','rgb']:policy==='quick'?['precise','quick']:[policy];
  for(const kind of kinds){
    const bytes=saved[kind];
    if(bytes?.length!==w*h*4)continue;
    const pixels=new ImageData(new Uint8ClampedArray(bytes),w,h),mask=new Uint8Array(w*h);
    for(let j=0;j<mask.length;j++){
      mask[j]=bytes[j*4+3];
      pixels.data[j*4+3]=255;
    }
    stats[kind]++;
    return {pixels,mask,kind,land:isLand(f)};
  }
  let kind='rgb',mask=null;
  const start=performance.now();
  if(policy!=='rgb'){
    mask=await projectMask(f,sample,g,true);
    if(!mask && w*h!==f.w*f.h)mask=await projectMask(f,f,g,true);
    if(mask)kind='precise';
    else if(policy==='precise'){
      stats.fetch++;
      mask=await preciseMask(f,g,sample,signal);
      kind='precise';
    }else{
      mask=await projectMask(f,f,g,false);
      if(mask)kind='quick';
      else if(policy==='quick')throw Error('没有本地掩膜，可改用智能模式');
    }
  }
  stats.mask+=performance.now()-start;
  signal.throwIfAborted();
  const t=performance.now();
  const img=new Image();
  img.src=photos[i];
  await img.decode();
  signal.throwIfAborted();
  const canvas=document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(img,0,0,w,h);
  const pixels=ctx.getImageData(0,0,w,h);
  canvas.width=0;
  const small=new Uint8Array(w*h),p=pixels.data;
  for(let j=0;j<small.length;j++){
    const k=j*4;
    if(p[k+3]<240)continue;
    if(mask){
      if(mask.length===w*h){small[j]=mask[j];continue;}
      const y=Math.floor((Math.floor(j/w)+.5)*f.h/h);
      small[j]=mask[y*f.w+Math.floor((j%w+.5)*f.w/w)];
    }else{
      const l=balanceLight(p,k);
      if(l>28&&l<215&&(l<145||Math.max(p[k],p[k+1],p[k+2])-Math.min(p[k],p[k+1],p[k+2])>18))small[j]=5;
    }
  }
  const packed=new Uint8Array(p);
  for(let j=0;j<small.length;j++)packed[j*4+3]=small[j];
  saved[kind]=packed;
  if(f.key)await db('cache',sampleRecordKey(f),saved).catch(()=>{});
  stats.decode+=performance.now()-t;
  stats[kind]++;
  return {pixels,mask:small,land:isLand(f),kind};
}

function balanceLane(signal){
  let worker,lastBase=null;
  const stop=()=>{worker?.terminate();worker=null;lastBase=null;};
  async function match(base,target,histogram){
    signal.throwIfAborted();
    if(typeof Worker!=='undefined'){
      try{
        if(!worker){worker=new Worker('./js/balance-worker.js');lastBase=null;}
        const sendBase=lastBase===base?null:base;
        const data=await new Promise((resolve,reject)=>{
          const abort=()=>reject(signal.reason);
          signal.addEventListener('abort',abort,{once:true});
          const finish=fn=>value=>{signal.removeEventListener('abort',abort);fn(value);};
          worker.onmessage=finish(e=>resolve(e.data));
          worker.onerror=finish(reject);
          worker.postMessage({base:sendBase,target,histogram});
        });
        if(sendBase) lastBase=base;
        if(data.lut)return data.lut;
        return Promise.reject(Error(data.error));
      }catch(e){stop();signal.throwIfAborted();}
    }
    return matchLight(base,target,histogram,1);
  }
  return {match,stop};
}

function balancePairKey(a,b,histogram,policy){
  if(!a.itemIds?.length||!b.itemIds?.length)return null;
  return JSON.stringify(['lut-v3',policy,histogram,...[a,b].map(f=>[frameMaskKey(f,current.grid,false),f.key,f.cloudMode,f.panPixels,f.blob?.size,f.blob?.type])]);
}
function openBalance(){
  if(mode===0) return say('请在双图对比、拼图模式或延时视频中使用自动匀色');
  const scope=mode;
  const selected=[...new Set(scope===3 ? active() : layout())]
    .filter(i=>i!==undefined && (hasSource(frames[i])||isAlos(frames[i])));
  const previous=balanceResults.get(scope);
  const options=selected.map(i=>'<option value="'+i+'" '+(i===now?'selected':'')+'>'+escapeHTML(date(i))+' · #'+(i+1)+'</option>').join('');
  processingDialog('自动匀色',
    '<label>基准帧<select id="balanceRef">'+options+'</select></label>'+
    '<label>掩膜策略<select id="maskPolicy"><option value="auto">智能 · 本地优先，样本不足时补取</option><option value="precise">精准 · 缺失时联网</option><option value="quick">快速 · 仅本地掩膜</option><option value="rgb">本地 RGB · 不读取掩膜</option></select></label>'+
    '<small>智能依次尝试精准缓存、下载掩膜、RGB。云雪较多建议精准。快速与 RGB 不联网。</small>'+
    (previous?'<p>'+escapeHTML(previous.summary)+' · 渲染累计 '+Math.round(previous.renderMs||0)+' ms（GPU '+(previous.gpu||0)+' 次，CPU '+(previous.cpu||0)+' 次）</p>':'')+
    '<label>匹配方法<select id="balanceMethod"><option>均值方差</option><option>直方图</option></select></label>'+
    '<label>强度<input type="range" min="0" max="100" value="60" id="strength" oninput="this.nextElementSibling.value=this.value+\'%\'"><output>60%</output></label>'+
    '<p>'+modes[scope]+' · 仅处理当前选中的 '+selected.length+' 张可用影像（含基准帧）。ALOS 仅用本地 RGB。单通道最多修正 18 级。当前模式随项目保存，标准包可携带已有采样。</p>'+
    (previous?'<button onclick="toggleBalance()">'+(previous.enabled?'查看原片':'恢复匀色')+'</button> <button onclick="clearModeBalance(mode);closeDlg();draw();say(\'已重置当前模式匀色\')">复位</button>':''),
    async(signal,status)=>{
      const ref=+$('balanceRef').value, strength=+$('strength').value/100;
      const histogram=$('balanceMethod').selectedIndex===1;
      const next=new Map(), raw=new Map(), skipped=[];
        const policy=$('maskPolicy').value;
        const started=performance.now();
        const stats={mask:0,decode:0,compute:0,fetch:0,reused:0,rgb:0,quick:0,precise:0};
        const reference=frames[ref];
        const targets=selected.filter(i=>i!==ref);
        const maxPixels=Math.max(...selected.map(i=>frames[i].w*frames[i].h));
        const low=isLowMemoryDevice();
        const limit=Math.max(1,Math.min(targets.length,low?2:6,
          Math.floor((navigator.hardwareConcurrency||4)/2),
          Math.floor((low?8e6:32e6)/maxPixels)));
        let cursor=0,finished=0;
        const bases=new Map();
        function getBase(p){
          if(!bases.has(p))bases.set(p,balanceSample(ref,p,signal,stats));
          return bases.get(p);
        }
        const progress=()=>{
          status.textContent='匀色 '+finished+' / '+targets.length+' · 匹配并发上限 '+limit+' · 参数命中 '+stats.reused+' · 补取 '+stats.fetch;
        };
        // Keep a bounded look-ahead. A cached pair never starts a mask request.
        const prepared=new Map();
        let ahead=0;
        async function prepare(i){
          const frame=frames[i],key=balancePairKey(reference,frame,histogram,policy);
          if(previous?.ref===reference&&previous.policy===policy&&previous.histogram===histogram&&previous.raw?.has(frame))
            return {key,lut:previous.raw.get(frame)};
          const hit=key&&await cachedScl(key,[0,0,1,1],1).catch(()=>null);
          signal.throwIfAborted();
          if(hit?.data instanceof Float32Array&&hit.data.length===256)return {key,lut:hit.data};
          const [base,target]=await Promise.allSettled([getBase(policy),balanceSample(i,policy,signal,stats)]);
          if(base.status==='rejected')throw base.reason;
          if(target.status==='rejected')throw target.reason;
          return {key,target:target.value};
        }
        function fill(){
          const depth=limit+(limit>1?Math.min(2,limit-1):0);
          while(ahead<targets.length&&prepared.size<depth&&!signal.aborted){
            const n=ahead++;
            prepared.set(n,prepare(targets[n]).catch(error=>({error})));
          }
        }
        async function consume(){
          const lane=balanceLane(signal);
          try{
            while(cursor<targets.length && !signal.aborted){
              const n=cursor++,i=targets[n],frame=frames[i];
              try{
                fill();
                const ready=await prepared.get(n);
                prepared.delete(n);
                fill();
                signal.throwIfAborted();
                if(ready.error)throw ready.error;
                let {key,lut}=ready;
                if(lut instanceof Float32Array&&lut.length===256)stats.reused++;
                else{
                  const calculate=async p=>{
                    const pair=await Promise.allSettled([getBase(p),p===policy?ready.target:balanceSample(i,p,signal,stats)]);
                    for(const part of pair)if(part.status==='rejected')throw part.reason;
                    const [base,target]=pair.map(part=>part.value);
                    const start=performance.now();
                    try{return await lane.match(base,target,histogram);}
                    finally{stats.compute+=performance.now()-start;}
                  };
                  try{lut=await calculate(policy);}
                  catch(e){
                    if(signal.aborted||policy!=='auto'||!e.message.includes('不足'))throw e;
                    lut=await calculate('precise');
                  }
                  if(key)await storeScl(key,[0,0,1,1],0,2,{data:lut},signal).catch(()=>{});
                }
                signal.throwIfAborted();
                raw.set(frame,lut);
                next.set(frame,lut.map(x=>x*strength));
              }catch(e){
                if(signal.aborted)return;
                skipped[n]=frame.date+' '+e.message;
              }finally{
                finished++;
                if(!signal.aborted)progress();
              }
            }
          }finally{lane.stop();}
        }
        progress();
        await Promise.all(Array.from({length:limit},consume));
        signal.throwIfAborted();
        const failures=skipped.filter(Boolean);
        if(!next.size) throw Error(failures.join('，')||'无可用目标帧');
        const summary='已匹配 '+next.size+' 帧 · 用时 '+((performance.now()-started)/1000).toFixed(1)+' 秒 · 复用 '+stats.reused+' · 补取 '+stats.fetch+
          ' · 分析次数（含基准与重试）精准 '+stats.precise+' / 快速 '+stats.quick+' / RGB '+stats.rgb+
          ' · 各任务累计耗时（可重叠）掩膜 '+Math.round(stats.mask)+' ms、解码采样 '+Math.round(stats.decode)+' ms、匹配 '+Math.round(stats.compute)+' ms';
        balanceResults.set(scope,{images:next,raw,enabled:true,summary,policy,histogram,strength,ref:reference});
        draw();
        if(failures.length)return {summary:summary+' · 跳过 '+failures.length+' 帧：'+failures.join('，'),warning:true,repeat:'重新匀色'};
        $('dlg').close();
        say('匀色完成 · '+next.size+' 帧 · '+((performance.now()-started)/1000).toFixed(1)+' 秒 · 再次打开查看耗时');
    },'应用匀色');
    if(previous){
      $('maskPolicy').value=previous.policy;
      $('balanceMethod').selectedIndex=+previous.histogram;
      $('strength').value=Math.round(previous.strength*100);
      $('strength').nextElementSibling.value=$('strength').value+'%';
      if(selected.includes(frames.indexOf(previous.ref)))$('balanceRef').value=frames.indexOf(previous.ref);
    }
  if(selected.length<2){
    $('ok').disabled=true;
    $('processingStatus').textContent='当前画面至少需要两张可用的 原始取图帧';
  }
}

// Store only the unsigned SCL metadata needed for a later precise read.
function maskIndexKey(f){
  return JSON.stringify(['mask-index-v1',f.id,f.itemIds]);
}
async function rememberMaskIndex(f,items,signal){
  if(!f.itemIds?.length)return;
  try{
    const sources=f.itemIds.map(id=>{
      const it=items.find(t=>t.id===id),a=it.assets.scl;
      const url=new URL(a.href);
      if(url.search||url.hash||url.username||url.password)throw Error('不保存带凭据的地址');
      const properties={},scl={href:a.href};
      for(const key of ['proj:epsg','updated','s2:product_uri'])properties[key]=it.properties[key];
      for(const key of ['file:size','file:checksum','raster:bands'])scl[key]=a[key];
      return {id,land:!!it.land,properties,assets:{scl}};
    });
    const data=new TextEncoder().encode(JSON.stringify(sources));
    await storeScl(maskIndexKey(f),[0,0,1,1],0,2,{data},signal);
  }catch{/* The source catalogue remains available on a cache miss. */}
}
async function preciseMask(f,g,sample,signal){
  const cached=f.itemIds?.length && await cachedScl(maskIndexKey(f),[0,0,1,1],1).catch(()=>null);
  let plane;
  if(cached){
    try{
      const sources=JSON.parse(new TextDecoder().decode(cached.data));
      if(sources.length===f.itemIds.length&&sources.every((it,i)=>it.id===f.itemIds[i]))
        [plane]=await readBands(f,g,sample.w,sample.h,['scl'],signal,20,sources);
    }catch{signal.throwIfAborted();}
  }
  if(!plane){
    signal.throwIfAborted();
    const sources=await sourceItems(f,g,signal);
    [plane]=await readBands(f,g,sample.w,sample.h,['scl'],signal,20,sources);
    await rememberMaskIndex(f,sources,signal);
  }
  const mask=new Uint8Array(plane);
  await saveFrameMask(sample,g,mask,true,signal);
  return mask;
}

const sampleMemory=new WeakMap();
function sampleRecordKey(f){return JSON.stringify(['rgb-class-v1',f.key,f.w,f.h]);}
async function frameSamples(f){
  if(!sampleMemory.has(f)){
    const task=f.key?db('cache',sampleRecordKey(f)).catch(()=>null):null;
    sampleMemory.set(f,Promise.resolve(task).then(data=>data||{}));
  }
  return sampleMemory.get(f);
}
function balanceSnapshot(list){
  const index=new Map(list.map((f,i)=>[f,i]));
  const records=[];
  for(const [scope,r] of balanceResults){
    if(!index.has(r.ref))continue;
    const tables=[];
    for(const [f,lut] of r.raw)if(index.has(f))tables.push([index.get(f),lut]);
    if(tables.length)records.push({scope,ref:index.get(r.ref),enabled:r.enabled,policy:r.policy,
      histogram:r.histogram,strength:r.strength,tables});
  }
  return records;
}
function restoreBalances(records,list){
  for(const r of records||[]){
    const ref=list[r.ref],images=new Map(),raw=new Map();
    if(!ref)continue;
    for(const [i,lut] of r.tables)if(list[i]){
      raw.set(list[i],lut);
      images.set(list[i],lut.map(x=>x*r.strength));
    }
    if(images.size)balanceResults.set(r.scope,{...r,ref,images,raw,summary:'已恢复 '+images.size+' 帧匀色参数'});
  }
  updateBalanceButton();
}
