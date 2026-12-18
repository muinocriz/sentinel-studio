let ort, session;
async function predict(data){
  const input=new ort.Tensor('float32',data,[1,4,128,128]);
  const outputs=await session.run({[session.inputNames[0]]:input});
  const result=outputs[session.outputNames[0]];
  try{
    if(result.type!=='float32'||result.dims.join()!=='1,4,512,512')
      throw Error('输出必须是 float32 [1,4,512,512]');
    const values=result.data.slice();
    if(!values.every(Number.isFinite)) throw Error('模型产生无效值');
    return values;
  }finally{input.dispose();result.dispose();}
}
self.onmessage=async ({data})=>{
  try{
    if(data.file){
      if(!await navigator.gpu?.requestAdapter()) throw Error('Worker 无可用 GPU 适配器');
      const root='https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
      ort=await import(root+'ort.webgpu.min.mjs');
      ort.env.wasm.wasmPaths=root;
      ort.env.wasm.numThreads=1;
      const bytes=await data.file.arrayBuffer();
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
        v=>v.toString(16).padStart(2,'0')).join('');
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
