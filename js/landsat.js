// Shared by the page and the tile worker. Keep STAC assets unsigned at rest.
const landsatAPI='https://planetarycomputer.microsoft.com/api';
const landsatCatalog=landsatAPI+'/stac/v1/collections/landsat-c2-l2/items';
const isLand=f=>/^L[45789]_C2_/.test(f?.id);
const isAlos=f=>/^ALOS_/.test(f?.id);
const satelliteLabel=f=>isAlos(f)?'ALOS AVNIR-2':isLand(f)?'Landsat '+f.id[1]:f.id.slice(0,3);
const sceneName=t=>t.land?t.id:t.properties['s2:product_uri'].split('_')[5];
function landRows(items){
  const passes=new Map();
  for(const it of items){
    const p=it.properties;
    const match=/^L[CTE]0([45789])_L2(?:SP|SR)_(\d{3})\d{3}_\d{8}(?:_[A-Z0-9]+)*$/.exec(it.id);
    if(!match)continue;
    const sat=match[1];
    const a=it.assets, path=match[2], time=Date.parse(p.datetime);
    if(!a||!Number.isFinite(time))continue;
    const nir=a.nir08||a.nir;
    if(![a.red,a.green,a.blue,nir,a.qa_pixel].every(b=>b?.href)) continue;
    const epsg=Number(p['proj:epsg']||p['proj:code']?.split(':')[1]||
      a.red['proj:epsg']||a.red['proj:code']?.split(':')[1]);
    const date=new Date(time+28800000).toISOString().slice(0,10);
    const id='L'+sat+'_C2_'+date.replaceAll('-','')+'_P'+path;
    const row=passes.get(id)||{id,date,cloud:0,tiles:[]};
    const assets={scl:a.qa_pixel};
    for(const [key,b] of Object.entries({red:a.red,green:a.green,blue:a.blue,nir}))
      assets[key]={...b,'raster:bands':[{scale:0.0000275,offset:-0.2,nodata:0}]};
    if(!row.tiles.some(t=>t.id===it.id)){
      row.tiles.push({...it,land:true,properties:{...p,'proj:epsg':epsg},assets});
      row.cloud=Math.max(row.cloud,p['eo:cloud_cover']??100);
    }
    passes.set(id,row);
  }
  return [...passes.values()].sort((a,b)=>a.date.localeCompare(b.date));
}
// Map QA_PIXEL flags to the subset consumed by cloud review and NDVI.
function landClass(q){
  if(!Number.isFinite(q)||q&1)return 0;
  if(q&14)return 9;
  if(q&16)return 3;
  if(q&32)return 11;
  return q&128?6:5;
}
const landHost='landsateuwest.blob.core.windows.net';
let landToken;
async function signLand(url,signal){
  const container=url.pathname.split('/')[1];
  if(url.origin!=='https://'+landHost||container!=='landsat-c2')
    throw Error('无法识别 Landsat 存储位置');
  let state=landToken;
  if(!state||state.until<Date.now()+120000){
    if(!state?.pending){
      const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),20000);
      const pending=fetch(landsatAPI+'/sas/v1/token/landsateuwest/landsat-c2',{signal:ctrl.signal,cache:'no-store'})
        .then(async r=>{
          if(!r.ok)throw Error('Landsat 临时授权 HTTP '+r.status+'，请稍后重试');
          const {token,msft_expiry}=await r.json();
          const until=Date.parse(msft_expiry||new URLSearchParams(token).get('se'));
          if(!token||!(until>Date.now()))throw Error('Landsat 临时授权无效');
          const fresh={until,token};
          landToken=fresh;
          return fresh;
        }).catch(e=>{if(landToken?.pending===pending)landToken=null;throw e}).finally(()=>clearTimeout(timer));
      state=landToken={pending,until:0};
    }
    const waiter=state.pending;
    state=await new Promise((resolve,reject)=>{
      if(signal?.aborted)return reject(signal.reason);
      const onAbort=()=>reject(signal.reason);
      signal?.addEventListener('abort',onAbort,{once:true});
      waiter.then(
        val=>{signal?.removeEventListener('abort',onAbort);resolve(val);},
        err=>{signal?.removeEventListener('abort',onAbort);reject(err);}
      );
    });
  }
  signal?.throwIfAborted();
  const active=state?.token?state:landToken;
  if(!active?.token)throw Error('Landsat 临时授权已失效，请重试');
  const target=new URL(url);
  target.search=active.token;
  return target;
}
async function landPixels(it,bounds,step,signal,mode){
  const bands=await Promise.all(['red','green','blue','scl'].slice(0,mode==='catalog'?3:4).map(k=>
    windowData(it.assets[k],bounds,k==="scl"&&mode==="fast"?Math.max(100,step):step,signal,k==='scl'?sclAsset(it):null)
      .catch(error=>{
        signal.throwIfAborted();
        const band={red:'红光',green:'绿光',blue:'蓝光',scl:'QA_PIXEL'}[k];
        throw Error('Landsat '+band+' · '+error.message);
      })));
  const rawBands=bands.map(b=>b?.raw||null);
  const rgb=(x,y)=>{
    const out=new Uint8ClampedArray(3);
    for(let i=0;i<3;i++){
      const dn=bands[i]?.(x,y)?.[0];
      if(!dn)return null;
      out[i]=Math.max(1,(dn*0.0000275-0.2)*850);
    }
    return out;
  };
  const scl=(x,y)=>[landClass(bands[3]?.(x,y)?.[0])];
  return {rgb,scl:mode==='catalog'?null:scl,land:true,rawBands};
}
function imageryCredit(list){
  const sources=[];
  if(list.some(f=>f?.id?.startsWith('S2')))sources.push('Contains modified Copernicus Sentinel data');
  if(list.some(isAlos))sources.push('ALOS AVNIR-2 · JAXA');
  if(list.some(isLand))sources.push('Landsat · USGS');
  if(list.some(f=>f?.id?.startsWith('LOC')))sources.push('本地影像');
  return sources.join(' / ')||'影像';
}
