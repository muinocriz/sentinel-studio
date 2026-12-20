// Reuse the exact same filter, compression stream and PNG chunk writer.
importScripts('../vendor/fflate.js','hd-raster.js');
let encoder;
self.onmessage=({data})=>{
  try{
    if(data.init)encoder=hdPNG(data.width,data.height);
    else if(data.finish){
      postMessage({blob:encoder.finish()});
      return;
    }else{
      const {pixels,width,rows}=data;
      encoder.append({getImageData(x,y,w,h){
        return {data:pixels.subarray(y*width*4,(y+h)*width*4)};
      }},rows);
    }
    postMessage({ok:true});
  }catch(error){postMessage({error:error.message||'PNG 编码失败'});}
};
