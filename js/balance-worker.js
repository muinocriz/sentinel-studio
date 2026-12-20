function balanceLight(p,j){
  return Math.round(.2126*p[j]+.7152*p[j+1]+.0722*p[j+2]);
}
function matchLight(base,target,histogram,strength){
  const a=base.pixels.data,b=target.pixels.data;
  const bMask=base.mask,tMask=target.mask;
  const bw=base.pixels.width,bh=base.pixels.height;
  const tw=target.pixels.width,th=target.pixels.height;
  const sameSize=bw===tw && bh===th;
  const sameClass=base.kind!=="rgb"&&target.kind!=="rgb"&&base.land===target.land;
  const step=Math.max(1,Math.floor(bMask.length/80000));
  const refHist=new Uint32Array(256),srcHist=new Uint32Array(256);
  let count=0;
  for(let i=0;i<bMask.length;i+=step){
    // Same clear ground class, close chromaticity and modest brightness change.
    const bm=bMask[i];
    if(bm!==4 && bm!==5)continue;
    let k=i;
    if(!sameSize){
      const y0=(i/bw)|0,x0=i-y0*bw;
      k=Math.floor((y0+.5)*th/bh)*tw+Math.floor((x0+.5)*tw/bw);
    }
    const tm=tMask[k];
    if(tm!==4 && tm!==5)continue;
    if(sameClass && bm!==tm)continue;
    const j=i*4,m=k*4;
    const x=Math.round(.2126*a[j]+.7152*a[j+1]+.0722*a[j+2]);
    const y=Math.round(.2126*b[m]+.7152*b[m+1]+.0722*b[m+2]);
    if(x<18||y<18||x>238||y>238||x-y>40||y-x>40) continue;
    if(Math.abs(a[j]/x-b[m]/y)+Math.abs(a[j+2]/x-b[m+2]/y)>.22) continue;
    refHist[x]++; srcHist[y]++; count++;
  }
  if(count<100) throw Error('稳定晴空样本不足');
  let rSum=0,sSum=0;
  for(let v=0;v<256;v++){rSum+=refHist[v]*v;sSum+=srcHist[v]*v;}
  const rMean=rSum/count,sMean=sSum/count;
  let rVar=0,sVar=0;
  for(let v=0;v<256;v++){
    if(refHist[v]){const d=v-rMean;rVar+=refHist[v]*d*d;}
    if(srcHist[v]){const d=v-sMean;sVar+=srcHist[v]*d*d;}
  }
  const rSd=Math.sqrt(rVar/count),sSd=Math.sqrt(sVar/count);
  if(Math.min(sSd,rSd)<2) throw Error('样本亮度变化不足');
  const lut=new Float32Array(256);
  let end=0,rv=0,refPrefix=refHist[0];
  for(let v=0;v<256;v++){
    const start=end;
    end+=srcHist[v];
    let mapped;
    if(histogram){
      const rank=Math.min(count-1,Math.floor((start+end)/2));
      while(rv<255 && refPrefix<=rank){rv++;refPrefix+=refHist[rv];}
      mapped=rv;
    }else{
      mapped=rMean+(v-sMean)*rSd/sSd;
    }
    lut[v]=strength*Math.max(-18,Math.min(18,mapped-v));
  }
  return lut;
}
if(typeof document==='undefined'){
  let cachedBase=null;
  self.onmessage=({data})=>{
    try{
      if(data.base) cachedBase=data.base;
      const lut=matchLight(data.base||cachedBase,data.target,data.histogram,1);
      self.postMessage({lut},[lut.buffer]);
    }catch(e){self.postMessage({error:e.message});}
  };
}
