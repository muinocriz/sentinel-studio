// Normalized coordinates are independent of preview zoom and source resolution.
const framing = (() => {
  const ratios = ["完整影像","16:9","4:3","1:1","3:4","9:16","2.35:1"];
  const limit = (n,a,b) => Math.max(a,Math.min(b,n));
  function read(){
    const r=design.roi || {};
    return {
      ratio:ratios.includes(r.ratio)?r.ratio:ratios[0],
      scale:Number.isFinite(r.scale)?limit(r.scale,5,100):75,
      x:Number.isFinite(r.x)?r.x:.5, y:Number.isFinite(r.y)?r.y:.5
    };
  }
  function box(){
    if(mode===2 && collage().full)return [0,0,1,1];
    const f=frames[now];
    if(!f||!(f.w>0&&f.h>0)) return [0,0,1,1];
    const r=read(), [a,b]=r.ratio.split(":").map(Number);
    if(!b) return [0,0,1,1];
    const aspect=a/b*f.h/f.w;
    if(!(aspect>0&&Number.isFinite(aspect))) return [0,0,1,1];
    const w=Math.min(1,aspect)*r.scale/100,h=Math.min(1,1/aspect)*r.scale/100;
    return [limit(r.x-w/2,0,1-w),limit(r.y-h/2,0,1-h),w,h];
  }
  function update(){
    const f=frames[now];
    const [x,y,w,h]=box();
    const on=!!f && read().ratio!==ratios[0] && !(mode===2&&collage().full);
    $("roiScale").disabled=!on;
    $("roiSize").textContent=on?Math.round(w*f.w)+" × "+Math.round(h*f.h)+" px · 单幅":"完整影像";
    for(const el of document.querySelectorAll("#map .roiFrame")){
      el.parentElement.hidden=!on;
      Object.assign(el.style,{left:x*100+"%",top:y*100+"%",width:w*100+"%",height:h*100+"%"});
    }
  }
  function save(patch,{persist=true,rebuildInfo=true}={}){
    if(mode===2)collage().full=false;
    const next={...read(),...patch};
    if(!Number.isFinite(next.x)) next.x=.5;
    if(!Number.isFinite(next.y)) next.y=.5;
    design.roi=next;
    const [x,y,w,h]=box();
    Object.assign(design.roi,{x:x+w/2,y:y+h/2});
    if(mode===2){
      fit();
      if(rebuildInfo)$("info").innerHTML='<div class="gap">'+collagePanel()+"</div>";
    }
    update();
    if(persist) window.scheduleSave?.();
  }
  function mount(){
    const r=read();
    $("roiTools").innerHTML='<label class="line">兴趣区域<select id="roiRatio">'+ratios.map(s=>'<option>'+s+'</option>').join("")+'</select></label><label class="line">范围<input type="range" min="5" max="100" id="roiScale"></label><small id="roiSize"></small><small> · 单图拖动选框，方向键微调</small>';
    const ratio=$("roiRatio"),scale=$("roiScale");
    ratio.value=r.ratio;scale.value=r.scale;
    ratio.onchange=()=>save({ratio:ratio.value});
    scale.oninput=()=>save({scale:+scale.value},{persist:false,rebuildInfo:false});
    scale.onchange=()=>save({scale:+scale.value},{persist:true,rebuildInfo:true});
    const map=$("map");
    for(const parent of mode===2?[]:[map]){
      const mask=document.createElement("div"),el=document.createElement("div");
      mask.style.cssText="position:absolute;inset:0;overflow:hidden;pointer-events:none";
      el.className="roiFrame";
      el.style.cssText="position:absolute;box-sizing:border-box;border:2px solid white;box-shadow:0 0 0 100vmax #0007,inset 0 0 0 1px #0008";
      mask.append(el);parent.append(mask);
      if(mode!==0)continue;
      el.tabIndex=0;
      el.setAttribute("aria-label","移动兴趣区域");
      Object.assign(el.style,{pointerEvents:"auto",touchAction:"none",cursor:"move"});
      el.onkeydown=e=>{
        const step=e.shiftKey ? .05 : .005;
        const d={ArrowUp:[0,-step],ArrowDown:[0,step],ArrowLeft:[-step,0],ArrowRight:[step,0]}[e.key];
        if(!d)return;
        e.preventDefault();e.stopPropagation();
        const [x,y,w,h]=box();
        save({x:x+w/2+d[0],y:y+h/2+d[1]});
      };
      el.onpointerdown=e=>{
        if(e.button!==0)return;
        e.stopPropagation();el.focus({preventScroll:true});
        try{el.setPointerCapture(e.pointerId);}catch{}
        const [x,y,w,h]=box(),inv=new DOMMatrix(getComputedStyle(map).transform).inverse();
        let raf=0, pendingPatch=null;
        el.onpointermove=p=>{
          if(p.pointerId!==e.pointerId||!(map.offsetWidth>0&&map.offsetHeight>0))return;
          const v=new DOMPoint(p.clientX-e.clientX,p.clientY-e.clientY,0,0).matrixTransform(inv);
          if(!Number.isFinite(v.x)||!Number.isFinite(v.y))return;
          pendingPatch={x:x+w/2+v.x/map.offsetWidth,y:y+h/2+v.y/map.offsetHeight};
          if(!raf) raf=requestAnimationFrame(()=>{raf=0;if(pendingPatch)save(pendingPatch,{persist:false});});
        };
        el.onlostpointercapture=()=>{
          el.onpointermove=null;
          if(raf){cancelAnimationFrame(raf);raf=0;}
          if(pendingPatch) save(pendingPatch,{persist:true});
          pendingPatch=null;
        };
      };
    }
    update();
  }
  return {mount,box,summary:()=>read().ratio===ratios[0]?"完整影像":"仅导出兴趣区域 · 单幅 "+read().ratio};
})();
