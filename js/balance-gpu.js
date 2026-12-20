// Serial GPU submissions bound transient texture memory even in a large collage.
let balanceDevice, balanceState, balanceQueue=Promise.resolve();
async function makeBalanceGPU(){
  const adapter=await navigator.gpu.requestAdapter();
  if(!adapter)throw Error('无 WebGPU 适配器');
  const device=await adapter.requestDevice();
  const state={
    device,format:navigator.gpu.getPreferredCanvasFormat(),
    surface:document.createElement('canvas'),gpu:null,
    buffer:null,texture:null,group:null,texW:0,texH:0,failed:false,
    cleanup(){
      this.texture?.destroy();this.texture=null;this.group=null;this.texW=this.texH=0;
      this.buffer?.destroy();this.buffer=null;
      try{this.gpu?.unconfigure();}catch{}
      this.surface.width=0;
    }
  };
  device.addEventListener('uncapturederror',()=>{state.failed=true;});
  device.lost.then(()=>{state.cleanup();if(balanceState===state){balanceDevice=null;balanceState=null;}});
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
  state.pipeline=await device.createRenderPipelineAsync({
    layout:'auto',vertex:{module,entryPoint:'vertex'},
    fragment:{module,entryPoint:'color',targets:[{format:state.format}]}
  });
  state.gpu=state.surface.getContext('webgpu');
  if(!state.gpu)throw Error('WebGPU 画布不可用');
  state.buffer=device.createBuffer({size:1024,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
  balanceState=state;
  return state;
}

async function balanceGPU(img,lut,canvas){
  if(!balanceDevice) balanceDevice=makeBalanceGPU().catch(e=>{balanceDevice=null;throw e;});
  const state=await balanceDevice;
  const {device,pipeline,format,surface,gpu,buffer}=state;
  const {width,height}=canvas;
  if(Math.max(width,height)>device.limits.maxTextureDimension2D||width*height>24000000)
    throw Error('图像超过 GPU 处理预算');
  if(state.failed){
    state.cleanup();balanceDevice=null;throw Error('GPU 处理失败');
  }
  if(state.texW!==width||state.texH!==height||!state.texture){
    state.texture?.destroy();
    surface.width=width;surface.height=height;
    gpu.configure({device,format,alphaMode:'premultiplied'});
    state.texture=device.createTexture({size:[width,height],format:'rgba8unorm',
      usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT});
    state.group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
      {binding:0,resource:state.texture.createView()},{binding:1,resource:{buffer}}
    ]});
    state.texW=width;state.texH=height;
  }
  device.queue.copyExternalImageToTexture({source:img},{texture:state.texture},[width,height]);
  device.queue.writeBuffer(buffer,0,lut);
  const encoder=device.createCommandEncoder();
  const pass=encoder.beginRenderPass({colorAttachments:[{
    view:gpu.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]
  }]});
  pass.setPipeline(pipeline);
  pass.setBindGroup(0,state.group);
  pass.draw(3);
  pass.end();
  device.queue.submit([encoder.finish()]);
  canvas.getContext('2d').drawImage(surface,0,0);
  if(state.failed||!balanceDevice){
    state.cleanup();balanceDevice=null;throw Error('GPU 处理失败');
  }
}
