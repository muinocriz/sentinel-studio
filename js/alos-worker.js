// AVNIR-2 ORI, JAXA format fields 90–93. The HDR transform includes scene rotation.
importScripts('../vendor/geotiff.js','../vendor/proj4.js','../vendor/fflate.js');
const crs=n=>'+proj=utm +zone='+n%100+(n>=32700?' +south':'')+' +datum=WGS84 +units=m';
function header(bytes,id){
  const s=new TextDecoder().decode(bytes);
  const stamp=s.slice(192,200);
  const date=stamp.slice(0,4)+'-'+stamp.slice(4,6)+'-'+stamp.slice(6);
  const zone=Number(s.slice(884,888)),south=s[883]==='S';
  const [a,b,c,d]=[0,1,2,3].map(i=>parseFloat(s.slice(1224+i*16,1240+i*16)));
  if(s.slice(0,id.length)!==id||!s.slice(128,144).includes('OORIRFU')||
     !/^[NS]$/.test(s[883])||!Number.isInteger(zone)||zone<1||zone>60||
     !/^\d{8}$/.test(stamp)||new Date(date).toISOString().slice(0,10)!==date||
     ![a,b,c,d].every(Number.isFinite)||Math.hypot(a,b)<30||Math.hypot(a,b)>101)
    throw Error('HDR 日期、投影或定位参数无效');
  return {date,a,b,c,d,south,epsg:(south?32700:32600)+zone};
}
function locate(g,w,h,m,W,H){
  const {a,b,c,d,south}=m;
  const tr=g.epsg===m.epsg?null:proj4(crs(g.epsg),crs(m.epsg));
  const index=new Int32Array(w*h).fill(-1);
  let l=W,t=H,r=0,bottom=0;
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    let x=g.l+(i+.5)*g.w/w,y=g.t-(j+.5)*g.h/h;
    if(tr)[x,y]=tr.forward([x,y]);
    const N=(y-(south?1e7:0))/1000,E=x/1000;
    const col=Math.round(a*N+b*E+c)-1,row=Math.round(-b*N+a*E+d)-1;
    if(!(col>=0&&row>=0&&col<W&&row<H))continue;
    index[j*w+i]=row*W+col;
    l=Math.min(l,col);t=Math.min(t,row);r=Math.max(r,col+1);bottom=Math.max(bottom,row+1);
  }
  if(!r)return null;
  for(let i=0;i<index.length;i++)if(index[i]>=0){
    const k=index[i];
    index[i]=(Math.floor(k/W)-t)*(r-l)+k%W-l;
  }
  return {index,window:[l,t,r,bottom]};
}
async function readScene(files,id,g,w,h){
  const meta=header(files[0],id),pixels=new Uint8ClampedArray(w*h*4);
  let map,W,H;
  for(const band of [3,2,1,4]){
    const bytes=files[band];
    if(!bytes)throw Error('缺少波段 '+band);
    const image=await (await GeoTIFF.fromArrayBuffer(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length))).getImage();
    if(!map){
      W=image.getWidth();H=image.getHeight();
      if(W*H>100e6)throw Error('图幅过大');
      map=locate(g,w,h,meta,W,H);
      if(!map)return null;
    }
    if(image.getWidth()!==W||image.getHeight()!==H||image.getSamplesPerPixel()!==1||
       image.fileDirectory.BitsPerSample[0]!==8)throw Error('需相同尺寸的单波段 8 位 TIFF');
    const values=await image.readRasters({window:map.window,interleave:true});
    const channel=band===4?3:3-band;
    for(let i=0;i<map.index.length;i++)if(map.index[i]>=0)pixels[4*i+channel]=values[map.index[i]];
  }
  return {pixels,date:meta.date};
}
function stretch(pixels,count){
  for(let k=0;k<3;k++){
    const hist=new Uint32Array(256);
    for(let i=0;i<pixels.length;i+=4)if(pixels[i+3])hist[pixels[i+k]]++;
    let lo=0,hi=255,n=0;
    while(lo<255&&(n+=hist[lo])<=count*.01)lo++;
    n=0;
    while(hi>0&&(n+=hist[hi])<=count*.01)hi--;
    if(hi-lo<8)continue;
    for(let i=0;i<pixels.length;i+=4)if(pixels[i+3])pixels[i+k]=(pixels[i+k]-lo)*255/(hi-lo);
  }
}
async function run({files,grid:g,width,minimum}){
  const step=Math.max(10,g.w/width,g.h/2160);
  const w=Math.round(g.w/step),h=Math.round(g.h/step);
  const groups=new Map(),errors=[];
  for(const [i,file] of files.entries()){
    postMessage({progress:'读取 ALOS '+(i+1)+' / '+files.length});
    try{
      const parts=[];
      let id=file.id;
      if(file.parts){
        if(file.parts.reduce((sum,f)=>sum+f.size,0)>480*1024**2)throw Error('单景数据过大');
        for(const f of file.parts)parts.push(new Uint8Array(await f.arrayBuffer()));
      }else{
        if(file.size>512*1024**2)throw Error('单景 ZIP 超过 512 MiB');
        const pattern=/^(HDR|IMG-0[1-4])-(ALAV2A\d{9})-OORIRFU_\d{3}(?:\.tiff?)?$/i;
        let total=0;
        const entries=fflate.unzipSync(new Uint8Array(await file.arrayBuffer()),{filter:e=>{
          if(!pattern.test(e.name.split('/').pop()))return false;
          if((total+=e.originalSize)>480*1024**2)throw Error('解压数据过大');
          return true;
        }});
        for(const [name,data] of Object.entries(entries)){
          const [,type,scene]=pattern.exec(name.split('/').pop());
          const k=type.toUpperCase()==='HDR'?0:Number(type.at(-1));
          if((id&&id!==scene.toUpperCase())||parts[k])throw Error('每个 ZIP 限一景');
          id=scene.toUpperCase();parts[k]=data;
        }
        if(!parts[0]||![1,2,3,4].every(k=>parts[k]))throw Error('请选择含 HDR 和四波段的 AVNIR-2 ORI ZIP');
      }
      const scene=await readScene(parts,id,g,w,h);
      if(!scene)throw Error('与项目无交集');
      const key=scene.date+'_'+id.slice(0,-4);
      if(!groups.has(key)){
        if((groups.size+1)*w*h*4>320*1024**2)throw Error('批量过大，请分批导入');
        groups.set(key,{date:scene.date,ids:[],sources:[],pixels:new Uint8ClampedArray(w*h*4)});
      }
      const group=groups.get(key),p=scene.pixels,q=group.pixels;
      if(group.ids.includes(id)){errors.push(file.name+' · 重复景');continue;}
      group.ids.push(id);
      group.sources.push(i);
      for(let j=0;j<p.length;j+=4)if(!q[j+3]&&p[j+3]&&(p[j]||p[j+1]||p[j+2]))q.set(p.subarray(j,j+4),j);
    }catch(e){errors.push(file.name+' · '+e.message);}
  }
  const list=[];
  for(const group of groups.values()){
    const {date,ids,pixels,sources}=group;
    try{
      let count=0;
      const nir=new Uint8Array(w*h);
      for(let i=0;i<w*h;i++)if(pixels[i*4+3]){
        nir[i]=pixels[i*4+3];pixels[i*4+3]=255;count++;
      }
      const coverage=count*100/(w*h);
      if(!count||coverage<minimum){errors.push(date+' · '+ids.join(' + ')+' 有效覆盖 '+coverage.toFixed(2)+'% 低于 '+minimum+'%');continue;}
      stretch(pixels,count);
      const canvas=new OffscreenCanvas(w,h);
      canvas.getContext('2d').putImageData(new ImageData(pixels,w,h),0,0);
      const blob=await canvas.convertToBlob({type:'image/png'});
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ids.join('+')));
      const key=Array.from(new Uint8Array(digest).slice(0,10),x=>x.toString(16).padStart(2,'0')).join('');
      list.push({sources,id:'ALOS_'+key,tiles:ids.join(' + '),itemIds:ids,date,coverage,blob,nir:new Blob([nir]),w,h});
    }catch(error){
      errors.push(date+' · '+ids.join(' + ')+' · '+error.message);
    }finally{
      group.pixels=null;
    }
  }
  postMessage({list,errors});
}
onmessage=e=>run(e.data).catch(error=>postMessage({error:error.message}));
