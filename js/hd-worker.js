let outputSide=512;
let ort, session;
const digest='adedaacb492c79c6c0d94cbd50296ce9bd43e2a5314a9cda71a3d7ba8342367c';
const modelURL=new URL('../models/sen2sr-lite-rgbn-x4.onnx',import.meta.url);
modelURL.searchParams.set('sha256',digest);

async function sha256(bytes){
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
}

const report=progress=>postMessage({progress});
async function builtin(){
  report('检查 SEN2SRLite 缓存…');
  let cache;
  try{
    cache=await caches.open('sentinel-studio-model:'+new URL('.',modelURL).href);
    const hit=await cache.match(modelURL);
    if(hit){
      const bytes=await hit.arrayBuffer();
      if(await sha256(bytes)===digest){
        report('SEN2SRLite · 已使用本地缓存，校验通过');
        return {bytes,hash:digest};
      }
      await cache.delete(modelURL);
    }
  }catch{
    // Private browsing and quota limits must not block an in-memory session.
    cache=null;
  }
  report('正在下载 SEN2SRLite…');
  const response=await fetch(modelURL,{cache:'no-store',redirect:'error'});
  if(!response.ok) throw Error('默认模型下载失败 HTTP '+response.status);
  const reader=response.body.getReader(), bytes=new ArrayBuffer(3888225);
  const view=new Uint8Array(bytes);
  let received=0,last=-1;
  while(true){
    const {done,value}=await reader.read();
    if(done) break;
    if(received+value.length>view.length) throw Error('模型文件尺寸异常');
    view.set(value,received);
    received+=value.length;
    const percent=Math.floor(received*100/view.length);
    if(percent!==last) report('下载 SEN2SRLite · '+percent+'%');
    last=percent;
  }
  report('正在校验模型…');
  if(await sha256(bytes)!==digest)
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
  report(stored?'SEN2SRLite · 已校验并缓存':'SEN2SRLite · 已校验，仅本次加载');
  return {bytes,hash:digest};
}
async function predict(data){
  const input=new ort.Tensor('float32',data,[1,4,128,128]);
  const outputs=await session.run({[session.inputNames[0]]:input});
  const result=outputs[session.outputNames[0]];
  try{
    if(result.type!=='float32'||result.dims.join()!==[1,4,outputSide,outputSide].join())
      throw Error('输出必须是 float32 [1,4,'+outputSide+','+outputSide+']');
    const values=result.data.slice();
    if(!values.every(Number.isFinite)) throw Error('模型产生无效值');
    return values;
  }finally{input.dispose();result.dispose();}
}
self.onmessage=async ({data})=>{
  try{
    if(data.init){
      outputSide=data.scale===3?384:512;
      if(!await navigator.gpu?.requestAdapter()) throw Error('Worker 无可用 GPU 适配器');
      const root='https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
      ort=await import(root+'ort.webgpu.min.mjs');
      ort.env.wasm.wasmPaths=root;
      ort.env.wasm.numThreads=1;
      const selected=data.file ? {bytes:await data.file.arrayBuffer()} : await builtin();
      const {bytes}=selected;
      const hash=selected.hash || await sha256(bytes);
      session=await ort.InferenceSession.create(bytes,{executionProviders:['webgpu']});
      if(session.inputNames.length!==1||session.outputNames.length!==1)
        throw Error('需要单输入单输出模型');
      await predict(new Float32Array(4*128*128).fill(.15));
      postMessage({hash});
    }else{
      const values=await predict(data);
      postMessage({values},[values.buffer]);
    }
  }catch(e){postMessage({error:e.message||'模型运行失败'});}
};
