let inputSide=128,outputSide=512;
let ort, session;
const sentinel={
  digest:'adedaacb492c79c6c0d94cbd50296ce9bd43e2a5314a9cda71a3d7ba8342367c',
  file:'sen2sr-lite-rgbn-x4.onnx',size:3888225
};
async function landModel(key){
  const r=await fetch(new URL('../models/landsat.json',import.meta.url),{redirect:'error'});
  if(!r.ok)throw Error('模型清单 HTTP '+r.status);
  const data=await r.arrayBuffer();
  if(await sha256(data)!=='e8d7cb2f33f13eec379de15f46d718c1b7dfedaf6eed2c23c63c56e8c521113e')throw Error('模型清单版本不匹配，请刷新页面重试');
  const entry=JSON.parse(new TextDecoder().decode(data))[key];
  if(!entry)throw Error('该传感器没有对应权重');
  return entry;
}

async function sha256(bytes){
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
}

const report=progress=>postMessage({progress});
async function builtin(key){
  const {digest,file,size}=key?await landModel(key):sentinel;
  const name=key?'Landsat '+key+' ×3':'SEN2SRLite';
  const modelURL=new URL('../models/'+file,import.meta.url);
  modelURL.searchParams.set('sha256',digest);
  report('检查 '+name+' 缓存…');
  let cache;
  try{
    cache=await caches.open('sentinel-studio-model:'+new URL('.',modelURL).href);
    const hit=await cache.match(modelURL);
    if(hit){
      const bytes=await hit.arrayBuffer();
      if(await sha256(bytes)===digest){
        report(name+' · 已使用本地缓存，校验通过');
        return {bytes,hash:digest};
      }
      await cache.delete(modelURL);
    }
  }catch{
    // Private browsing and quota limits must not block an in-memory session.
    cache=null;
  }
  report('正在下载 '+name+'…');
  const response=await fetch(modelURL,{cache:'no-store',redirect:'error'});
  if(!response.ok) throw Error('默认模型下载失败 HTTP '+response.status);
  const reader=response.body.getReader(), bytes=new ArrayBuffer(size);
  const view=new Uint8Array(bytes);
  let received=0,last=-1;
  while(true){
    const {done,value}=await reader.read();
    if(done) break;
    if(received+value.length>view.length) throw Error('模型文件尺寸异常');
    view.set(value,received);
    received+=value.length;
    const percent=Math.floor(received*100/view.length);
    if(percent!==last) report('下载 '+name+' · '+percent+'%');
    last=percent;
  }
  report('正在校验模型…');
  if(received!==size||await sha256(bytes)!==digest)
    throw Error('默认模型 SHA-256 不匹配，请刷新页面或选择本地模型');
  let stored=false;
  if(cache){
    try{
      await cache.put(modelURL,new Response(bytes));
      stored=true;
      for(const key of await cache.keys()){
        const url=new URL(key.url);
        if(url.pathname===modelURL.pathname && key.url!==modelURL.href) await cache.delete(key);
      }
    }catch{ /* Storage is optional. */ }
  }
  report(stored?name+' · 已校验并缓存':name+' · 已校验，仅本次加载');
  return {bytes,hash:digest};
}
function packHD(values,{bw,bh,mask}){
  const width=bw*4,height=bh*4,plane=outputSide*outputSide;
  const margin=(outputSide-384)/2;
  const pixels=new Uint8ClampedArray(width*height*4);
  for(let j=0;j<height;j++){
    let k=(j+margin)*outputSide+margin,p=j*width*4;
    for(let i=0;i<width;i++,k++,p+=4){
      if(!mask[(j>>2)*bw+(i>>2)])continue;
      pixels[p]=values[k]*850;
      pixels[p+1]=values[plane+k]*850;
      pixels[p+2]=values[2*plane+k]*850;
      pixels[p+3]=255;
    }
  }
  return pixels;
}
async function predict(data,patch){
  const input=new ort.Tensor('float32',data,[1,4,inputSide,inputSide]);
  const outputs=await session.run({[session.inputNames[0]]:input});
  const result=outputs[session.outputNames[0]];
  try{
    if(result.type!=='float32'||result.dims.join()!==[1,4,outputSide,outputSide].join())
      throw Error('输出必须是 float32 [1,4,'+outputSide+','+outputSide+']');
    const values=result.data;
    for(let i=0;i<values.length;i++)
      if(!Number.isFinite(values[i]))throw Error('模型产生无效值');
    return patch?packHD(values,patch):values.slice();
  }finally{input.dispose();result.dispose();}
}
self.onmessage=async ({data})=>{
  try{
    if(data.init){
      inputSide=data.file&&data.scale===3&&data.side===160?160:128;
      outputSide=inputSide*(data.scale===3?3:4);
      if(!await navigator.gpu?.requestAdapter()) throw Error('Worker 无可用 GPU 适配器');
      const root='https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
      ort=await import(root+'ort.webgpu.min.mjs');
      ort.env.wasm.wasmPaths=root;
      ort.env.wasm.numThreads=1;
      const selected=data.file ? {bytes:await data.file.arrayBuffer()} : await builtin(data.key);
      const {bytes}=selected;
      const hash=selected.hash || await sha256(bytes);
      session=await ort.InferenceSession.create(bytes,{executionProviders:['webgpu']});
      if(session.inputNames.length!==1||session.outputNames.length!==1)
        throw Error('需要单输入单输出模型');
      await predict(new Float32Array(4*inputSide*inputSide).fill(.15));
      postMessage({hash});
    }else if(data.patch){
      const pixels=await predict(data.input,data.patch);
      const input=data.input.byteLength?data.input:null;
      postMessage({pixels,input},input?[pixels.buffer,input.buffer]:[pixels.buffer]);
    }else{
      const values=await predict(data);
      postMessage({values},[values.buffer]);
    }
  }catch(e){postMessage({error:e.message||'模型运行失败'});}
};
