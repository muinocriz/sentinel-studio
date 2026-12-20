// Serial GPU submissions bound transient texture memory even in a large collage.
let balanceDevice, balanceQueue=Promise.resolve();
async function makeBalanceGPU(){
  const adapter=await navigator.gpu.requestAdapter();
  if(!adapter)throw Error('无 WebGPU 适配器');
  const device=await adapter.requestDevice();
  device.lost.then(()=>{balanceDevice=null;});
  const format=navigator.gpu.getPreferredCanvasFormat();
  const module=device.createShaderModule({code:`
    @group(0) @binding(0) var photo: texture_2d<f32>;
    @group(0) @binding(1) var<storage, read> correction: array<f32,256>;
    @vertex fn vertex(@builtin(vertex_index) id:u32) -> @builtin(position) vec4f {
      let x=f32((id<<1u)&2u);
      let y=f32(id&2u);
      return vec4f(x*2.-1.,y*2.-1.,0.,1.);
    }
    @fragment fn color(@builtin(position) pos:vec4f) -> @location(0) vec4f {
      let pixel=textureLoad(photo,vec2i(pos.xy),0);
      let luminance=dot(pixel.rgb,vec3f(0.2126,0.7152,0.0722));
      let i=min(255u,u32(luminance*255.+0.5));
      let rgb=clamp(pixel.rgb+vec3f(correction[i]/255.),vec3f(0.),vec3f(1.));
      return vec4f(rgb*pixel.a,pixel.a);
    }`});
  const pipeline=await device.createRenderPipelineAsync({
    layout:'auto',vertex:{module,entryPoint:'vertex'},
    fragment:{module,entryPoint:'color',targets:[{format}]}
  });
  return {device,pipeline,format};
}

async function balanceGPU(img,lut,canvas){
  if(!balanceDevice) balanceDevice=makeBalanceGPU().catch(e=>{balanceDevice=null;throw e;});
  const {device,pipeline,format}=await balanceDevice;
  const {width,height}=canvas;
  if(Math.max(width,height)>device.limits.maxTextureDimension2D||width*height>24000000)
    throw Error('图像超过 GPU 处理预算');
  const surface=document.createElement('canvas');
  surface.width=width;surface.height=height;
  const gpu=surface.getContext('webgpu');
  if(!gpu)throw Error('WebGPU 画布不可用');
  let texture,buffer;
  device.pushErrorScope('validation');
  device.pushErrorScope('out-of-memory');
  try{
    gpu.configure({device,format,alphaMode:'premultiplied'});
    texture=device.createTexture({size:[width,height],format:'rgba8unorm',
      usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT});
    device.queue.copyExternalImageToTexture({source:img},{texture},[width,height]);
    buffer=device.createBuffer({size:1024,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
    device.queue.writeBuffer(buffer,0,lut);
    const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
      {binding:0,resource:texture.createView()},{binding:1,resource:{buffer}}
    ]});
    const encoder=device.createCommandEncoder();
    const pass=encoder.beginRenderPass({colorAttachments:[{
      view:gpu.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]
    }]});
    pass.setPipeline(pipeline);
    pass.setBindGroup(0,group);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    canvas.getContext('2d').drawImage(surface,0,0);
  }finally{
    const errors=await Promise.all([device.popErrorScope(),device.popErrorScope()]);
    texture?.destroy();buffer?.destroy();gpu.unconfigure();surface.width=0;
    if(errors.some(Boolean)||!balanceDevice)throw Error('GPU 处理失败');
  }
}
