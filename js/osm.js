// Current OpenStreetMap features. Coordinates stay in the project's UTM grid.
const studioOSM = (() => {
  const cache=new Map();
  let session, roads=false, places=false;
  function grid(){
    if(current?.grid)return current.grid;
    if(frames.length && frames.every(f=>/^S2[BC]_sample_(14|19|29)$/.test(f.id)))
      return {l:620000,t:4208500,w:30000,h:40000,epsg:32649};
    return null;
  }
  function query(g){
    const proj=proj4("EPSG:4326",zoneCRS(g.epsg));
    const corners=[[0,0],[1,0],[1,1],[0,1],[.5,0],[.5,1]].map(([x,y])=>proj.inverse([g.l+x*g.w,g.t-y*g.h]));
    const xs=corners.map(p=>p[0]),ys=corners.map(p=>p[1]);
    const bbox=[Math.min(...ys),Math.min(...xs),Math.max(...ys),Math.max(...xs)].map(v=>v.toFixed(6)).join(",");
    const span=Math.max(g.w,g.h);
    const types="motorway|trunk|primary"+(span<=60000?"|secondary":"")+(span<=20000?"|tertiary|residential|unclassified|living_street":"");
    const landmarks=span>60000?"city|town":"city|town|suburb|village";
    const extra=span>60000?"":'nwr["tourism"~"^(attraction|museum|viewpoint)$"]["name"];nwr["railway"="station"]["name"];nwr["historic"="monument"]["name"];';
    const q='[out:json][timeout:25][bbox:'+bbox+'];way["highway"~"^('+types+')(_link)?$"];out geom('+bbox+');(node["place"~"^('+landmarks+')$"]["name"];'+extra+');out center;';
    function point(p){
      const [x,y]=proj.forward([p.lon,p.lat]);
      return [(x-g.l)/g.w,(g.t-y)/g.h];
    }
    return fetch("https://overpass-api.de/api/interpreter",{
      method:"POST",body:new URLSearchParams({data:q}),signal:AbortSignal.timeout(35000)
    }).then(async res=>{
      if(!res.ok)throw Error("HTTP "+res.status);
      const data=await res.json();
      if(data.remark||!Array.isArray(data.elements))throw Error("返回不完整");
      const lines=[],labels=[];
      for(const e of data.elements){
        if(e.geometry){
          let path=[];
          for(const p of e.geometry){
            if(!p){path=[];continue}
            if(!path.length)lines.push(path);
            path.push(point(p));
          }
        }else if(e.tags?.name && (e.center||e.lat!=null)){
          labels.push([...point(e.center||e),String(e.tags["name:zh"]||e.tags.name).slice(0,32),e.tags.place?0:1]);
        }
      }
      return {lines,labels:labels.sort((a,b)=>a[3]-b[3])};
    }).catch(()=>{throw Error("OSM 获取失败，请检查网络或稍后重试，亦可关闭叠加")});
  }
  function load(g){
    const key=JSON.stringify(g);
    if(!cache.has(key)){
      if(cache.size>=3)cache.delete(cache.keys().next().value);
      const task=query(g).catch(e=>{if(cache.get(key)===task)cache.delete(key);throw e});
      cache.set(key,task);
    }
    return cache.get(key);
  }
  function raster(data,w,h,crop,road,poi,font){
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(w));canvas.height=Math.max(1,Math.round(h));
    const ctx=canvas.getContext("2d"),[l,t,r,b]=crop;
    const X=x=>(x-l)*w/r,Y=y=>(y-t)*h/b;
    const size=Math.max(10,Math.min(30,Math.min(w,h)/36));
    if(road){
      ctx.beginPath();
      for(const line of data.lines)line.forEach(([x,y],i)=>i?ctx.lineTo(X(x),Y(y)):ctx.moveTo(X(x),Y(y)));
      ctx.lineJoin="round";ctx.strokeStyle="#161616bb";ctx.lineWidth=size*.22;ctx.stroke();
      ctx.strokeStyle="#ffdf8a";ctx.lineWidth=size*.11;ctx.stroke();
    }
    if(poi){
      ctx.font="600 "+size+"px "+font;
      ctx.lineWidth=size*.23;ctx.strokeStyle="#121212";ctx.fillStyle="#fff";
      const used=[];
      for(const [u,v,name] of data.labels){
        const x=X(u),y=Y(v),txt="● "+name;
        if(x<2||y<size||x>=w||y>h-size*.3)continue;
        const end=x+ctx.measureText(txt).width;
        if(end>w-2||used.some(([a,b,c])=>Math.abs(y-b)<size*1.5&&x<c+size&&end>a-size))continue;
        used.push([x,y,end]);ctx.strokeText(txt,x,y);ctx.fillText(txt,x,y);
      }
    }
    return canvas;
  }
  function controls(prefix){
    const disabled=grid()?"":" disabled";
    return '<label><input type="checkbox" id="'+prefix+'Road"'+disabled+(roads?' checked':'')+'> 路网</label> <label><input type="checkbox" id="'+prefix+'Poi"'+disabled+(places?' checked':'')+'> 地标</label>';
  }
  function mount(){
    const g=grid(),map=$("map"),tools=$("osmTools");
    if(session!==design||!g){session=design;roads=places=false}
    tools.innerHTML='<b>OpenStreetMap</b> '+controls("view")+'<br><small role="status" id="osmStatus"></small>';
    const status=$("osmStatus");
    $("viewRoad").onchange=$("viewPoi").onchange=()=>{
      roads=$("viewRoad").checked;places=$("viewPoi").checked;
      paint();
    };
    status.textContent=g?"开启将向 Overpass 发送区域范围":"无地理坐标，无法叠加";
    if(!g||!(roads||places))return;
    status.textContent="加载当前地图数据…";
    load(g).then(data=>{
      if(!map.isConnected)return;
      const k=1200/Math.max(g.w,g.h);
      const layer=raster(data,g.w*k,g.h*k,[0,0,1,1],roads,places,"sans-serif");
      const parents=mode===2?map.querySelectorAll(".season .aiLayer"):[map];
      for(const parent of parents){
        const c=document.createElement("canvas");
        c.width=layer.width;c.height=layer.height;
        c.getContext("2d").drawImage(layer,0,0);
        c.style.cssText="position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
        parent.insertBefore(c,parent.querySelector(".roiFrame")?.parentElement||null);
      }
      status.innerHTML='<a target="_blank" rel="noopener" href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> · 现况';
      if((roads&&!data.lines.length)||(places&&!data.labels.length))status.append(" · 部分图层无数据");
    }).catch(e=>status.textContent=e.message);
  }
  function snapshot(){
    const road=$("outRoad").checked,poi=$("outPoi").checked,g=grid();
    let layer;
    return {
      enabled:road||poi,
      async draw(ctx,x,y,w,h,crop){
        if(!road&&!poi)return;
        if(!g)throw Error("无地理坐标");
        if(!layer){
          const data=await load(g);
          layer=raster(data,w,h,crop,road,poi,"StudioHan");
        }
        ctx.drawImage(layer,x,y,w,h);
      }
    };
  }
  return {mount,snapshot,options:()=>'<div>OpenStreetMap · 现况 '+controls("out")+'<small> 开启会向 Overpass 发送区域范围</small></div>'};
})();
