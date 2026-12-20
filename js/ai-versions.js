// Derived imagery is independent of project snapshots, source blobs and review flags.
const AI = (() => {
  const urls=new Map();
  let state=new Map(), ready=Promise.resolve();
  const url=blob=>{
    if(!urls.has(blob)) urls.set(blob,URL.createObjectURL(blob));
    return urls.get(blob);
  };
  function release(blob){
    if(urls.has(blob)) URL.revokeObjectURL(urls.get(blob));
    urls.delete(blob);
  }
  // Keep full PNGs out of normal browsing. Export always reads v.blob.
  const fallback=new WeakSet(), pending=new WeakSet(), ids=new WeakMap(), timers=new WeakMap();
  let serial=0, backlog=Promise.resolve();
  function token(v){
    if(!ids.has(v)) ids.set(v,++serial);
    return ids.get(v);
  }
  function outputPixels(r){
    const pitch=(r.step||10)/(r.scale||4);
    return [Math.max(1,Math.round(r.w/pitch)),Math.max(1,Math.round(r.h/pitch))];
  }
  function itemSizes(v){
    return {
      blob:v.blob?.size||v.sizes?.blob||0,
      native:v.native?.size||v.sizes?.native||0,
      preview:v.preview?.size||v.sizes?.preview||0,
      thumb:v.thumb?.size||v.sizes?.thumb||0,
    };
  }
  function metaOf(v){
    return {id:v.id,roi:v.roi,hash:v.hash,time:v.time,box:v.box,full:v.full,thumb:v.thumb||null,sizes:itemSizes(v)};
  }
  function blobKey(groupKey,id){
    return JSON.stringify(['ai-blob-v2',groupKey,id]);
  }
  async function ensureItemBlobs(group,item){
    if(!item || item._blobsLoaded) return item;
    if(!item._loading){
      item._loading=db('cache',blobKey(group.key,item.id)).then(rec=>{
        if(!rec?.blob||!rec?.native) throw Error('AI 版本影像缓存缺失');
        item.blob=rec.blob;
        item.native=rec.native;
        if(rec.preview) item.preview=rec.preview;
        item.sizes=itemSizes(item);
        item._blobsLoaded=true;
        item._loading=null;
        return item;
      },err=>{
        item._loading=null;
        throw err;
      });
    }
    return item._loading;
  }
  async function ensureBlobs(group,subset=null){
    if(!group) return;
    const list=(subset||group.items).filter(v=>!v._blobsLoaded);
    if(!list.length) return;
    const keys=list.map(v=>blobKey(group.key,v.id));
    const rows=await dbGetMany('cache',keys);
    for(let i=0;i<list.length;i++){
      const rec=rows[i],item=list[i];
      if(!rec?.blob||!rec?.native) throw Error('AI 版本影像缓存缺失');
      item.blob=rec.blob;
      item.native=rec.native;
      if(rec.preview) item.preview=rec.preview;
      item.sizes=itemSizes(item);
      item._blobsLoaded=true;
    }
  }
  function display(v,group=null){
    if(!v._blobsLoaded) return v.thumb?url(v.thumb):THUMB_BLANK;
    if(fallback.has(v)) return url(v.blob);
    const [ow,oh]=outputPixels(v.roi);
    if(v.preview || Math.max(ow,oh)<=2048) return url(v.preview||v.blob);
    // Old records: resize only when opened, one at a time. No database migration.
    if(!pending.has(v)){
      pending.add(v);
      const session=state, selector='[data-ai-id="'+token(v)+'"]';
      backlog=backlog.then(async()=>{
        if(session!==state || !document.querySelector(selector)){pending.delete(v);return;}
        let bitmap,canvas;
        try{
          const k=2048/Math.max(ow,oh);
          const w=Math.max(1,Math.round(ow*k)),h=Math.max(1,Math.round(oh*k));
          bitmap=await createImageBitmap(v.blob,{resizeWidth:w,resizeHeight:h,resizeQuality:'high'});
          canvas=document.createElement('canvas');
          canvas.width=w;canvas.height=h;
          canvas.getContext('2d').drawImage(bitmap,0,0,w,h);
          v.preview=await canvasBlob(canvas);
          v.sizes=itemSizes(v);
          if(group?.schema===2 && v.preview){
            db('cache',blobKey(group.key,v.id),{blob:v.blob,native:v.native,preview:v.preview}).catch(()=>{});
          }
        }catch{ fallback.add(v); }
        finally{bitmap?.close();if(canvas) canvas.width=0;}
        if(session!==state) return;
        if(!v.preview) fallback.add(v);
        const nodes=document.querySelectorAll(selector);
        for(const el of nodes){
          const src=url(v.preview||v.blob);
          el.dataset.small=src;
          if(el.tagName==='image') el.setAttribute('href',src);
          else if(el.dataset.detail!=='1') el.src=src;
        }
      }).catch(()=>pending.delete(v));
    }
    return url(v.native);
  }
  function detail(root,scale){
    if(!root) return;
    clearTimeout(timers.get(root));
    timers.set(root,setTimeout(()=>{
      if(!root.isConnected) return;
      for(const img of root.querySelectorAll('img[data-ai-id]')){
        const high=scale>1 && Math.max(img.clientWidth,img.clientHeight)*scale*(devicePixelRatio||1)>2048;
        img.dataset.detail=high?'1':'0';
        const src=high?img.dataset.full:img.dataset.small;
        if(src && img.src!==src){
          if(img.balanced){img.balanced.width=0;img.balanced.remove();img.balanced=null;}
          img.style.opacity='';
          img.dataset.loadGen=String((Number(img.dataset.loadGen)||0)+1);
          img.src=src;
        }
      }
    },160));
  }
  function restore(){
    for(const blob of urls.keys()) release(blob);
    const session=state=new Map();
    const g=current?.grid;
    if(!g){ ready=Promise.resolve(); return; }
    const elig=frames.filter(f=>f.key && (isLand(f)||/^S2[A-Z]_MSIL2A_/.test(f.id)));
    if(!elig.length){ ready=Promise.resolve(); return; }
    const v2Keys=elig.map(f=>JSON.stringify(['ai-v2',pid,f.key,f.id,g.epsg,g.l,g.t,g.w,g.h]));
    const v1Keys=elig.map(f=>JSON.stringify(['ai-v1',pid,f.key,f.id,g.epsg,g.l,g.t,g.w,g.h]));
    for(let i=0;i<elig.length;i++){
      session.set(elig[i],{key:v2Keys[i],legacyKey:v1Keys[i],items:[],selected:'original',schema:2});
    }
    ready=dbGetMany('cache',[...v2Keys,...v1Keys]).then(rows=>{
      if(state!==session) return;
      let any=false;
      for(let i=0;i<elig.length;i++){
        const group=session.get(elig[i]);
        const v2=rows[i], v1=rows[elig.length+i];
        if(v2){
          if(v2.version!==2 || !Array.isArray(v2.items)){group.readFailed=true;continue;}
          group.schema=2;
          group.items=v2.items.map(m=>({...m,_blobsLoaded:false}));
          group.selected=v2.selected;
          if(group.items.length) any=true;
        }else if(v1){
          if(v1.version!==1 || !Array.isArray(v1.items)){group.readFailed=true;continue;}
          group.schema=1;
          group.items=v1.items.map(v=>({...v,_blobsLoaded:true,sizes:itemSizes(v)}));
          group.selected=v1.selected;
          if(group.items.length) any=true;
        }
      }
      if(any) draw();
    },()=>{
      if(state!==session) return;
      for(const group of session.values()) group.readFailed=true;
    });
  }
  async function persist(group,{writeItems=[],deleteIds=[]}={}){
    try{
      const entries=[];
      const toWrite=group.schema===1?group.items.filter(v=>v._blobsLoaded):writeItems;
      for(const v of toWrite){
        entries.push([blobKey(group.key,v.id),{blob:v.blob,native:v.native,preview:v.preview||null}]);
      }
      entries.push([group.key,{version:2,selected:group.selected,items:group.items.map(metaOf)}]);
      await dbPutMany('cache',entries,deleteIds.map(id=>blobKey(group.key,id)));
      group.schema=2;
      return true;
    }catch{
      say('AI 版本未写入本机，请另存 PNG。刷新后可能丢失本次修改');
      return false;
    }
  }
  function kind(v){return (v.full?'AI 整帧':'AI 局部')+(v.roi.step===15?' B8 ×3 实验':v.roi.step===30?' ×'+v.roi.scale+' 实验':'');}
  function layers(i){
    const group=state.get(frames[i]);
    if(!group || group.selected==='original') return [];
    if(group.selected==='locals') return group.items.filter(v=>!v.full);
    return group.items.filter(v=>v.id===group.selected);
  }
  function badge(i){
    const list=state.get(frames[i])?.items;
    if(!list?.length) return '';
    const text=list.length>1?'AI ×'+list.length:kind(list[0]);
    return '<button class="aiBadge" title="查看和管理增强版本" onclick="event.stopPropagation();AI.manage('+i+')">✧ '+escapeHTML(text)+'</button>';
  }
  function thumbnail(i){
    const active=layers(i);
    if(!active.length) return '<img loading="lazy" decoding="async" '+thumbAttr(i)+' alt="">';
    const frame=frames[i];
    const ratio=frame?.w>0&&frame?.h>0?frame.w/frame.h:1;
    const pieces=active.map(v=>{
      const [left,top,width,height]=v.box;
      const [ow,oh]=outputPixels(v.roi);
      const thumbBlob=v.thumb||v.preview||(v._blobsLoaded?(Math.max(ow,oh)>2048?v.native:v.blob):null);
      const src=thumbBlob?url(thumbBlob):THUMB_BLANK;
      return '<img class="aiPatch" loading="lazy" decoding="async" data-ai-id="'+token(v)+'" src="'+escapeHTML(src)+'" alt="" style="left:'+(left*100)+'%;top:'+(top*100)+'%;width:'+(width*100)+'%;height:'+(height*100)+'%">';
    });
    return '<span class="aiThumb" role="img" aria-label="增强缩略图"><span class="aiThumbFrame" style="width:min(100cqw,calc(100cqh * '+ratio+'));height:min(100cqh,calc(100cqw / '+ratio+'))">'+
      '<img loading="lazy" decoding="async" '+thumbAttr(i)+' alt="">'+pieces.join('')+'</span></span>';
  }
  function hydrateStagePatch(group,v){
    const session=state, id=token(v);
    ensureItemBlobs(group,v).then(()=>{
      if(session!==state) return;
      const small=display(v,group), full=url(v.blob);
      for(const el of document.querySelectorAll('img[data-ai-id="'+id+'"]')){
        el.dataset.small=small;
        el.dataset.full=full;
        if(el.classList.contains('aiPatch')){
          if(!v.thumb) el.src=small;
        }else{
          if(el.balanced){el.balanced.width=0;el.balanced.remove();el.balanced=null;}
          el.style.opacity='';
          el.src=el.dataset.detail==='1'?full:small;
        }
      }
    },()=>{});
  }
  function source(i,side=false){
    const group=state.get(frames[i]);
    const original='<img alt="'+escapeHTML(date(i))+'" onload="balancePreview(this,'+i+')" src="'+escapeHTML(photos[i])+'">';
    const patches=layers(i).map(v=>{
      const [x,y,w,h]=v.box.map(n=>n*100+'%');
      if(!v._blobsLoaded && group) hydrateStagePatch(group,v);
      const small=display(v,group);
      const full=v._blobsLoaded?url(v.blob):small;
      return '<img decoding="async" onload="balancePreview(this,'+i+')" data-ai-id="'+token(v)+'" data-small="'+escapeHTML(small)+'" data-full="'+escapeHTML(full)+'" alt="'+escapeHTML(kind(v))+'" src="'+escapeHTML(small)+'" style="object-fit:fill;left:'+x+';top:'+y+';width:'+w+';height:'+h+'">';
    }).join('');
    return '<div class="aiLayer" '+(side?'id="left" style="clip-path:inset(0 '+(100-cut)+'% 0 0)"':'')+'>'+original+patches+'</div>';
  }
  async function ensureRead(group){
    if(!group?.readFailed) return;
    const [v2,v1]=await dbGetMany('cache',[group.key,group.legacyKey]).catch(()=>{throw Error('无法读取历史 AI 版本，请重试，已阻止覆盖');});
    if(v2){
      if(v2.version!==2 || !Array.isArray(v2.items)) throw Error('历史 AI 数据不兼容，已阻止覆盖');
      if(group.readFailed){
        group.schema=2;
        group.items=v2.items.map(m=>({...m,_blobsLoaded:false}));
        group.selected=v2.selected||'original';
        group.readFailed=false;
      }
      return;
    }
    if(v1 && (v1.version!==1 || !Array.isArray(v1.items))) throw Error('历史 AI 数据不兼容，已阻止覆盖');
    if(group.readFailed){
      group.schema=v1?1:2;
      group.items=(v1?.items||[]).map(v=>({...v,_blobsLoaded:true,sizes:itemSizes(v)}));
      group.selected=v1?.selected||'original';
      group.readFailed=false;
    }
  }
  async function waitForExport(indices){
    const session=state;
    await ready;
    if(session!==state) throw Error('项目已切换，请重新打开导出窗口');
    await Promise.all(indices.map(async i=>{
      const group=state.get(frames[i]);
      await ensureRead(group);
      if(group && !group.readFailed){
        const active=layers(i);
        if(active.length) await ensureBlobs(group,active);
      }
    }));
    const failed=indices.filter(i=>state.get(frames[i])?.readFailed);
    if(failed.length) throw Error('AI 版本读取失败：'+failed.map(date).join('、')+'。请重新打开项目后重试。');
  }
  function exportLayersFor(i,[x,y,w,h]){
    return layers(i).filter(({box:[l,t,r,b]}) =>
      Math.min(x+w,l+r)-Math.max(x,l)>1e-10 &&
      Math.min(y+h,t+b)-Math.max(y,t)>1e-10);
  }
  async function overlay(ctx,i,x,y,w,h,crop){
    await waitForExport([i]);
    const versions=exportLayersFor(i,crop);
    for(const v of versions){
      const [l,t,r,b]=v.box;
      const drawW=r*w, drawH=b*h;
      const srcBlob=v.preview && Math.max(drawW,drawH)<=2048 ? v.preview : v.blob;
      const img=new Image();
      img.src=url(srcBlob);
      await img.decode();
      const lut=balanceLut(i);
      const layer=lut?await balancedCanvas(img,lut):img;
      ctx.drawImage(layer,x+l*w,y+t*h,drawW,drawH);
      if(lut)layer.width=0;
    }
  }
  let dialogSize=null;
  function sizeDialog(){
    const dlg=$('dlg'),expand=document.createElement('button');
    const grip=document.createElement('button');
    dlg.classList.add('aiDialog');
    expand.className='flat';
    expand.textContent='最大化';
    dlg.querySelector('h2').after(expand);
    grip.className='aiGrip';
    grip.textContent='◢';
    grip.title='拖动调整窗口大小，方向键微调';
    grip.setAttribute('aria-label',grip.title);
    dlg.append(grip);
    function size(w,h){
      const width=Math.min(innerWidth*.96,Math.max(310,w));
      const height=Math.min(innerHeight*.96,Math.max(340,h));
      dialogSize=[width,height];
      dlg.style.width=width+'px';
      dlg.style.height=height+'px';
    }
    if(dialogSize) size(...dialogSize);
    expand.onclick=()=>{
      const big=dlg.classList.toggle('aiMax');
      expand.textContent=big?'还原':'最大化';
      grip.hidden=big;
    };
    let origin;
    grip.onpointerdown=e=>{
      if(e.button!==0 || !e.isPrimary) return;
      grip.setPointerCapture(e.pointerId);
      origin=[e.clientX,e.clientY,dlg.offsetWidth,dlg.offsetHeight];
    };
    grip.onpointermove=e=>{
      if(!grip.hasPointerCapture(e.pointerId))return;
      size(origin[2]+2*(e.clientX-origin[0]),origin[3]+2*(e.clientY-origin[1]));
    };
    grip.onkeydown=e=>{
      const step={ArrowLeft:[-20,0],ArrowRight:[20,0],ArrowUp:[0,-20],ArrowDown:[0,20]}[e.key];
      if(!step)return;
      e.preventDefault();
      size(dlg.offsetWidth+step[0],dlg.offsetHeight+step[1]);
    };
    dlg.addEventListener('close',()=>{
      dlg.classList.remove('aiDialog','aiMax');
      dlg.style.removeProperty('width');
      dlg.style.removeProperty('height');
      clearCompare();
    },{once:true});
  }
  let compareView;
  function clearCompare(){
    compareView?.destroy();
    compareView=null;
  }
  function enableCompare(v,wrap,ai,native){
    const stage=document.createElement('div');
    stage.id='aiStage';
    stage.innerHTML='<div class="view interactiveView" tabindex="0" aria-label="增强对照图"></div>'+
      '<button class="north" title="回正方向" aria-label="回正方向"><span>N<br><b>▲</b></span></button>'+
      '<output class="chip"></output><div class="tools"><button aria-label="放大">＋</button>'+
      '<button aria-label="缩小">−</button><button aria-label="全部复位">⌖</button></div>';
    wrap.replaceWith(stage);
    stage.firstChild.append(wrap);
    wrap.style.cssText='position:relative;line-height:0;flex:none';
    const fitPair=()=>{
      const k=Math.min(stage.clientWidth/v.roi.w,stage.clientHeight/v.roi.h);
      wrap.style.width=k*v.roi.w+'px';
      wrap.style.height=k*v.roi.h+'px';
    };
    fitPair();
    const resize=new ResizeObserver(()=>{fitPair();controller.render();});
    resize.observe(stage);
    for(const img of [ai,native]){
      Object.assign(img.style,{position:'absolute',inset:'0',width:'100%',height:'100%',objectFit:'fill'});
    }
    const chip=stage.querySelector('output');
    const controller=imageViewport(stage.firstChild,()=>wrap,stage.querySelector('.north'),
      (percent,angle)=>{chip.textContent=percent+'% · '+angle+'°';detail(wrap,percent/100);});
    compareView={destroy(){resize.disconnect();controller.destroy();}};
    stage.querySelectorAll('.tools button').forEach((button,index)=>{
      button.onclick=()=>index===2?controller.reset():controller.scale(index===0?1.25:0.8);
    });
    controller.render();
  }
  // Compute on download so existing IndexedDB versions also get short names.
  function pngName(frame){
    const region=places[areaPreset(current)]?.[0] || '自定义';
    const stamp=frame.id.match(/_(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?:_|$)/);
    if(!stamp) return region+'_'+frame.date.replaceAll('-','')+'.png';
    const [,year,month,day,hour,minute,second]=stamp.map(Number);
    const local=new Date(Date.UTC(year,month-1,day,hour+8,minute,second));
    return region+'_'+local.toISOString().slice(0,19).replace(/[-:]/g,'').replace('T','_')+'.png';
  }
  function show(v,out,frame,group=null){
    const wrap=document.createElement('div'),slide=document.createElement('input');
    const ai=new Image(),native=new Image();
    ai.decoding='async';
    ai.dataset.aiId=token(v);
    ai.dataset.full=url(v.blob);
    ai.src=ai.dataset.small=display(v,group); native.src=url(v.native);
    ai.alt=kind(v);native.alt=(v.roi.step===15?'全色融合 ':'原生 ')+(v.roi.step||10)+' m';
    ai.style.width='100%';
    wrap.style.cssText='position:relative;line-height:0;margin-top:10px';
    native.style.cssText='width:100%;height:100%;position:absolute;inset:0;image-rendering:pixelated';
    slide.type='range';slide.style.width='100%';slide.setAttribute('aria-label','原图比例');
    slide.oninput=()=>native.style.clipPath='inset(0 '+(100-slide.value)+'% 0 0)';
    slide.oninput();
    wrap.append(ai,native);
    const save=document.createElement('button');
    save.textContent='保存 PNG';
    const name=pngName(frame);
    save.title=name;
    save.onclick=()=>{
      const receipt=download(v.blob,name);
      save.textContent='已请求下载 · 再次保存 PNG';
      save.title=receipt;
    };
    const info=document.createElement('p');
    info.textContent=(v.roi.step===15?'左全色融合 · 右 ':'左原片 · 右 ')+kind(v)+' · '+pixels(v.roi)+' px · 模型 '+v.hash.slice(0,12);
    out.replaceChildren(wrap,slide,info,save);
    if(out.id==='aiCompare') enableCompare(v,wrap,ai,native);
  }
  function manage(i){
    const group=state.get(frames[i]);
    if(!group?.items.length) return;
    stop();mode=0;now=i;resetView();
    modal('影像版本 · '+date(i),
      '<label>显示版本<select id="aiVersions"></select></label><div id="aiCompare"></div><button id="aiRemove">删除此版本</button><p>AI 结果仅保存在当前浏览器，需要迁移时请在项目归档中勾选包含 AI。重叠区域优先显示较新的结果。</p>',
      '应用并关闭',async()=>{
        const choice=select.value;
        group.selected=choice;
        closeDlg();draw();
        await persist(group);
      });
    sizeDialog();
    const select=$('aiVersions'),out=$('aiCompare'),remove=$('aiRemove');
    let previewRev=0;
    async function preview(){
      const rev=++previewRev;
      clearCompare();
      const item=group.items.find(v=>v.id===select.value);
      remove.hidden=!item;
      if(!item){
        out.textContent=select.value==='locals'?'将按各自位置叠加全部局部增强结果。':'保留原始影像，关闭 AI 叠加。';
        return;
      }
      if(!item._blobsLoaded){
        out.textContent='正在读取增强版本…';
        try{ await ensureItemBlobs(group,item); }
        catch(err){ if(rev===previewRev && out.isConnected) out.textContent=err.message; return; }
        if(rev!==previewRev || !out.isConnected || !$('dlg').open) return;
      }
      show(item,out,frames[i],group);
    }
    function options(){
      select.replaceChildren(new Option('原始影像','original'));
      if(group.items.filter(v=>!v.full).length>1) select.add(new Option('全部局部叠加','locals'));
      for(const v of [...group.items].reverse()){
        const r=v.roi;
        select.add(new Option(kind(v)+' · '+new Date(v.time).toLocaleString()+' · '+pixels(r)+' · '+r.l+', '+r.t+' · '+v.hash.slice(0,8),v.id));
      }
      select.value=group.selected;
      preview();
    }
    select.onchange=preview;
    remove.onclick=async()=>{
      const item=group.items.find(v=>v.id===select.value);
      if(!item||!confirm('删除此 AI 版本？原始影像会保留。')) return;
      const items=group.items.filter(v=>v!==item);
      let selected=group.selected;
      if(selected===item.id) selected='original';
      const locals=items.filter(v=>!v.full);
      if(selected==='locals' && locals.length<2) selected=locals[0]?.id||'original';
      remove.disabled=$('ok').disabled=true;
      const nextGroup={...group,items,selected};
      const ok=await persist(nextGroup,{deleteIds:[item.id]});
      remove.disabled=false;
      if(ok){
        Object.assign(group,{items,selected,schema:2});
        if(item.blob) release(item.blob);
        if(item.native) release(item.native);
        if(item.preview) release(item.preview);
        if(item.thumb) release(item.thumb);
        if(state.get(frames[i])===group) draw();
      }
      if(!select.isConnected || !$('dlg').open) return;
      $('ok').disabled=false;
      if(!ok){clearCompare();out.textContent='未能保存删除操作，原版本仍保留。';return;}
      if(!items.length) closeDlg(); else options();
    };
    options();
  }
  function pixels(r){ const pitch=(r.step||10)/(r.scale||4); return Math.round(r.w/pitch)+' × '+Math.round(r.h/pitch); }
  function key(roi,hash){return [hash+(roi.step===15?'-pan15':roi.inputSide===160?'-160':''),roi.l,roi.t,roi.w,roi.h].join(':');}
  async function find(f,roi,hash,allowCover=false){
    await ready;
    const group=state.get(f);
    await ensureRead(group);
    const items=group?.items;
    const exact=items?.find(v=>v.id===key(roi,hash));
    const hit=exact || (allowCover ? items?.find(({hash:model,roi:r})=>model===hash && (r.inputSide||128)===(roi.inputSide||128) && (r.step||10)===(roi.step||10) && (r.scale||4)===(roi.scale||4) &&
      r.l<=roi.l && r.t>=roi.t && r.l+r.w>=roi.l+roi.w && r.t-r.h<=roi.t-roi.h) : null);
    if(hit && !hit._blobsLoaded) await ensureItemBlobs(group,hit);
    return hit;
  }
  async function selectResult(f,v,out,status){
    const group=state.get(f);
    if(!group) throw Error('项目已切换，请重新打开影像');
    await ensureRead(group);
    const reused=group.items.includes(v);
    if(!reused) group.items.push(v);
    group.selected=v.id;
    group.readFailed=false;
    if(out && !v.full && group.items.filter(item=>!item.full).length>1 && !reused) group.selected='locals';
    const saved=persist(group,{writeItems:reused?[]:[v]});
    if(out?.isConnected && $('dlg').open) show(v,out,f,group);
    if(out && frames[now]===f){mode=0;resetView();}
    if(out) draw();
    const persisted=await saved;
    if(!out) return persisted;
    status.textContent=(reused?'已复用相同结果':'超清完成')+' · 已应用 · '+pixels(v.roi)+' px'+(persisted?' · 已保存到本机影像库':' · 仅本次会话有效，请立即保存 PNG');
    return persisted;
  }
  async function save(f,g,roi,hash,blob,native,out,status,previews={}){
    const original=await canvasBlob(native);
    const box=[(roi.l-g.l)/g.w,(g.t-roi.t)/g.h,roi.w/g.w,roi.h/g.h];
    const v={id:key(roi,hash),roi,hash,time:Date.now(),box,blob,...previews,native:original,
      full:roi.w===g.w && roi.h===g.h,_blobsLoaded:true};
    v.sizes=itemSizes(v);
    return selectResult(f,v,out,status);
  }
  function selectedFile(frame){
    const group=state.get(frame);
    const item=group?.items.find(v=>v.id===group.selected);
    return item?.blob && {blob:item.blob,name:pngName(frame)};
  }
  async function archiveGroup(f){
    await ready;
    const group=state.get(f);
    await ensureRead(group);
    if(group?.items.length) await ensureBlobs(group);
    return group;
  }
  async function estimateSizes(list){
    await ready;
    let bytes=0,versions=0;
    for(const f of list){
      const group=state.get(f);
      if(!group?.items.length) continue;
      for(const v of group.items){
        const s=itemSizes(v);
        bytes+=s.blob+s.native+s.preview+s.thumb;
        versions++;
      }
    }
    return {bytes,versions};
  }
  return {archiveGroup,estimateSizes,versionKey:key,selectedFile,detail,waitForExport,exportLayersFor,restore,badge,layers,thumbnail,source,overlay,manage,save,find,selectResult};
})();
