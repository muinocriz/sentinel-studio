importScripts("../vendor/fflate.js");
self.onmessage=({data})=>{
  try{
    const bytes=fflate.zipSync(data,{level:0});
    self.postMessage({bytes},[bytes.buffer]);
  }catch(error){self.postMessage({error:error.message});}
};
