// Geometry uses model output pixels. The origin snaps to a native pixel.
// Only the last 0–3 pixels of each axis can need trimming after inference.
const hdRegionForm=`
  <div class="row">
    <label>范围<select id="hdArea"><option>局部</option><option>整帧</option></select></label>
    <label>输出预设<select id="hdPreset">
      <option value="">自定义</option><option value="1280">720P</option>
      <option value="1920">1080P</option><option value="2560">2K · 1440P</option>
      <option value="3840">4K · UHD</option><option value="7680">8K · UHD</option>
    </select></label>
  </div>
  <div id="hdAxes">
    <div tabindex="0" id="hdMap" aria-label="方向键移动选区，按住 Shift 加速">
      <img id="hdImage" draggable="false" alt="当前帧">
      <div id="hdShade"></div><div id="hdRect"></div>
    </div>
    <small>拖动边角缩放，拖动内部平移，点击其他位置居中</small>
    <div class="row">
      <label>宽高比<select id="hdRatio">
        <option value="">自由</option><option>1:1</option><option>4:3</option>
        <option>3:4</option><option>16:9</option><option>9:16</option>
        <option>2.35:1</option><option value="custom">自定义比例</option>
      </select></label>
      <button type="button" id="hdLock" aria-pressed="false">锁定当前比例</button>
    </div>
    <div id="hdCustomRatio" hidden><div class="row">
      <label>宽比例<input type="number" min="0.01" step="any" value="1" id="hdRW"></label>
      <label>高比例<input type="number" min="0.01" step="any" value="1" id="hdRH"></label>
    </div></div>
    <div class="hdSizes">
      <b>输入 px</b><input id="hdIW" aria-label="输入宽" type="number" min="1"><span>×</span><input id="hdIH" aria-label="输入高" type="number" min="1">
      <b>输出 px</b><input id="hdOW" aria-label="输出宽" type="number" min="1"><span>×</span><input id="hdOH" aria-label="输出高" type="number" min="1">
    </div>
    <small>修改尺寸同步调整地面范围，推理余量从右侧和底部裁去。</small>
  </div>
  <div role="alert" id="hdWarning"></div>`;

let lastHDRegion;
function bindHDRegion(g,photo,crop=null,step=10,scale=4,inputSide=128){
  const pitch=step/scale;
  const minIn=Math.ceil(4/scale);
  for(const id of ['hdIW','hdIH']) $(id).min=String(minIn);
  for(const id of ['hdOW','hdOH']) $(id).min='4';
  const W=Math.round(g.w/pitch),H=Math.round(g.h/pitch);
  const maxW=Math.min(W,HD_LIMIT),maxH=Math.min(H,HD_LIMIT);
  const map=$('hdMap'),rect=$('hdRect'),preset=$('hdPreset'),ratio=$('hdRatio');
  const toLonLat=proj4(zoneCRS(g.epsg),'EPSG:4326').forward;
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
  const gridKey=[scale,step,g.epsg,g.l,g.t,g.w,g.h].join('/');
  const old=lastHDRegion?.gridKey===gridKey?lastHDRegion:null;
  let w=old?.w??Math.min(384*scale,maxW),h=old?.h??Math.min(384*scale,maxH);
  let x=old?.x??(W-w)/2,y=old?.y??(H-h)/2;
  if(crop){
    // Round outwards so every exported pixel is covered by the native window.
    const [left,top,width,height]=crop;
    x=Math.floor(left*W/scale)*scale;
    y=Math.floor(top*H/scale)*scale;
    w=Math.min(W-x,Math.max(4,Math.ceil((left+width)*W)-x));
    h=Math.min(H-y,Math.max(4,Math.ceil((top+height)*H)-y));
  }
  let aspect=0,invalid=false,drag=null;
  const full=()=>$('hdArea').selectedIndex===1;
  $('hdImage').src=photo;
  function area(){
    if(full()) return {...g,step,scale};
    return {step,scale,epsg:g.epsg,l:g.l+x*pitch,t:g.t-y*pitch,w:w*pitch,h:h*pitch};
  }
  function warning(message){
    invalid=!!message;
    $('hdWarning').textContent=message;
    if(message) $('hdPlan').textContent='请调整选区后再开始推理。';
    $('ok').disabled=invalid||!navigator.gpu||!isSecureContext;
  }
  function render(){
    x=clamp(Math.round(x/scale),0,Math.floor((W-w)/scale))*scale;
    y=clamp(Math.round(y/scale),0,Math.floor((H-h)/scale))*scale;
    if(!crop) lastHDRegion={gridKey,x,y,w,h};
    $('hdAxes').hidden=full();
    preset.disabled=full();
    $('hdCustomRatio').hidden=ratio.value!=='custom';
    $('hdLock').textContent=aspect?'解除锁定':'锁定当前比例';
    $('hdLock').setAttribute('aria-pressed',String(!!aspect));
    Object.assign(rect.style,{left:x/W*100+'%',top:y/H*100+'%',width:w/W*100+'%',height:h/H*100+'%'});
    const l=x/W*100,r=(x+w)/W*100,t=y/H*100,b=(y+h)/H*100;
    $('hdShade').style.clipPath='polygon(evenodd,0 0,100% 0,100% 100%,0 100%,0 0,'+
      l+'% '+t+'%,'+r+'% '+t+'%,'+r+'% '+b+'%,'+l+'% '+b+'%,'+l+'% '+t+'%)';
    for(const [id,v] of Object.entries({hdIW:Math.ceil(w/scale),hdIH:Math.ceil(h/scale),hdOW:w,hdOH:h})) $(id).value=v;
    const roi=area(),{w:iw,h:ih,width,height,blocks,raw,buffers}=hdBudget({...roi,inputSide});
    const [lon,lat]=toLonLat([roi.l+roi.w/2,roi.t-roi.h/2]);
    $('hdGeo').textContent='中心 '+lon.toFixed(5)+'°, '+lat.toFixed(5)+'° · '+(roi.w*roi.h/1e6).toFixed(2)+' km²';
    const mib=bytes=>(bytes/1048576).toFixed(1);
    $('hdPlan').textContent=iw+' × '+ih+' → '+width+' × '+height+' px · '+blocks+' 个推理块。四波段未压缩约 '+mib(raw)+' MiB，实际下载随分块变化。主要工作缓冲约 '+mib(buffers)+' MiB，另需模型、压缩及预览内存。'+
      (width*height>=8294400?'大图耗时较长，完整解码另需约 '+mib(width*height*4)+' MiB。':'');
    warning(width>maxW||height>maxH?'选区超出上限，请缩小范围，输出每边最多 '+HD_LIMIT+' px。':'');
    const large=Math.max(width,height)>8192;
    const memory=Number(navigator.deviceMemory);
    const known=Number.isFinite(memory)&&memory>0;
    // Advisory only. Device memory is rounded and does not report free RAM.
    const pressure=known && buffers+width*height*4>=memory*1024**3/8;
    const risk=large||pressure;
    if(!invalid){
      $('hdPlan').textContent+=(known?' 设备内存报告值约 '+memory+' GiB，非可用内存。':' 设备内存未知。')+
        '推理前检查工作画布。'+(crop||mode===1||mode===2?'逐张处理，复用已覆盖的版本。':'');
      if(risk) $('hdWarning').textContent=(large?'输出单边超过 8192 px。':'')+
        (pressure?'预计内存占用较高。':'')+'处理可能较慢或因内存不足中断，可缩小选区或继续。';
    }
    $('ok').textContent=invalid?'请调整范围':risk?'继续高清推理':'开始高清推理';
  }
  function resize(a,b,anchorX=x+w/2,anchorY=y+h/2){
    a=Math.round(a);b=Math.round(b);
    if(!Number.isFinite(a+b)||a<4||b<4||a>maxW||b>maxH){
      warning('当前影像可选输出范围为每边至少 4 px，最大 '+maxW+' × '+maxH+' px。请调整尺寸或选择更大原片。');
      return false;
    }
    w=a;h=b;x=anchorX-w/2;y=anchorY-h/2;
    render();
    return true;
  }
  function applyRatio(){
    preset.value='';
    $('hdCustomRatio').hidden=ratio.value!=='custom';
    if(!ratio.value){aspect=0;render();return;}
    aspect=0;
    const [a,b]=ratio.value==='custom'?[$('hdRW').valueAsNumber,$('hdRH').valueAsNumber]:ratio.value.split(':').map(Number);
    if(!(a>0&&b>0&&a/b>=4/maxH&&a/b<=maxW/4)){
      warning('请输入有效的宽高比例。');return;
    }
    aspect=a/b;
    const next=Math.max(4,4*aspect,Math.min(w,maxH*aspect));
    resize(next,next/aspect);
  }
  ratio.onchange=applyRatio;
  $('hdRW').onchange=$('hdRH').onchange=applyRatio;
  $('hdLock').onclick=()=>{
    if(aspect) ratio.value='';
    else {ratio.value='custom';$('hdRW').value=w;$('hdRH').value=h;}
    applyRatio();
  };
  $('hdArea').onchange=()=>{preset.value='';render();};
  preset.onchange=()=>{
    if(!preset.value){render();return;}
    const long=+preset.value,short=long*9/16;
    const portrait=aspect?aspect<1:h>w;
    if(resize(portrait?short:long,portrait?long:short)){
      aspect=w/h;ratio.value=portrait?'9:16':'16:9';render();
    }
  };
  for(const id of ['hdIW','hdIH','hdOW','hdOH']){
    const field=$(id),factor=id[2]==='I'?scale:1;
    field.oninput=()=>{preset.value='';};
    field.onchange=()=>{
      const value=field.valueAsNumber;
      if(!Number.isInteger(value)||value<=0) return warning('请输入正整数像素尺寸。');
      const v=value*factor;
      if(id.endsWith('W')) resize(v,aspect?v/aspect:h);
      else resize(aspect?v*aspect:w,v);
    };
  }
  for(const edge of ['nw','n','ne','e','se','s','sw','w']){
    const handle=document.createElement('span');
    handle.dataset.edge=edge;
    Object.assign(handle.style,{left:edge.includes('w')?'0':edge.includes('e')?'100%':'50%',
      top:edge.includes('n')?'0':edge.includes('s')?'100%':'50%',cursor:edge+'-resize'});
    rect.append(handle);
  }
  function point(e){
    const b=map.getBoundingClientRect();
    return [(e.clientX-b.left)*W/b.width,(e.clientY-b.top)*H/b.height];
  }
  let dragFrame=0;
  function scheduleRender(){
    if(dragFrame) return;
    dragFrame=requestAnimationFrame(()=>{dragFrame=0;render();});
  }
  map.onpointerdown=e=>{
    if(!e.isPrimary||e.button!==0||$('hdOptions').disabled) return;
    const [a,b]=point(e),edge=e.target.dataset.edge||'';
    if(!rect.contains(e.target)){x=a-w/2;y=b-h/2;render();}
    drag={a,b,x,y,w,h,edge};
    try{map.setPointerCapture(e.pointerId);}catch{}
  };
  map.onlostpointercapture=()=>{drag=null;if(dragFrame){cancelAnimationFrame(dragFrame);dragFrame=0;render();}};
  map.onpointermove=e=>{
    if(!drag||!map.hasPointerCapture(e.pointerId)||$('hdOptions').disabled) return;
    const [a,b]=point(e),d=drag;
    if(!d.edge){x=d.x+a-d.a;y=d.y+b-d.b;scheduleRender();return;}
    preset.value='';
    const dx=d.edge.includes('e')?1:d.edge.includes('w')?-1:0;
    const dy=d.edge.includes('s')?1:d.edge.includes('n')?-1:0;
    const mx=Math.min(maxW,dx<0?d.x+d.w:dx>0?W-d.x:W);
    const my=Math.min(maxH,dy<0?d.y+d.h:dy>0?H-d.y:H);
    let width=clamp(d.w+dx*(a-d.a),4,mx),height=clamp(d.h+dy*(b-d.b),4,my);
    if(aspect){
      const horizontal=dx && (!dy||Math.abs(width-d.w)>=Math.abs(height-d.h)*aspect);
      width=clamp(horizontal?width:height*aspect,Math.max(4,4*aspect),Math.min(mx,my*aspect));
      height=width/aspect;
    }
    w=Math.round(width);h=Math.round(height);
    x=d.x+(d.w-w)*(1-dx)/2;y=d.y+(d.h-h)*(1-dy)/2;
    scheduleRender();
  };
  map.onkeydown=e=>{
    if($('hdOptions').disabled) return;
    const d=e.shiftKey?scale*10:scale;
    const shift={ArrowLeft:[-d,0],ArrowRight:[d,0],ArrowUp:[0,-d],ArrowDown:[0,d]}[e.key];
    if(shift){e.preventDefault();x+=shift[0];y+=shift[1];render();}
  };
  // Keep the middle of small boxes available for dragging.
  const observer=new ResizeObserver(()=>{
    const {width,height}=rect.getBoundingClientRect();
    for(const handle of rect.children){
      const edge=handle.dataset.edge;
      handle.hidden=edge.length===1 && (edge==='n'||edge==='s'?width:height)<56;
    }
  });
  observer.observe(rect);
  $('dlg').addEventListener('close',()=>observer.disconnect(),{once:true});
  render();
  return ()=>{
    if(invalid) throw Error('请先修正选区。');
    return area();
  };
}
