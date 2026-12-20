// Optional display detail only. No credentials in frames or worker messages.
const panEligible=f=>/^L[789]_C2_/.test(f.id);
async function archivePan(id,g,signal){
  const [sat,,path,date]=id.split('_');
  if(!/^L[CE]0[78]$/.test(sat)||!/^\d{6}$/.test(path)||!/^\d{8}$/.test(date))
    throw Error('旧归档无此卫星');
  const prefix=sat+'/01/'+path.slice(0,3)+'/'+path.slice(3)+'/'+sat+'_L1TP_'+path+'_'+date+'_';
  const api='https://storage.googleapis.com/storage/v1/b/gcp-public-data-landsat/o';
  const response=await fetch(api+'?'+new URLSearchParams({prefix,fields:'items(name,size)',maxResults:150}),{signal,credentials:'omit'});
  if(!response.ok)throw Error('归档 HTTP '+response.status);
  const files=(await response.json()).items||[];
  const item=files.find(({name})=>{
    const [dir,file]=name.split('/').slice(-2);
    return name.startsWith(prefix)&&/_01_T1$/.test(dir)&&file===dir+'_B8.TIF';
  });
  if(!item)throw Error('未匹配同轨同日 B8');
  const url=new URL(api+'/'+encodeURIComponent(item.name)+'?alt=media');
  if (typeof GeoTIFF === "undefined") await ensureGeoTIFF();
  signal.throwIfAborted();
  let failure;
  const tif=await GeoTIFF.fromCustomClient({async request({headers}){
    try{
      const {buf}=await fetchBlock(url,headers.Range,signal);
      const start=Number(headers.Range.match(/\d+/)[0]);
      return {ok:true,status:206,getData:()=>buf,getHeader:k=>k.toLowerCase()==='content-range'
        ? 'bytes '+start+'-'+(start+buf.byteLength-1)+'/'+item.size:'application/octet-stream'};
    }catch(e){failure=e;throw e;}
  }},{blockSize:262144,cacheSize:32},signal);
  try{return await panReader(null,g,signal,tif);}catch(e){throw failure||e;}
}
async function panDetail(frame,g,parent,localFiles=[]){
  const width=Math.round(g.w/15),height=Math.round(g.h/15);
  if(!panEligible(frame)||!width||!height)return {};
  if(Math.max(width,height)>2500)return {reason:'B8 单边超过 2500 像素'};
  const ctrl=new AbortController(),signal=ctrl.signal;
  const cancel=()=>ctrl.abort();
  parent.throwIfAborted();
  parent.addEventListener('abort',cancel,{once:true});
  const timer=setTimeout(cancel,45000);
  try{
    const ids=frame.itemIds||frame.tiles.map(t=>t.id);
    const readers=[],issues=[];
    if(localFiles.length){
      const scenes=ids.map(id=>id.split('_')).map(p=>[p[0],p[2],p[3]].join('_'));
      for(const file of localFiles){
        const m=/^(L[CE]0[789])_L1(?:TP|GT|GS)_(\d{6})_(\d{8})_\d{8}_02_(?:T1|T2|RT)_B8\.TIFF?$/i.exec(file.name);
        if(!m||!scenes.includes(m.slice(1).join('_').toUpperCase()))continue;
        const read=await panReader(file,g,signal);
        if(read)readers.push(read);
      }
      if(!readers.length)return {reason:'所选 B8 与场景或范围不匹配'};
    }else if(/^L[89]/.test(frame.id)&&window.cdsePanReady?.()){
      try{
        const tif=await cdsePan(ids,g,width,height,signal);
        const im=await tif.getImage();
        if(im.getWidth()!==width||im.getHeight()!==height||im.getSamplesPerPixel()!==1)
          throw Error('B8 尺寸不符');
        const [pixels]=await im.readRasters({signal});
        readers.push((x,y)=>panGain(pixels,width,height,Math.floor((x-g.l)*width/g.w),Math.floor((g.t-y)*height/g.h)));
      }catch(e){issues.push(e.message);}
    }
    if(!readers.length&&frame.id[1]!=='9'){
      const settled=await Promise.all(ids.map(id=>archivePan(id,g,signal).catch(e=>{issues.push(e.message);return null;})));
      signal.throwIfAborted();
      for(const read of settled) if(read) readers.push(read);
    }
    if(!readers.length)return {reason:issues[0]||'未连接 CDSE 或无可用 B8'};
    const gains=new Uint8Array(width*height);
    let used=0;
    for(let j=0;j<height;j++){
      if((j&127)===0){await new Promise(r=>setTimeout(r,0));signal.throwIfAborted();}
      const py=g.t-(j+.5)*g.h/height, rowBase=j*width;
      for(let i=0;i<width;i++){
        const px=g.l+(i+.5)*g.w/width;
        for(const read of readers){
          const gain=read(px,py);
          if(!Number.isFinite(gain))continue;
          gains[rowBase+i]=Math.round(128*(1+.75*(gain-1)));
          used++;break;
        }
      }
    }
    return used?{width,height,gains}:{reason:'B8 无有效重叠'};
  }catch(e){
    parent.throwIfAborted();
    return {reason:signal.aborted?'B8 超时':e.message};
  }finally{clearTimeout(timer);parent.removeEventListener('abort',cancel);}
}
function panGain(pixels,stride,height,i,j){
  if(i<1||j<1||i>=stride-1||j>=height-1)return;
  const k=j*stride+i, up=k-stride, dn=k+stride;
  const p0=pixels[up-1],p1=pixels[up],p2=pixels[up+1];
  const p3=pixels[k-1],p4=pixels[k],p5=pixels[k+1];
  const p6=pixels[dn-1],p7=pixels[dn],p8=pixels[dn+1];
  if(!(p0>0&&p1>0&&p2>0&&p3>0&&p4>0&&p5>0&&p6>0&&p7>0&&p8>0))return;
  const g=9*p4/(p0+p1+p2+p3+p4+p5+p6+p7+p8);
  return g>1.4?1.4:g<.6?.6:g;
}
// Local C2 Level-1 B8 + Level-2 RGB. Transfer bounded high frequencies only.
async function panReader(file,g,signal,remote){
  if (!remote && typeof GeoTIFF === "undefined") await ensureGeoTIFF();
  const tif=remote||await GeoTIFF.fromBlob(file), im=await tif.getImage();
  const epsg=im.getGeoKeys()?.ProjectedCSTypeGeoKey;
  const [dx,dy]=im.getResolution(),[x0,, ,y0]=im.getBoundingBox();
  if(!/^32[67](0[1-9]|[1-5][0-9]|60)$/.test(epsg)||im.getSamplesPerPixel()!==1||
      Math.abs(dx-15)>.01||Math.abs(dy+15)>.01)
    throw Error('B8 必须是带 UTM 坐标的单波段 15 米 GeoTIFF');
  const project=epsg===g.epsg?p=>p:proj4(zoneCRS(g.epsg),zoneCRS(epsg)).forward;
  const corners=[
    [g.l,g.t],[g.l+g.w/2,g.t],[g.l+g.w,g.t],
    [g.l,g.t-g.h/2],[g.l+g.w,g.t-g.h/2],
    [g.l,g.t-g.h],[g.l+g.w/2,g.t-g.h],[g.l+g.w,g.t-g.h]
  ].map(project);
  const xs=corners.map(p=>(p[0]-x0)/dx),ys=corners.map(p=>(p[1]-y0)/dy);
  const l=Math.max(0,Math.floor(Math.min(...xs))-3),r=Math.min(im.getWidth(),Math.ceil(Math.max(...xs))+3);
  const t=Math.max(0,Math.floor(Math.min(...ys))-3),b=Math.min(im.getHeight(),Math.ceil(Math.max(...ys))+3);
  if(l>=r||t>=b)return null;
  if((r-l)*(b-t)>32000000)throw Error('B8 窗口过大，请缩小取景');
  const [pixels]=await im.readRasters({window:[l,t,r,b],signal});
  const stride=r-l, bh=b-t, invDx=1/dx, invDy=1/dy;
  if(epsg===g.epsg){
    return (x,y)=>panGain(pixels,stride,bh,Math.floor((x-x0)*invDx)-l,Math.floor((y-y0)*invDy)-t);
  }
  return (x,y)=>{
    const p=project([x,y]);
    return panGain(pixels,stride,bh,Math.floor((p[0]-x0)*invDx)-l,Math.floor((p[1]-y0)*invDy)-t);
  };
}
function openPan(){
  const frame=frames[now],grid=current?.grid;
  if(!grid||!/^L[789]_C2_/.test(frame?.id)||!frame.itemIds?.length)
    return say('请先选择有原始场景记录的 Landsat 7、8 或 9 影像');
  const [x,y,w,h]=framing.box();
  const g={...grid,l:grid.l+x*grid.w,t:grid.t-y*grid.h,w:w*grid.w,h:h*grid.h};
  const width=Math.round(g.w/15),height=Math.round(g.h/15);
  const scenes=frame.itemIds.map(id=>id.split('_')).map(p=>[p[0],p[2],p[3]].join('_'));
  processingDialog('全色锐化 · '+frame.date,
    '<p>当前取景 '+width+' × '+height+' px · 15 m 网格。选择同一卫星、轨道和日期的 Collection 2 Level-1 原名 B8.TIF，可多选。仅用于视觉对比，不改变 NDVI。结果需另存。</p>'+
    '<details><summary>所需场景</summary><pre id="panScenes"></pre></details>'+
    '<label>本地全色波段<input id="panFile" type="file" multiple accept=".tif,.tiff"></label>'+
    '<label>细节强度 %<input id="panAmount" type="number" min="0" max="100" value="75"></label>',
    async(signal,status,out)=>{
      const amount=$('panAmount').valueAsNumber/100;
      if(!(amount>=0&&amount<=1))throw Error('强度应为 0 至 100');
      if(width<1||height<1||Math.max(width,height)>HD_LIMIT||width*height>24000000)
        throw Error('请调整取景至 2400 万像素以内，单边不超过 '+HD_LIMIT);
      const files=[...$('panFile').files],seen=new Set();
      if(!files.length)throw Error('请选择同次过境的 B8 文件');
      const data=new Float32Array(width*height);
      let count=0;
      for(const file of files){
        const m=/^(L[CE]0[789])_L1(?:TP|GT|GS)_(\d{6})_(\d{8})_\d{8}_02_(?:T1|T2|RT)_B8\.TIFF?$/i.exec(file.name);
        const key=m?.slice(1).join('_').toUpperCase();
        if(!scenes.includes(key)||seen.has(key))throw Error('场景不匹配或重复 · '+file.name);
        seen.add(key);
        status.textContent='读取 B8 · '+seen.size+'/'+files.length;
        const gain=await panReader(file,g,signal);
        if(!gain)continue;
        for(let j=0;j<height;j++){
          if((j&127)===0){await rangeDelay(1,signal);signal.throwIfAborted();}
          const py=g.t-(j+.5)*g.h/height, rowBase=j*width;
          for(let i=0;i<width;i++){
            const pos=rowBase+i;
            if(data[pos])continue;
            const v=gain(g.l+(i+.5)*g.w/width,py);
            if(v){data[pos]=v;count++;}
          }
        }
      }
      if(!count)throw Error('全色波段未覆盖当前取景，请检查文件与坐标');
      const canvas=document.createElement('canvas');
      canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d'),sources=await sourceItems(frame,grid,signal);
      const readRange=hdRangeReader((isLowMemoryDevice()?8:32)*1024**2);
      let valid=0;
      for(let j=0;j<height;j+=128){
        signal.throwIfAborted();
        status.textContent='融合原始 RGB · '+Math.floor(j/height*100)+'%';
        const n=Math.min(128,height-j);
        const bands=await readBands(frame,{...g,t:g.t-g.h*j/height,h:g.h*n/height},width,n,['red','green','blue'],signal,30,sources,readRange);
        const image=ctx.createImageData(width,n);
        const outData=image.data, b0=bands[0], b1=bands[1], b2=bands[2];
        for(let i=0;i<n*width;i++){
          const v=data[j*width+i];
          if(!v||!Number.isFinite(b0[i]))continue;
          const k=850*(1+amount*(v-1)), p=i*4;
          outData[p]=k*b0[i]; outData[p+1]=k*b1[i]; outData[p+2]=k*b2[i];
          outData[p+3]=255; valid++;
        }
        ctx.putImageData(image,0,j);
      }
      if(!valid)throw Error('B8 与彩色波段没有共同有效区域');
      const partial=valid<width*height;
      presentRaster(canvas,out,workExportStem());
      status.textContent='融合完成 · 覆盖 '+(100*valid/(width*height)).toFixed(2)+'%'+(partial?'，缺幅透明，可补选重试':'')+' · 请另存 PNG';
      return {warning:partial};
    },'开始融合');
  $('panScenes').textContent=scenes.join('\n');
}
