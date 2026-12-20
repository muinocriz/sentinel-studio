// Derived products always resolve the source pass, never the display JPEG.
async function sourceItems(frame, grid, signal) {
  const ids = frame.itemIds;
  const start = Date.parse(frame.date + 'T00:00:00+08:00');
  const q = new URLSearchParams({
    bbox: grid.bbox.join(','), limit: 100,
    datetime: new Date(start).toISOString() + '/' + new Date(start+86399999).toISOString()
  });
  const catalog=isLand(frame)?landsatCatalog:endpoint;
  let next=catalog+'?'+q;
  const seen=new Set(), items=[];
  while(next){
    if(seen.has(next)||new URL(next).origin!==new URL(catalog).origin)
      throw Error('目录分页链接异常');
    seen.add(next);
    const data=await catalogPage(next,signal);
    items.push(...data.features.filter(it=>!ids||ids.includes(it.id)));
    next=data.links?.find(l=>l.rel==='next')?.href;
  }
  const row = (isLand(frame)?landRows(items):group(items))
    .find(r => r.id === frame.id);
  const names = row?.tiles.map(sceneName);
  const expected=isLand(frame)&&ids?ids:frame.tiles.split(' + ');
  if (!row || (ids ? ids.length!==names.length || names.some(n=>!expected.includes(n)) ||
      ids.some(id=>!row.tiles.some(t=>t.id===id)) : names.slice().sort().join()!==expected.sort().join()))
    throw Error('无法匹配原始过境及全部图幅，请重新检索取图');
  // Preserve the overlap priority of the source frame, even if STAC reordered it.
  if(ids) return row.tiles.sort((a,b)=>ids.indexOf(a.id)-ids.indexOf(b.id));
  return planTiles(row.tiles,grid).map(({it})=>it);
}

function hasSource(f) {
  return current?.grid?.bbox && (isLand(f)||/^S2[A-Z]_MSIL2A_/.test(f.id));
}

async function readBands(frame, grid, w, h, keys, signal, spacing=10, sources=null,readRange=undefined) {
  sources ??= await sourceItems(frame,current.grid,signal);
  // Limit decoded native windows while keeping output pixel centres on one grid.
  if(grid.w*grid.h>1600000000 && (h>1||w>1)){
    const vertical=(grid.h>=grid.w && h>1)||w===1;
    const size=vertical?h:w, split=Math.floor(size/2);
    const combined=keys.map(()=>new Float32Array(w*h));
    for(const [offset,length] of [[0,split],[split,size-split]]){
      const sub=vertical
        ? {...grid,t:grid.t-offset*grid.h/h,h:length*grid.h/h}
        : {...grid,l:grid.l+offset*grid.w/w,w:length*grid.w/w};
      const width=vertical?w:length, height=vertical?length:h;
      const part=await readBands(frame,sub,width,height,keys,signal,spacing,sources,readRange);
      part.forEach((plane,c)=>{
        for(let y=0;y<height;y++)
          combined[c].set(plane.subarray(y*width,(y+1)*width),vertical?(y+offset)*w:y*w+offset);
      });
    }
    return combined;
  }
  const planes = keys.map(()=>new Float32Array(w*h).fill(NaN));
  let remaining=w*h;
  for (const it of sources) {
    if(!remaining) break;
    signal.throwIfAborted();
    const epsg = it.properties['proj:epsg'];
    if (!epsg) throw Error('缺少图幅坐标系');
    const project = epsg===grid.epsg ? p=>p : proj4(zoneCRS(grid.epsg),zoneCRS(epsg)).forward;
    const corners = [0,1].flatMap(i=>[0,1].map(j=>project([grid.l+i*grid.w,grid.t-j*grid.h])));
    const xs=corners.map(p=>p[0]), ys=corners.map(p=>p[1]);
    const bounds=[Math.min(...xs)-100,Math.min(...ys)-100,Math.max(...xs)+100,Math.max(...ys)+100];
    const readers = await Promise.all(keys.map(async key=>{
      const a=it.assets[key], meta=a?.['raster:bands']?.[0];
      if (!a || (key!=='scl' && !(meta?.scale>0 && Number.isFinite(meta.offset??0))))
        throw Error('波段或反射率定标信息缺失 '+key);
      const sample=await windowData(a,bounds,spacing,signal,key==='scl'?sclAsset(it):null,readRange);
      return (x,y)=>{
        const dn=sample?.(x,y)?.[0];
        if (!Number.isFinite(dn) || dn===Number(meta?.nodata??0)) return NaN;
        return key==='scl'?(it.land?landClass(dn):dn):dn*meta.scale+(meta.offset??0);
      };
    }));
    for(let y=0;y<h;y++){
      if(y%96===0){ await new Promise(r=>setTimeout(r,0)); signal.throwIfAborted(); }
      for(let x=0;x<w;x++){
        const i=y*w+x;
        if(Number.isFinite(planes[0][i])) continue;
        if(readRange && readers.length===4 && epsg===grid.epsg){
          const px=grid.l+(x+.5)*grid.w/w,py=grid.t-(y+.5)*grid.h/h;
          const a=readers[0](px,py),b=readers[1](px,py),c=readers[2](px,py),d=readers[3](px,py);
          if(Number.isFinite(a)&&Number.isFinite(b)&&Number.isFinite(c)&&Number.isFinite(d)){
            planes[0][i]=a;planes[1][i]=b;planes[2][i]=c;planes[3][i]=d;
            remaining--;
          }
          continue;
        }
        const p=project([grid.l+(x+.5)*grid.w/w,grid.t-(y+.5)*grid.h/h]);
        const values=readers.map(read=>read(...p));
        if(values.every(Number.isFinite)){
          values.forEach((v,j)=>planes[j][i]=v);
          remaining--;
        }
      }
    }
  }
  return planes;
}

function processingDialog(title, form, action, label='开始处理') {
  const ctrl=new AbortController();
  modal(title,form+'<p role="status" id="processingStatus"></p><div id="derived"></div>',label,async()=>{
    const status=$('processingStatus'), out=$('derived');
    const task=dialogTask({freeze:true});
    status.classList.remove("attention");
    out.replaceChildren();
    status.textContent='处理中，关闭可取消';
    try {
      const report=await action(ctrl.signal,status,out);
      if(!task.active()) return;
      const hd=!!$('hdOptions');
      const warning=!!report?.warning;
      status.classList.toggle("attention",warning);
      if(hd) $('done').textContent="完成并返回";
      task.finish(report?.summary || status.textContent,report?.repeat || (hd?"继续超清":"重新计算"),warning);
    } catch(e) {
      status.textContent=e.message;
      task.fail(e);
    }
  });
  $('dlg').addEventListener('close',()=>ctrl.abort(),{once:true});
}
function presentRaster(canvas,out,name) {
  canvas.style.width='100%';
  const save=document.createElement('button');
  save.textContent='保存 PNG';
  save.onclick=async()=>{
    if(save.disabled) return;
    save.disabled=true;
    const note=$('taskNote');
    try {
      const blob=await canvasBlob(canvas);
      if(save.isConnected && $('dlg').open) note.textContent=download(blob,name+'.png');
    } catch(error) { note.textContent=error.message; }
    finally { save.disabled=false; }
  };
  out.append(canvas,save);
}
function openNDVI(){
  const f=frames[now], g=current?.grid;
  if(!hasSource(f)) return say('需要带原始波段的取图帧，无法从 RGB 反推 NDVI');
  const {w,h}=f;
  processingDialog('植被指数 · '+f.date,
    '<p>补取原始近红外、红光和质量掩膜，按展示网格采样。原始窗口约 '+Math.ceil(g.w*g.h*(isLand(f)?6/900:.0425)/1048576)+' MiB（未压缩，实际传输随分块变化）。透明区域为云、云影或无效值。季节变化也会影响指数。</p>',
    async(signal,status,out)=>{
      const [nir,red,scl]=await readBands(f,g,w,h,['nir','red','scl'],signal);
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(w,320); canvas.height=h+44;
      const ctx=canvas.getContext('2d'), image=ctx.createImageData(w,h);
      const palette=[[42,79,151],[186,201,218],[242,222,170],[130,186,84],[0,78,44]];
      const color=v=>{
        const t=Math.min(4,Math.max(0,(v+1)*2)), k=Math.min(3,Math.floor(t));
        return palette[k].map((a,j)=>a+(palette[k+1][j]-a)*(t-k));
      };
      let count=0;
      for(let i=0;i<w*h;i++){
        const d=nir[i]+red[i];
        if(![2,4,5,6].includes(scl[i]) || !(d>1e-5)) continue;
        image.data.set([...color((nir[i]-red[i])/d),255],4*i); count++;
      }
      if(!count) throw Error('没有可用的晴空像元');
      ctx.putImageData(image,Math.floor((canvas.width-w)/2),0);
      ctx.fillStyle='white'; ctx.fillRect(0,h,canvas.width,44);
      for(let i=0;i<canvas.width;i++){
        ctx.fillStyle='rgb('+color(i*2/(canvas.width-1)-1).map(Math.round)+')';
        ctx.fillRect(i,h,1,12);
      }
      ctx.fillStyle='#163329'; ctx.font='14px sans-serif';
      ctx.fillText('−1',3,h+33); ctx.fillText('0',canvas.width/2-4,h+33);
      ctx.fillText('+1',canvas.width-23,h+33); ctx.fillText('NDVI '+f.date,30,h+33,canvas.width/2-40);
      status.textContent='NDVI 生成完成 · 有效像元 '+(count*100/(w*h)).toFixed(1)+'%';
      presentRaster(canvas,out,f.id+'-NDVI');
    },'补取并计算');
}
