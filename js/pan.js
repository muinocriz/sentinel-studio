// Local C2 Level-1 B8 + Level-2 RGB. Transfer bounded high frequencies only.
async function panReader(file,g,signal){
  const tif=await GeoTIFF.fromBlob(file), im=await tif.getImage();
  const epsg=im.getGeoKeys()?.ProjectedCSTypeGeoKey;
  const [dx,dy]=im.getResolution(),[x0,, ,y0]=im.getBoundingBox();
  if(!/^32[67](0[1-9]|[1-5][0-9]|60)$/.test(epsg)||im.getSamplesPerPixel()!==1||
      Math.abs(dx-15)>.01||Math.abs(dy+15)>.01)
    throw Error('B8 必须是带 UTM 坐标的单波段 15 米 GeoTIFF');
  const project=epsg===g.epsg?p=>p:proj4(zoneCRS(g.epsg),zoneCRS(epsg)).forward;
  const corners=[0,1].flatMap(i=>[0,1].map(j=>project([g.l+i*g.w,g.t-j*g.h])));
  const xs=corners.map(p=>(p[0]-x0)/dx),ys=corners.map(p=>(p[1]-y0)/dy);
  const l=Math.max(0,Math.floor(Math.min(...xs))-3),r=Math.min(im.getWidth(),Math.ceil(Math.max(...xs))+3);
  const t=Math.max(0,Math.floor(Math.min(...ys))-3),b=Math.min(im.getHeight(),Math.ceil(Math.max(...ys))+3);
  if(l>=r||t>=b)return null;
  if((r-l)*(b-t)>32000000)throw Error('B8 窗口过大，请缩小取景');
  const [pixels]=await im.readRasters({window:[l,t,r,b],signal});
  return (x,y)=>{
    const p=project([x,y]),i=Math.floor((p[0]-x0)/dx)-l,j=Math.floor((p[1]-y0)/dy)-t;
    const stride=r-l;
    if(i<1||j<1||i>=stride-1||j>=b-t-1)return;
    const k=j*stride+i,center=pixels[k];
    if(!center)return;
    let sum=0;
    for(let a=-1;a<=1;a++)for(let c=-1;c<=1;c++){
      const n=pixels[k+a*stride+c];
      if(!n)return;
      sum+=n;
    }
    return Math.min(1.4,Math.max(.6,9*center/sum));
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
          if(j%96===0){await rangeDelay(1,signal);signal.throwIfAborted();}
          for(let i=0;i<width;i++){
            const pos=j*width+i;
            if(data[pos])continue;
            const v=gain(g.l+(i+.5)*g.w/width,g.t-(j+.5)*g.h/height);
            if(v){data[pos]=v;count++;}
          }
        }
      }
      if(!count)throw Error('全色波段未覆盖当前取景，请检查文件与坐标');
      const canvas=document.createElement('canvas');
      canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d'),sources=await sourceItems(frame,grid,signal);
      let valid=0;
      for(let j=0;j<height;j+=128){
        signal.throwIfAborted();
        status.textContent='融合原始 RGB · '+Math.floor(j/height*100)+'%';
        const n=Math.min(128,height-j);
        const bands=await readBands(frame,{...g,t:g.t-g.h*j/height,h:g.h*n/height},width,n,['red','green','blue'],signal,30,sources);
        const image=ctx.createImageData(width,n);
        for(let i=0;i<n*width;i++){
          const v=data[j*width+i];
          if(!v||!Number.isFinite(bands[0][i]))continue;
          for(let c=0;c<3;c++)image.data[4*i+c]=850*bands[c][i]*(1+amount*(v-1));
          image.data[4*i+3]=255;valid++;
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
