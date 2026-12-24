// Project grid metres. SVG screen transforms include viewport rotation and zoom.
const rangeTools=(()=>{
  const panel=$("rangeTools"), colors=["#67ebcb","#77baff","#ffbe64","#eb93fc","#ff8588"];
  const clamp=(n,max)=>Math.max(0,Math.min(max,n));
  let owner,key,grid,svg,items=[],history=[],selected,editing=false,draft,drag;
  const active=()=>items.find(a=>a.id===selected);
  const fmt=r=>r>=1000?+(r/1000).toFixed(3)+" km":r+" m";
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const copy=()=>items.map(a=>({...a}));
  function commit(next,id=selected,remember=true){
    if(remember){
      history.push([items,selected]);
      if(history.length>60)history.shift();
    }
    items=next; selected=id;
    design.ranges={key,items:copy()};
    scheduleSave();
    cancel();
  }
  function cancel(){
    draft=drag=null;
    render();
  }
  function change(patch){
    commit(items.map(a=>a===active()?{...a,...patch}:a));
  }
  function draw(){
    if(!svg||(!items.length&&!draft&&!svg.firstChild))return;
    const m=svg.getScreenCTM();
    if(!m)return;
    const unit=1/Math.hypot(m.a,m.b);
    if(!Number.isFinite(unit))return;
    const list=items.filter(a=>a!==active());
    if(active())list.push(drag?.work||active());
    if(draft?.r)list.push(draft);
    let shapes="",labels="";
    for(const a of list){
      const {x,y,r,color,opacity,id}=a;
      const focus=editing&&a===(draft||drag?.work||active());
      shapes+='<circle cx="'+x+'" cy="'+y+'" r="'+r+'" stroke="'+color+'" stroke-width="'+unit*(focus?2.5:1.6)+'" fill="'+color+'" fill-opacity="'+opacity+'"/>';
      labels+='<circle cx="'+x+'" cy="'+y+'" r="'+4*unit+'" fill="'+color+'" stroke="white" stroke-width="'+unit+'"/>';
      if(focus)labels+='<path d="M'+x+' '+y+'h'+r+'" stroke="white" stroke-dasharray="'+4*unit+'" stroke-width="'+unit+'"/><circle cx="'+(x+r)+'" cy="'+y+'" r="'+6*unit+'" fill="white"/>';
      const tx=Math.max(53*unit,Math.min(grid.w-53*unit,x)),ty=y-r>14*unit?y-r:Math.min(grid.h-14*unit,y+18*unit);
      labels+='<g transform="translate('+tx+' '+ty+') rotate('+(-Math.atan2(m.b,m.a)*180/Math.PI)+') scale('+unit+')"><rect x="-51" y="-12" width="102" height="24" rx="6" fill="#090c12" opacity=".88"/><text y="4" text-anchor="middle" font-size="12" fill="white">R'+id+' · '+fmt(r)+'</text></g>';
    }
    svg.innerHTML=shapes+labels;
  }
  function render(){
    if(!svg)return;
    svg.style.pointerEvents=editing?"auto":"none";
    const a=active();
    panel.innerHTML='<div class="line"><b>范围工具 · '+items.length+'</b><button id="rgOpen">'+(editing?"完成":"编辑范围")+'</button></div>';
    $("rgOpen").onclick=()=>{distanceTool.close();editing=!editing;cancel()};
    if(editing){
      panel.insertAdjacentHTML("beforeend",`
        <div class="rgButtons"><button id="rgNew">＋ 画圆</button><button id="rgSame" ${a?"":"disabled"}>同心圆</button>
        <button id="rgUndo" ${history.length?"":"disabled"}>撤销</button></div>
        <small role="status">${draft?(draft.x==null?"点选圆心，也可按住拖出范围":"移动预览，再点一下确定半径"):"拖动圆心移动，拖动圆周调整半径"}</small>
        <div id="rgList"></div>
        ${a&&!draft?`<label class="line">半径（米）<input id="rgRadius" type="number" min="1" max="300000" step="1" value="${a.r}"></label>
        <input aria-label="调整半径" type="range" min="1" max="${Math.max(a.r,Math.ceil(Math.min(grid.w,grid.h)/2))}" value="${a.r}" id="rgSlide">
        <div id="rgArea"></div>
        <label class="line">填充颜色<input type="color" id="rgColor" value="${a.color}"></label>
        <label class="line">透明度 <output id="rgPct"></output><input type="range" min="0" max="100" id="rgAlpha" value="${Math.round(100-a.opacity*100)}"></label>
        <button id="rgDelete">删除 R${a.id}</button>`:""}
        ${draft?'<button id="rgCancel">取消绘制</button>':""}
        <p><small>按投影平面估算。范围随项目保存，仅在单图显示，不写入导出图片或视频。</small></p>`);
      for(const q of items){
        const btn=document.createElement("button");
        btn.textContent="R"+q.id+"　"+fmt(q.r);
        btn.style.borderLeft="5px solid "+q.color;
        btn.setAttribute("aria-pressed",String(a===q));
        btn.onclick=()=>{selected=q.id;cancel()};
        $("rgList").append(btn);
      }
      $("rgNew").onclick=()=>start(false);
      $("rgSame").onclick=()=>start(true);
      $("rgUndo").onclick=undoRange;
      if(draft)$("rgCancel").onclick=cancel;
      if(a&&!draft){
        $("rgDelete").onclick=remove;
        const radius=$("rgRadius"),slide=$("rgSlide"),alpha=$("rgAlpha"),color=$("rgColor");
        function area(r){
          $("rgArea").textContent="面积约 "+(r<500?Math.round(Math.PI*r*r)+" m²":(Math.PI*r*r/1e6).toFixed(3)+" km²");
        }
        area(a.r);
        $("rgPct").textContent=alpha.value+"%";
        radius.onchange=()=>{if(radius.value&&radius.checkValidity())change({r:+radius.value});else{radius.reportValidity();radius.value=a.r}};
        for(const el of [slide,alpha,color]){
          const patch=()=>el===slide?{r:+slide.value}:el===alpha?{opacity:1-alpha.value/100}:{color:color.value};
          el.oninput=()=>{
            const orig={...a};Object.assign(a,patch());draw();
            radius.value=a.r;area(a.r);$("rgPct").textContent=alpha.value+"%";Object.assign(a,orig);
          };
          el.onchange=()=>change(patch());
        }
      }
    }
    draw();
  }
  function remove(){
    const next=items.filter(q=>q!==active());
    commit(next,next[0]?.id);
  }
  function undoRange(){
    if(draft||drag)return cancel();
    if(history.length)commit(...history.pop(),false);
  }
  function start(same){
    drag=null;
    const id=items.reduce((n,a)=>Math.max(n,a.id+1),1);
    draft={id,r:0,color:colors[(id-1)%colors.length],opacity:.18};
    if(same)Object.assign(draft,{x:active().x,y:active().y});
    render();
  }
  function point(e){
    return new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse());
  }
  const size=(p,a)=>Math.max(1,clamp(Math.round(distance(p,a)),300000));
  function finish(p){
    draft.r=size(p,draft);
    commit([...items,draft],draft.id);
  }
  function down(e){
    if(!editing||e.button!==0)return;
    if(drag){e.stopPropagation();return}
    e.stopPropagation();e.preventDefault();
    const p=point(e);
    if(draft?.x!=null)return finish(p);
    const tol=12/Math.hypot(svg.getScreenCTM().a,svg.getScreenCTM().b);
    if(draft){
      draft.x=clamp(p.x,grid.w);draft.y=clamp(p.y,grid.h);
      drag={p,id:e.pointerId,tol};
    }else{
      const list=[active(),...items].filter(Boolean);
      let a=list.find(q=>distance(p,q)<Math.min(tol,q.r*.55));
      const move=!!a;
      a ||= list.find(q=>Math.abs(distance(p,q)-q.r)<tol);
      if(!a){
        const hit=items.filter(q=>distance(p,q)<q.r).sort((a,b)=>a.r-b.r)[0];
        if(hit){selected=hit.id;render()}
        return;
      }
      selected=a.id;drag={p,id:e.pointerId,a,work:{...a},move,tol};
    }
    svg.setPointerCapture(e.pointerId);render();
  }
  function motion(e){
    if(drag&&drag.id!==e.pointerId)return;
    if(!drag&&draft?.x==null)return;
    const p=point(e);
    if(draft)draft.r=size(p,draft);
    else{
      const {work,a,move,p:origin}=drag;
      if(move){
        work.x=clamp(a.x+p.x-origin.x,grid.w);
        work.y=clamp(a.y+p.y-origin.y,grid.h);
      }else work.r=size(p,a);
    }
    draw();
  }
  function up(e){
    if(!drag||drag.id!==e.pointerId)return;
    const p=point(e);
    if(distance(p,drag.p)<drag.tol*.35){drag=null;render();return}
    if(draft)return finish(p);
    motion(e);change(drag.work);
  }
  const observer=new MutationObserver(draw),resize=new ResizeObserver(draw);
  function read(g,k){
    const data=design.ranges;
    const ids=new Set();
    return data?.key===k&&Array.isArray(data.items)?data.items.filter(a=>{
      if(!a||![a.x,a.y,a.r,a.opacity].every(Number.isFinite)||a.x<0||a.x>g.w||a.y<0||a.y>g.h||
        !Number.isInteger(a.r)||a.r<1||a.r>300000||!Number.isSafeInteger(a.id)||a.id<=0||ids.has(a.id)||
        a.opacity<0||a.opacity>1||typeof a.color!=="string"||!/^#[a-f0-9]{6}$/i.test(a.color))return false;
      ids.add(a.id);return true;
    }).map(({x,y,r,id,color,opacity})=>({x,y,r,id,color,opacity})):[];
  }
  function mount(){
    observer.disconnect();resize.disconnect();
    svg=drag=draft=null;
    grid=studioOSM.grid();
    if((mode!==0&&(mode!==1||!$("edge")))||!grid||![grid.w,grid.h].every(n=>Number.isFinite(n)&&n>0)){
      editing=false;
      panel.innerHTML=mode===0?"<small>缺少地理网格，无法测量范围</small>":"";
      return;
    }
    const k=JSON.stringify([grid.epsg,grid.l,grid.t,grid.w,grid.h]);
    if(owner!==design||key!==k){
      owner=design;key=k;history=[];editing=false;
      items=read(grid,k);
      selected=items[0]?.id;
    }
    svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 "+grid.w+" "+grid.h);
    svg.setAttribute("preserveAspectRatio","none");
    svg.style.cssText="position:absolute;inset:0;width:100%;height:100%;z-index:15;touch-action:none;cursor:crosshair;overflow:hidden";
    $("map").append(svg);
    svg.onpointerdown=down;svg.onpointermove=motion;svg.onpointerup=up;svg.onpointercancel=cancel;
    observer.observe($("map"),{attributes:true,attributeFilter:["style"]});resize.observe(svg);
    if(mode===1){
      editing=false;panel.innerHTML="";svg.style.pointerEvents="none";draw();
    }else render();
  }
  document.addEventListener("keydown",e=>{
    if(!editing||!svg||$("dlg").open||e.target.closest?.("input,textarea,select,[contenteditable]"))return;
    if(e.key==="Escape"){if(!draft&&!drag)editing=false;cancel()}
    else if(e.key==="Delete"&&active()&&!draft)remove();
    else if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z")undoRange();
    else return;
    e.preventDefault();e.stopPropagation();
  },true);
  return {mount,read,fmt,closeEditor(){if(editing){editing=false;cancel()}}};
})();
