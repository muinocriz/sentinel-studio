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
  const endpoints=[
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.vk.com/osm/tools/overpass/api/interpreter"
  ];
  const lifetime=7*86400000;
  const pending=new Map();

  // Persistent storage is optional. Never delay a query indefinitely on a blocked DB.
  function storage(key,record){
    return new Promise(resolve=>{
      const timer=setTimeout(resolve,1500);
      const finish=value=>{clearTimeout(timer);resolve(value)};
      const open=indexedDB.open("sentinel-studio-osm-v1",1);
      open.onupgradeneeded=()=>open.result.createObjectStore("layers").createIndex("time","time");
      open.onerror=open.onblocked=()=>finish();
      open.onsuccess=()=>{
        const db=open.result;
        try{
          const tx=db.transaction("layers",record?"readwrite":"readonly");
          const store=tx.objectStore("layers");
          tx.onabort=tx.onerror=()=>finish();
          if(record){
            store.put(record,key);
            const keys=store.index("time").getAllKeys();
            keys.onsuccess=()=>{
              for(const old of keys.result.slice(0,-24))store.delete(old);
            };
            tx.oncomplete=()=>finish(true);
          }else{
            const item=store.get(key);
            item.onsuccess=()=>finish(item.result);
            item.onerror=()=>finish();
          }
        }catch{finish()}finally{db.close()}
      };
    }).catch(()=>undefined);
  }

  // Keep the two layers off the same busy server, even during failover.
  const busy=new Map();
  const retryAfter=new Map();
  async function request(q,kind){
    const order=kind==="labels"?[endpoints[1],endpoints[2],endpoints[0]]:[...endpoints];
    const failures=[];
    while(order.length){
      const now=Date.now();
      const available=order.filter(url=>!busy.has(url)&&(retryAfter.get(url)||0)<=now);
      if(!available.length){
        const active=order.filter(url=>busy.has(url)&&(retryAfter.get(url)||0)<=now);
        if(active.length){
          await Promise.race(active.map(url=>busy.get(url)));
          continue;
        }
        for(const url of order)failures.push(new URL(url).hostname+" 上次请求限流，稍后重试");
        break;
      }
      const url=available[0];
      order.splice(order.indexOf(url),1);
      let release;
      busy.set(url,new Promise(resolve=>{release=resolve}));
      const ctrl=new AbortController();
      const timer=setTimeout(()=>ctrl.abort(),22000);
      try{
        const res=await fetch(url,{
          method:"POST",headers:{Accept:"application/json"},body:new URLSearchParams({data:q}),signal:ctrl.signal,
          credentials:"omit",referrerPolicy:"no-referrer"
        });
        if(!res.ok){
          if(res.status===429)retryAfter.set(url,Date.now()+60000);
          const reason={400:"查询被拒绝",403:"访问受限",429:"限流",502:"网关异常",503:"服务不可用",504:"网关超时"};
          throw Error("HTTP "+res.status+" "+(reason[res.status]||"请求失败"));
        }
        const body=await res.text();
        if(!body.trim())throw Error("HTTP "+res.status+" 空响应");
        if(/^\s*</.test(body)){
          const format=/^\s*(?:<!doctype html|<html|<head|<body)/i.test(body)?"HTML 网页":"XML 或其他标记内容";
          throw Error("HTTP "+res.status+" 返回"+format);
        }
        const data=JSON.parse(body);
        if(data?.remark)throw Error(/timed out|timeout/i.test(data.remark)?"服务端查询超时":"返回不完整 · "+String(data.remark).slice(0,90));
        if(!Array.isArray(data?.elements))throw Error("缺少 elements 数据");
        return data;
      }catch(e){
        const reason=ctrl.signal.aborted?"请求超时（22 秒）":
          e instanceof SyntaxError?"JSON 格式异常或响应不完整":
          e instanceof TypeError?(navigator.onLine===false?"浏览器离线":"网络连接或跨域受限"):e.message;
        failures.push(new URL(url).hostname+" "+reason);
        if(navigator.onLine===false)break;
      }finally{clearTimeout(timer);busy.delete(url);release()}
    }
    throw Error(failures.join("；"));
  }
  async function query(g,kind){
    const proj=proj4("EPSG:4326",zoneCRS(g.epsg));
    const corners=[[0,0],[1,0],[1,1],[0,1],[.5,0],[.5,1]].map(([x,y])=>proj.inverse([g.l+x*g.w,g.t-y*g.h]));
    const xs=corners.map(p=>p[0]),ys=corners.map(p=>p[1]);
    const bbox=[Math.min(...ys),Math.min(...xs),Math.max(...ys),Math.max(...xs)].map(v=>v.toFixed(6)).join(",");
    const span=Math.max(g.w,g.h);
    const types="motorway|trunk|primary"+(span<=60000?"|secondary":"")+(span<=20000?"|tertiary|residential|unclassified|living_street":"");
    const landmarks=span>60000?"city|town":"city|town|suburb|village";
    const extra=span>60000?"":'nwr["tourism"~"^(attraction|museum|viewpoint)$"]["name"];nwr["railway"="station"]["name"];nwr["historic"="monument"]["name"];';
    const q='[out:json][timeout:16][bbox:'+bbox+'];'+(kind==="lines"?'way["highway"~"^('+types+')(_link)?$"];out skel geom('+bbox+') qt;':'(node["place"~"^('+landmarks+')$"]["name"];'+extra+');out center;');
    function point(p){
      const [x,y]=proj.forward([p.lon,p.lat]);
      return [(x-g.l)/g.w,(g.t-y)/g.h];
    }
    const data=await request(q,kind);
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
    return kind==="lines"?lines:labels.sort((a,b)=>a[3]-b[3]);
  }
  function loadLayer(g,kind){
    const key=JSON.stringify([g.epsg,g.l,g.t,g.w,g.h,kind]);
    if(pending.has(key))return pending.get(key);
    const task=(async()=>{
      let record=cache.get(key) || await storage(key);
      if(!Array.isArray(record?.items)||!(Date.now()-record.time<lifetime)){
        const items=await query(g,kind);
        record={items,time:Date.now()};
        void storage(key,record);
      }
      cache.delete(key);
      if(cache.size>=6)cache.delete(cache.keys().next().value);
      cache.set(key,record);
      return record.items;
    })().finally(()=>pending.delete(key));
    pending.set(key,task);
    return task;
  }
  async function load(g,road,poi,preview=false){
    const data={lines:[],labels:[],errors:[]};
    const layers=[["lines","路网",road],["labels","地标",poi]].filter(row=>row[2]);
    await Promise.all(layers.map(async ([kind,name])=>{
      try{data[kind]=await loadLayer(g,kind)}
      catch(e){data.errors.push(name+"获取失败 · "+e.message)}
    }));
    if(data.errors.length && (!preview||data.errors.length===layers.length))
      throw Error(data.errors.join(" / "));
    return data;
  }
  const fields=[
    ["字号",35,140,65],["地标密度",0,100,45],["文字不透明度",0,100,90],
    ["路网线宽",20,180,70],["路网不透明度",0,100,55]
  ];
  const presets=[fields.map(f=>f[3]),[55,25,80,50,35],[100,100,100,100,100]];
  let style=presets[0], expanded=false;
  try {
    const saved=JSON.parse(localStorage.getItem("studio.osm.v1"));
    if(Array.isArray(saved)&&fields.every(([,min,max],i)=>Number.isInteger(saved[i])&&saved[i]>=min&&saved[i]<=max))style=saved;
  } catch {}
  function raster(data,w,h,crop,road,poi,values){
    const [scale,density,alpha,width,opacity]=values;
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(w));canvas.height=Math.max(1,Math.round(h));
    const ctx=canvas.getContext("2d"),[l,t,r,b]=crop;
    const X=x=>(x-l)*w/r,Y=y=>(y-t)*h/b;
    const base=Math.max(10,Math.min(30,Math.min(w,h)/36)),size=base*scale/100;
    if(road&&opacity){
      const padX=r*0.05,padY=b*0.05,minX=l-padX,maxX=l+r+padX,minY=t-padY,maxY=t+b+padY;
      ctx.beginPath();
      for(const line of data.lines){
        let lx=Infinity,rx=-Infinity,ty=Infinity,by=-Infinity;
        for(let i=0;i<line.length;i++){
          const px=line[i][0],py=line[i][1];
          if(px<lx)lx=px;if(px>rx)rx=px;if(py<ty)ty=py;if(py>by)by=py;
        }
        if(rx<minX||lx>maxX||by<minY||ty>maxY)continue;
        for(let i=0;i<line.length;i++){
          const px=X(line[i][0]),py=Y(line[i][1]);
          if(i)ctx.lineTo(px,py);else ctx.moveTo(px,py);
        }
      }
      ctx.lineJoin="round";ctx.strokeStyle="#161616bb";ctx.lineWidth=base*.22*width/100;ctx.stroke();
      ctx.strokeStyle="#ffdf8a";ctx.lineWidth=base*.11*width/100;ctx.stroke();
      ctx.globalCompositeOperation="destination-in";
      ctx.globalAlpha=opacity/100;ctx.fillRect(0,0,w,h);
      ctx.globalCompositeOperation="source-over";
    }
    if(poi&&density&&alpha){
      ctx.globalAlpha=alpha/100;
      ctx.font="600 "+size+"px StudioHan, sans-serif";
      ctx.lineWidth=size*.23;ctx.strokeStyle="#121212";ctx.fillStyle="#fff";
      const used=[],cellH=Math.max(1,size*1.5),buckets=new Map();
      const maxU=l+r,maxV=t+b;
      for(const [u,v,name] of data.labels){
        if(u<l||u>maxU||v<t||v>maxV)continue;
        const x=X(u),y=Y(v);
        if(x<2||y<size||x>=w||y>h-size*.3)continue;
        const txt="● "+name;
        const end=x+ctx.measureText(txt).width;
        if(end>w-2)continue;
        const row=Math.floor(y/cellH);
        let hit=false;
        for(let dr=-1;dr<=1&&!hit;dr++){
          const list=buckets.get(row+dr);
          if(!list)continue;
          for(let j=0;j<list.length;j++){
            const [a,by,c]=list[j];
            if(Math.abs(y-by)<cellH&&x<c+size&&end>a-size){hit=true;break;}
          }
        }
        if(hit)continue;
        const item=[x,y,end,txt];
        used.push(item);
        let list=buckets.get(row);
        if(!list){list=[];buckets.set(row,list);}
        list.push(item);
      }
      for(const [x,y,,txt] of used.slice(0,Math.ceil(used.length*density/100))){
        ctx.strokeText(txt,x,y);ctx.fillText(txt,x,y);
      }
    }
    return canvas;
  }
  function controls(prefix){
    const disabled=grid()?"":" disabled";
    const inputs=fields.map(([name,min,max],i)=>
      `<label>${name}<input type="range" min="${min}" max="${max}" value="${style[i]}"${disabled}><output>${style[i]}%</output></label>`).join("");
    return `<div id="${prefix}Styles" class="osmStyles" oninput="studioOSM.change(this)">
      <label><input type="checkbox" id="${prefix}Road"${disabled}${roads?' checked':''}> 路网</label>
      <label><input type="checkbox" id="${prefix}Poi"${disabled}${places?' checked':''}> 地标</label>
      <details ${prefix==="view"&&expanded?"open":""}><summary>叠加样式</summary>${inputs}
      ${["恢复推荐","影像优先","接近原样"].map((name,i)=>`<button type="button"${disabled} onclick="studioOSM.applyPreset(this,${i})">${name}</button>`).join("")}
      <br><small>开启对应图层后可见 · 密度按避让后的地标数计算</small></details></div>`;
  }
  const sliders=root=>[...root.querySelectorAll('input[type=range]')];
  function applyPreset(button,i){
    const root=button.closest(".osmStyles");
    sliders(root).forEach((input,j)=>input.value=presets[i][j]);
    root.dispatchEvent(new Event("input",{bubbles:true}));
  }
  let redraw;
  function change(root){
    const values=sliders(root).map(input=>{
      input.nextElementSibling.value=input.value+"%";
      return Number(input.value);
    });
    if(root.id!=="viewStyles")return;
    roads=$("viewRoad").checked;places=$("viewPoi").checked;
    style=values;
    try{localStorage.setItem("studio.osm.v1",JSON.stringify(style))}catch{}
    redraw();
  }
  function mount(){
    const g=grid(),map=$("map"),tools=$("osmTools");
    if(session!==design||!g){session=design;roads=places=false}
    expanded=tools.querySelector("details")?.open??false;
    tools.innerHTML='<b>OpenStreetMap · 现况</b>'+controls("view")+'<small role="status" id="osmStatus"></small>';
    const status=$("osmStatus");
    let revision=0,frame;
    redraw=()=>{
      const token=++revision;
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(async()=>{
        const stale=()=>!status.isConnected||token!==revision;
        if(stale())return;
        map.querySelectorAll(".osmCanvas").forEach(c=>{c.width=0;c.remove();});
        status.textContent=g?"开启将向 Overpass 节点发送区域范围，失败自动换源":"无地理坐标，无法叠加";
        if(!g||!(roads||places))return;
        status.textContent=places?"加载地图与思源黑体…":"加载当前地图数据…";
        try{
          const [data,fontOK]=await Promise.all([load(g,roads,places,true),places?prepareExportFont().then(ok=>!!ok,()=>false):false]);
          if(stale())return;
          const parents=mode===2?map.querySelectorAll(".season .aiLayer"):[map];
          const maxSide=mode===2&&parents.length>4?600:1200;
          const k=maxSide/Math.max(g.w,g.h);
          const layer=raster(data,g.w*k,g.h*k,[0,0,1,1],roads,places&&fontOK,style);
          try{
            for(const parent of parents){
              const c=document.createElement("canvas");
              c.className="osmCanvas";c.width=layer.width;c.height=layer.height;
              c.getContext("2d").drawImage(layer,0,0);
              c.style.cssText="position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
              parent.insertBefore(c,parent.querySelector(".roiFrame")?.parentElement||null);
            }
          }finally{layer.width=0;}
          status.innerHTML='<a target="_blank" rel="noopener" href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> · 现况';
          if(places&&fontOK)status.append(" · 思源黑体已加载");
          if(places&&!fontOK){
            status.append(" · 思源黑体加载失败，地标已隐藏 ");
            const retry=document.createElement("button");
            retry.type="button";retry.textContent="重试";retry.onclick=()=>{prepareExportFont(true);redraw();};status.append(retry);
          }
          if(data.errors.length)status.append(" · "+data.errors.join(" / "));
          else if((roads&&!data.lines.length)||(places&&!data.labels.length))status.append(" · 部分图层无数据");
        }catch(e){if(!stale())status.textContent=e.message}
      });
    };
    redraw();
  }
  function snapshot(){
    const road=$("outRoad").checked,poi=$("outPoi").checked,g=grid();
    const values=sliders($("outStyles")).map(input=>Number(input.value));
    let data,layer,layerKey="";
    return {
      enabled:road||poi,
      async draw(ctx,x,y,w,h,crop){
        if(!road&&!poi)return;
        if(!g)throw Error("无地理坐标");
        const key=Math.round(w)+"x"+Math.round(h)+"|"+crop.join(",");
        if(!data)data=await load(g,road,poi);
        if(!layer||layerKey!==key){
          if(layer)layer.width=0;
          layer=raster(data,w,h,crop,road,poi,values);
          layerKey=key;
        }
        ctx.drawImage(layer,x,y,w,h);
      },
      dispose(){
        if(layer){layer.width=0;layer=null;layerKey="";}
      }
    };
  }
  return {grid,mount,change,applyPreset,snapshot,options:()=>'<div>OpenStreetMap · 现况 '+controls("out")+'<small> 开启会向 Overpass 节点发送区域范围，失败自动换源</small></div>'};
})();
