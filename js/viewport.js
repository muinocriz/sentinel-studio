function imageViewport(el,layer,north,info,enabled=()=>true){
  let x=0,y=0,z=1,r=0,raf=0,rectDirty=true;
  let rect={left:0,top:0,width:0,height:0},imgW=0,imgH=0;
  let lastPercent=null,lastAngle=null;
  const pointers=new Map();
  function measure(){
    const b=el.getBoundingClientRect();
    rect={left:b.left,top:b.top,width:b.width,height:b.height};
    const image=layer();
    imgW=image?image.offsetWidth:0;
    imgH=image?image.offsetHeight:0;
    rectDirty=false;
  }
  function apply(forceMeasure=false,forceInfo=false){
    const image=layer();
    if(!enabled() || !image) return;
    if(forceMeasure || rectDirty || !rect.width || !rect.height || !imgW || !imgH) measure();
    if(!rect.width || !rect.height) return;
    const c=Math.abs(Math.cos(r)),s=Math.abs(Math.sin(r));
    const boundX=Math.max(0,(rect.width+(imgW*c+imgH*s)*z)/2-40);
    const boundY=Math.max(0,(rect.height+(imgH*c+imgW*s)*z)/2-40);
    x=Math.max(-boundX,Math.min(boundX,x));y=Math.max(-boundY,Math.min(boundY,y));
    image.style.transform='translate('+x+'px,'+y+'px) rotate('+r+'rad) scale('+z+')';
    north.firstElementChild.style.transform='rotate('+r+'rad)';
    const percent=Math.round(z*100), angle=Math.round(r*180/Math.PI);
    if(forceInfo || percent!==lastPercent || angle!==lastAngle){
      lastPercent=percent; lastAngle=angle;
      info(percent,angle);
    }
  }
  function scheduleRender(){
    if(raf) return;
    raf=requestAnimationFrame(()=>{raf=0;apply(false,false);});
  }
  function render(){
    if(raf){cancelAnimationFrame(raf);raf=0;}
    apply(true,false);
  }
  function transform(a,b,k,delta){
    const next=Math.max(1,Math.min(12,z*k));
    const c=Math.cos(delta)*next/z,s=Math.sin(delta)*next/z;
    const dx=x-a.x,dy=y-a.y;
    x=b.x+c*dx-s*dy;y=b.y+s*dx+c*dy;
    r=Math.atan2(Math.sin(r+delta),Math.cos(r+delta));z=next;scheduleRender();
  }
  function point(e){
    if(rectDirty || !rect.width || !rect.height) measure();
    return {x:e.clientX-rect.left-rect.width/2,y:e.clientY-rect.top-rect.height/2};
  }
  function setActive(on){
    const image=layer();
    if(image) image.style.willChange=on?'transform':'';
  }
  const pair=([a,b])=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2,len:Math.max(4,Math.hypot(a.x-b.x,a.y-b.y)),angle:Math.atan2(b.y-a.y,b.x-a.x)});
  const ctl=new AbortController(), opt={signal:ctl.signal};
  const markDirty=()=>{rectDirty=true;};
  window.addEventListener('resize',markDirty,{...opt,passive:true});
  window.addEventListener('scroll',markDirty,{...opt,passive:true,capture:true});
  el.addEventListener('contextmenu',e=>{if(enabled())e.preventDefault();},opt);
  el.addEventListener('dragstart',e=>e.preventDefault(),opt);
  el.addEventListener('pointerdown',e=>{
    if(!enabled()||![0,2].includes(e.button)||pointers.size>=2)return;
    measure();
    setActive(true);
    try{el.setPointerCapture(e.pointerId);}catch{}
    pointers.set(e.pointerId,{...point(e),right:e.button===2});
  },opt);
  el.addEventListener('pointermove',e=>{
    const a=pointers.get(e.pointerId);if(!a)return;
    const old=[...pointers.values()],b={...point(e),right:a.right};
    pointers.set(e.pointerId,b);
    if(old.length===2){
      const p=pair(old),q=pair([...pointers.values()]);
      transform(p,q,q.len/p.len,q.angle-p.angle);
    }else if(a.right){r+=(b.x-a.x)*Math.PI/240;r=Math.atan2(Math.sin(r),Math.cos(r));scheduleRender();}
    else{x+=b.x-a.x;y+=b.y-a.y;scheduleRender();}
  },opt);
  const drop=e=>{pointers.delete(e.pointerId);if(!pointers.size)setActive(false);};
  el.addEventListener('pointerup',drop,opt);
  el.addEventListener('pointercancel',drop,opt);
  el.addEventListener('lostpointercapture',drop,opt);
  el.addEventListener('wheel',e=>{if(!enabled())return;e.preventDefault();const p=point(e);transform(p,p,Math.exp(-e.deltaY*.0015),0);},{...opt,passive:false});
  north.addEventListener('click',()=>{r=0;scheduleRender();},opt);
  const observer=new ResizeObserver(()=>{rectDirty=true;scheduleRender();});
  observer.observe(el);
  const center={x:0,y:0};
  function reset(){
    pointers.clear();
    setActive(false);
    x=y=r=0;z=1;
    lastPercent=null;lastAngle=null;
    north.firstElementChild.style.transform='';
    if(raf){cancelAnimationFrame(raf);raf=0;}
    apply(true,true);
  }
  function scale(factor,anchor=center){
    measure();
    transform(anchor,anchor,factor,0);
  }
  el.addEventListener('keydown',e=>{
    if(!enabled() || e.target!==el) return;
    const arrows={ArrowLeft:[-24,0],ArrowRight:[24,0],ArrowUp:[0,-24],ArrowDown:[0,24]};
    if(e.key==='Home') reset();
    else if(['+','=','-'].includes(e.key)) scale(e.key==='-' ? 0.8 : 1.25);
    else if(e.key==='[' || e.key===']'){r+=(e.key==='['?-1:1)*Math.PI/12;scheduleRender();}
    else if(e.shiftKey && arrows[e.key]){
      const [dx,dy]=arrows[e.key];x+=dx;y+=dy;scheduleRender();
    }else return;
    e.stopPropagation();e.preventDefault();
  },opt);
  return {render,reset,scale,destroy:()=>{if(raf){cancelAnimationFrame(raf);raf=0;}setActive(false);ctl.abort();pointers.clear();observer.disconnect();}};
}
