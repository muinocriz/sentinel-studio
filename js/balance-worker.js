function balanceLight(p,j){
  return Math.round(.2126*p[j]+.7152*p[j+1]+.0722*p[j+2]);
}
function matchLight(base,target,histogram,strength){
  const a=base.pixels.data,b=target.pixels.data;
  const ref=[],src=[];
  for(let i=0;i<base.mask.length;i+=Math.max(1,Math.floor(base.mask.length/80000))){
    // Same clear ground class, close chromaticity and modest brightness change.
    const x0=i%base.pixels.width,y0=Math.floor(i/base.pixels.width);
    const k=Math.floor((y0+.5)*target.pixels.height/base.pixels.height)*target.pixels.width+
      Math.floor((x0+.5)*target.pixels.width/base.pixels.width);
    if(![4,5].includes(base.mask[i])||![4,5].includes(target.mask[k]))continue;
    if(base.kind!=="rgb"&&target.kind!=="rgb"&&base.land===target.land&&base.mask[i]!==target.mask[k])continue;
    const j=i*4,x=balanceLight(a,j),y=balanceLight(b,k*4);
    if(Math.min(x,y)<18 || Math.max(x,y)>238 || Math.abs(x-y)>40) continue;
    if(Math.abs(a[j]/x-b[k*4]/y)+Math.abs(a[j+2]/x-b[k*4+2]/y)>.22) continue;
    ref.push(x); src.push(y);
  }
  if(src.length<100) throw Error('稳定晴空样本不足');
  function stats(values){
    const mean=values.reduce((s,v)=>s+v,0)/values.length;
    const sd=Math.sqrt(values.reduce((s,v)=>s+(v-mean)**2,0)/values.length);
    return {mean,sd};
  }
  const r=stats(ref),s=stats(src);
  if(Math.min(s.sd,r.sd)<2) throw Error('样本亮度变化不足');
  const lut=new Float32Array(256);
  if(histogram){ref.sort((x,y)=>x-y);src.sort((x,y)=>x-y);}
  let end=0;
  for(let v=0;v<256;v++){
    const start=end;
    if(histogram) while(end<src.length && src[end]<=v) end++;
    const mapped=histogram?ref[Math.min(src.length-1,Math.floor((start+end)/2))]:r.mean+(v-s.mean)*r.sd/s.sd;
    lut[v]=strength*Math.max(-18,Math.min(18,mapped-v));
  }
  return lut;
}
if(typeof document==='undefined') self.onmessage=({data})=>{
  try{
    const lut=matchLight(data.base,data.target,data.histogram,1);
    self.postMessage({lut},[lut.buffer]);
  }catch(e){self.postMessage({error:e.message});}
};
