// Reuse the DOM-free streaming PNG encoder (native CompressionStream or fflate fallback).
importScripts('../vendor/fflate.js','hd-png.js');
let encoder;
self.onmessage=async({data})=>{
  try{
    if(data.init){
      encoder=hdPNG(data.width,data.height);
      postMessage({ok:true});
    }else if(data.finish){
      const blob=await encoder.finish();
      encoder=null;
      postMessage({blob});
    }else{
      const {pixels,rows}=data;
      await encoder.append(pixels,rows);
      postMessage({ok:true,pixels},[pixels.buffer]);
    }
  }catch(error){postMessage({error:error.message||'PNG 编码失败'});}
};
