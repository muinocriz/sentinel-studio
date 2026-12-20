function imageViewport(el,layer,north,info,enabled=()=>true){
  let x=0,y=0,z=1,r=0;
  const pointers=new Map();
  function render(){
    const image=layer();
    if(!enabled() || !image || !el.clientWidth || !el.clientHeight) return;
    const c=Math.abs(Math.cos(r)),s=Math.abs(Math.sin(r));
    const boundX=Math.max(0,(el.clientWidth+(image.offsetWidth*c+image.offsetHeight*s)*z)/2-40);
    const boundY=Math.max(0,(el.clientHeight+(image.offsetHeight*c+image.offsetWidth*s)*z)/2-40);
    x=Math.max(-boundX,Math.min(boundX,x));y=Math.max(-boundY,Math.min(boundY,y));
    image.style.transform='translate('+x+'px,'+y+'px) rotate('+r+'rad) scale('+z+')';
    north.firstElementChild.style.transform='rotate('+r+'rad)';
    info(Math.round(z*100),Math.round(r*180/Math.PI));
  }
  function transform(a,b,k,delta){
    const next=Math.max(1,Math.min(12,z*k));
    const c=Math.cos(delta)*next/z,s=Math.sin(delta)*next/z;
    const dx=x-a.x,dy=y-a.y;
    x=b.x+c*dx-s*dy;y=b.y+s*dx+c*dy;
    r=Math.atan2(Math.sin(r+delta),Math.cos(r+delta));z=next;render();
  }
  function point(e){
    const b=el.getBoundingClientRect();
    return {x:e.clientX-b.left-b.width/2,y:e.clientY-b.top-b.height/2};
  }
  const pair=([a,b])=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2,len:Math.max(4,Math.hypot(a.x-b.x,a.y-b.y)),angle:Math.atan2(b.y-a.y,b.x-a.x)});
  const ctl=new AbortController(), opt={signal:ctl.signal};
  el.addEventListener('contextmenu',e=>{if(enabled())e.preventDefault();},opt);
  el.addEventListener('dragstart',e=>e.preventDefault(),opt);
  el.addEventListener('pointerdown',e=>{
    if(!enabled()||![0,2].includes(e.button)||pointers.size>=2)return;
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
    }else if(a.right){r+=(b.x-a.x)*Math.PI/240;r=Math.atan2(Math.sin(r),Math.cos(r));render();}
    else{x+=b.x-a.x;y+=b.y-a.y;render();}
  },opt);
  const drop=e=>pointers.delete(e.pointerId);
  el.addEventListener('pointerup',drop,opt);
  el.addEventListener('pointercancel',drop,opt);
  el.addEventListener('lostpointercapture',drop,opt);
  el.addEventListener('wheel',e=>{if(!enabled())return;e.preventDefault();const p=point(e);transform(p,p,Math.exp(-e.deltaY*.0015),0);},{...opt,passive:false});
  north.addEventListener('click',()=>{r=0;render();},opt);
  const observer=new ResizeObserver(render);
  observer.observe(el);
  const center={x:0,y:0};
  function reset(){
    pointers.clear();
    x=y=r=0;z=1;
    north.firstElementChild.style.transform='';
    render();
  }
  function scale(factor,anchor=center){
    transform(anchor,anchor,factor,0);
  }
  el.addEventListener('keydown',e=>{
    if(!enabled() || e.target!==el) return;
    const arrows={ArrowLeft:[-24,0],ArrowRight:[24,0],ArrowUp:[0,-24],ArrowDown:[0,24]};
    if(e.key==='Home') reset();
    else if(['+','=','-'].includes(e.key)) scale(e.key==='-' ? 0.8 : 1.25);
    else if(e.key==='[' || e.key===']'){r+=(e.key==='['?-1:1)*Math.PI/12;render();}
    else if(e.shiftKey && arrows[e.key]){
      const [dx,dy]=arrows[e.key];x+=dx;y+=dy;render();
    }else return;
    e.stopPropagation();e.preventDefault();
  },opt);
  return {render,reset,scale,destroy:()=>{ctl.abort();pointers.clear();observer.disconnect();}};
}
