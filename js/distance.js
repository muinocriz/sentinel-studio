// Projected coordinates in metres, local to the current image grid.
const distanceTool=(()=>{
  const button=$("distanceButton"), view=$("view");
  let svg,layer,grid,owner,key,enabled=false,lines=[],draft=[],hover=null;
  const labels=new Map();
  const length=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const fmt=n=>n>=1000?+(n/1000).toFixed(3)+" km":n<1?n.toFixed(2)+" m":Math.round(n)+" m";
  const valid=p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.y>=0&&p.x<=grid.w&&p.y<=grid.h;
  function save(){
    design.distances={key,lines};
    scheduleSave();
  }
  function finish(){
    if(draft.length>=2){
      lines=[...lines,draft];save();
    }
    draft=[];hover=null;draw();
  }
  function toggle(on){
    if(!svg)return;
    if(on)rangeTools.closeEditor();
    else finish();
    enabled=on;
    button.setAttribute("aria-pressed",String(on));
    svg.style.pointerEvents=on?"auto":"none";
    button.title=on?"结束并退出测距":"测距";
  }
  button.onclick=()=>toggle(!enabled);
  function endpoint(line){
    const el=document.createElement("div");
    el.className="measureEnd";
    el.innerHTML='<span></span><button type="button">×</button>';
    const del=el.lastChild;
    if(mode===1){
      del.hidden=true;
      el.style.pointerEvents=el.firstChild.style.pointerEvents="none";
      el.inert=true;
      layer.append(el);labels.set(line,el);
      return el;
    }
    let timer;
    const show=()=>{clearTimeout(timer);el.classList.add("shown")};
    const hide=()=>{clearTimeout(timer);el.classList.remove("shown")};
    el.firstChild.onpointerenter=e=>{if(e.pointerType==="mouse")show()};
    el.firstChild.onclick=show;
    el.onpointerenter=()=>{if(el.classList.contains("shown"))show()};
    el.onpointerleave=e=>{clearTimeout(timer);timer=setTimeout(hide,e.pointerType==="touch"?3000:400)};
    el.onpointerdown=e=>e.stopPropagation();
    el.oncontextmenu=e=>{if(enabled){e.preventDefault();finish()}};
    del.onclick=()=>{
      hide();del.blur();hover=null;
      const shorter=line.length>2?line.slice(0,-1):[];
      if(line===draft)draft=shorter;
      else{
        lines=lines.map(l=>l===line?shorter:l).filter(l=>l.length);
        save();
      }
      draw();
    };
    layer.append(el);labels.set(line,el);
    return el;
  }
  function draw(){
    if(!svg)return;
    const matrix=svg.getScreenCTM();
    if(!matrix)return;
    const rect=view.getBoundingClientRect(),unit=1/Math.hypot(matrix.a,matrix.b);
    if(!Number.isFinite(unit))return;
    const angle=-Math.atan2(matrix.b,matrix.a)*180/Math.PI;
    const all=new Set(lines);
    if(draft.length)all.add(draft);
    for(const [l,el] of labels)if(!all.has(l)){el.remove();labels.delete(l)}
    const used=[];
    let art="";
    for(const l of all){
      const color=l===draft?"#79ffda":"#ffbf69";
      let sum=0;
      const preview=l===draft&&hover;
      const points=preview?[...l,hover]:l;
      points.forEach((p,i)=>{
        const ghost=i===l.length;
        if(i){
          const q=points[i-1],d=length(p,q);
          if(!ghost)sum+=d;
          art+='<line x1="'+q.x+'" y1="'+q.y+'" x2="'+p.x+'" y2="'+p.y+'" stroke="'+(ghost?"white":color)+'" stroke-width="'+3*unit+'" '+(ghost?'stroke-dasharray="'+5*unit+'"':'')+'/>';
          if(l.length>2||ghost){
            const s=ghost?"累计 "+fmt(sum+d):fmt(d);
            art+='<g transform="translate('+((p.x+q.x)/2)+' '+((p.y+q.y)/2)+') rotate('+angle+') scale('+unit+')"><rect x="-51" y="-29" width="102" height="22" rx="6" fill="#101720e8"/><text x="0" y="-14" text-anchor="middle" font-size="12" fill="white">'+s+'</text></g>';
          }
        }
        if(!ghost)art+='<circle cx="'+p.x+'" cy="'+p.y+'" r="'+4*unit+'" fill="'+color+'" stroke="white" stroke-width="'+unit+'"/>';
      });
      const end=l.at(-1),p=new DOMPoint(end.x,end.y).matrixTransform(matrix);
      const el=labels.get(l)||endpoint(l);
      const caption=l.length===1?"起点":(l.length>2?"累计 ":"")+fmt(sum);
      if(el.firstChild.textContent!==caption)el.firstChild.textContent=caption;
      el.lastChild.setAttribute("aria-label",l.length>2?"删除最后一段":l.length===2?"删除测距":"取消起点");
      const x=p.x-rect.left,y=p.y-rect.top;
      el.hidden=x<0||y<0||x>rect.width||y>rect.height;
      if(el.hidden)continue;
      const w=el.offsetWidth,left=Math.max(0,Math.min(rect.width-w,x-22));
      let top=y<45?y+9:y-43;
      for(let i=0;i<used.length&&used.some(b=>Math.abs(b.top-top)<35&&b.left<left+w&&left<b.right);i++)
        top=(top+37)%Math.max(1,rect.height-35);
      used.push({left,right:left+w,top});
      el.style.left=left+"px";el.style.top=top+"px";
    }
    svg.innerHTML=art;
  }
  const observer=new MutationObserver(draw),resize=new ResizeObserver(draw);
  function point(e){
    const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    return {x:p.x,y:p.y};
  }
  function read(g,k){
    const d=design.distances;
    const inside=p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.y>=0&&p.x<=g.w&&p.y<=g.h;
    return d?.key===k&&Array.isArray(d.lines)?d.lines.filter(l=>Array.isArray(l)&&l.length>=2&&l.every(inside)):[];
  }
  function mount(){
    observer.disconnect();resize.disconnect();labels.clear();
    svg=layer=null;hover=null;
    grid=studioOSM.grid();
    button.hidden=mode!==0||!grid||![grid.w,grid.h].every(n=>Number.isFinite(n)&&n>0);
    if(button.hidden){
      enabled=false;draft=[];
      if(mode!==1||!$("edge")||!grid||![grid.w,grid.h].every(n=>Number.isFinite(n)&&n>0))return;
    }
    button.title=enabled?"结束并退出测距":"测距";
    const k=JSON.stringify([grid.epsg,grid.l,grid.t,grid.w,grid.h]);
    if(owner!==design||key!==k){
      key=k;owner=design;draft=[];enabled=false;
      lines=read(grid,k);
    }
    svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 "+grid.w+" "+grid.h);
    svg.setAttribute("preserveAspectRatio","none");
    svg.style.cssText="position:absolute;inset:0;width:100%;height:100%;z-index:16;touch-action:none;cursor:crosshair";
    $("map").append(svg);
    layer=document.createElement("div");layer.className="measureLabels";view.append(layer);
    svg.onpointerdown=e=>{
      if(!enabled)return;
      e.stopPropagation();
      if(e.button!==0||!e.isPrimary)return;
      const p=point(e);
      if(valid(p)&&(!draft.length||length(p,draft.at(-1))>0)){
        draft.push(p);hover=null;draw();
      }
    };
    svg.onpointermove=e=>{
      if(!enabled||!draft.length||e.pointerType!=="mouse")return;
      hover=point(e);draw();
    };
    svg.onpointerleave=()=>{if(hover){hover=null;draw()}};
    svg.oncontextmenu=e=>{e.preventDefault();e.stopPropagation();finish()};
    svg.style.pointerEvents=enabled?"auto":"none";
    button.setAttribute("aria-pressed",String(enabled));
    observer.observe($("map"),{attributes:true,attributeFilter:["style"]});resize.observe(svg);draw();
  }
  document.addEventListener("keydown",e=>{
    if(enabled&&e.key==="Escape"&&!$("dlg").open){
      e.preventDefault();e.stopPropagation();draft=[];hover=null;draw();
    }
  },true);
  return {mount,read,fmt,close:()=>{if(enabled)toggle(false)}};
})();
