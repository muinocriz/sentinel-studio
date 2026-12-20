// OAuth public clients only. No credentials in project data, URLs or persistent storage.
const setupCDSE=(()=>{
  const identity='https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/';
  const redirect=new URL('./cdse-callback.html',location.href).href;
  let token='',expires=0,client='';
  const encode=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
  const nonce=()=>encode(crypto.getRandomValues(new Uint8Array(32)));
  function disconnect(){ token='';expires=0; }
  async function authorize(id,signal){
    const popup=window.open('about:blank','_blank','popup,width=640,height=750');
    if(!popup) throw Error('请允许本站弹出官方授权窗口');
    const state=nonce(),verifier=nonce();
    try{
      const challenge=encode(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
      signal.throwIfAborted();
      const code=await new Promise((resolve,reject)=>{
        function receive(event){
          if(event.origin!==location.origin||event.source!==popup||event.data?.kind!=='cdse'||event.data.state!==state) return;
          finish(event.data.code);
        }
        function finish(value){
          clearTimeout(timer);
          window.removeEventListener('message',receive);
          signal.removeEventListener('abort',cancel);
          if(value) resolve(value); else reject(Error('授权未完成，请检查公开客户端权限、回调地址和弹窗'));
        }
        const cancel=()=>finish(null);
        const timer=setTimeout(cancel,180000);
        signal.addEventListener('abort',cancel,{once:true});
        window.addEventListener('message',receive);
        popup.location.replace(identity+'auth?'+new URLSearchParams({
          response_type:'code',client_id:id,redirect_uri:redirect,state,
          code_challenge_method:'S256',code_challenge:challenge,scope:'openid'
        }));
      });
      const response=await fetch(identity+'token',{method:'POST',signal,cache:'no-store',redirect:'error',
        body:new URLSearchParams({grant_type:'authorization_code',client_id:id,
          redirect_uri:redirect,code,code_verifier:verifier})});
      if(!response.ok) throw Error('授权码兑换失败 HTTP '+response.status);
      const auth=await response.json();
      signal.throwIfAborted();
      if(!auth.access_token||!(auth.expires_in>15)) throw Error('未获得有效访问令牌');
      token=auth.access_token; expires=Date.now()+(auth.expires_in-15)*1000;
    }finally{if(!popup.closed) popup.close();}
  }
  async function product(name,signal,status){
    if(!/^S2[A-Z]_MSIL2A_[A-Z0-9_]+\.SAFE$/.test(name)) throw Error('无效产品名');
    if(!token||Date.now()>=expires) throw Error('请先连接或重新授权');
    const filename=name+'.zip';
    const handle=window.showSaveFilePicker?await window.showSaveFilePicker({suggestedName:filename}):null;
    const q=new URLSearchParams({'$filter':"Name eq '"+name+"'",'$top':'2'});
    const list=await fetch('https://catalogue.dataspace.copernicus.eu/odata/v1/Products?'+q,{signal});
    if(!list.ok) throw Error('产品检索失败 HTTP '+list.status);
    const {value}=await list.json();
    if(value.length!==1||value[0].Name!==name||!/^([a-f0-9]{8}-)([a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value[0].Id))
      throw Error('未找到唯一匹配的 CDSE 产品');
    const response=await fetch('https://download.dataspace.copernicus.eu/odata/v1/Products('+value[0].Id+')/$value',
      {signal,headers:{Authorization:'Bearer '+token},cache:'no-store',referrerPolicy:'no-referrer'});
    if(response.status===401) disconnect();
    if(!response.ok||!response.body||/json|html|xml/i.test(response.headers.get('content-type')||''))
      throw Error('下载未完成 HTTP '+response.status+'，请检查授权或使用官网');
    let total=0,header=[];
    const stream=response.body.pipeThrough(new TransformStream({
      transform(chunk,controller){
        if(header.length<4) header.push(...chunk.subarray(0,4-header.length));
        if(header.length===4 && header.join()!=='80,75,3,4') throw Error('响应并非 ZIP 产品');
        total+=chunk.length;
        if(!handle && total>256*1024**2) throw Error('本浏览器无法流式保存大产品，请使用桌面 Chrome 或 Edge');
        status.textContent='接收中 '+(total/1048576).toFixed(1)+' MiB';
        controller.enqueue(chunk);
      },
      flush(){
        if(total<22) throw Error('产品内容不完整');
      }
    }));
    if(handle) await stream.pipeTo(await handle.createWritable(),{signal});
    else download(await new Response(stream).blob(),filename);
    status.textContent=handle?'已保存 '+filename:'已交给浏览器保存 '+filename;
  }
  window.cdsePanReady=()=>!!token&&Date.now()<expires;
  window.cdsePan=async(ids,g,width,height,signal)=>{
    if(!window.cdsePanReady())throw Error('未连接 CDSE');
    const date=ids[0].split('_')[3].replace(/^(....)(..)(..)$/, '$1-$2-$3');
    const response=await fetch('https://sh.dataspace.copernicus.eu/api/v1/process',{
      method:'POST',signal,credentials:'omit',redirect:'error',cache:'no-store',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'image/tiff'},
      body:JSON.stringify({
        input:{bounds:{bbox:[g.l,g.t-g.h,g.l+g.w,g.t],properties:{crs:'http://www.opengis.net/def/crs/EPSG/0/'+g.epsg}},
          data:[{type:'landsat-ot-l1',dataFilter:{timeRange:{from:date+'T00:00:00Z',to:date+'T23:59:59.999Z'}}}]},
        output:{width,height,responses:[{identifier:'default',format:{type:'image/tiff'}}]},
        evalscript:'//VERSION=3\nfunction setup(){return {input:["B08","dataMask"],output:{bands:1,sampleType:"FLOAT32"}}} function evaluatePixel(p){return [p.dataMask?p.B08:0]}'
      })
    });
    if(response.status===401) disconnect();
    if(!response.ok)throw Error('CDSE B8 HTTP '+response.status);
    if(typeof GeoTIFF === "undefined") await ensureGeoTIFF();
    return GeoTIFF.fromArrayBuffer(await response.arrayBuffer());
  };
  return function(){
    const panel=$('cdsePanel');
    panel.addEventListener('input',e=>e.stopPropagation());
    panel.insertAdjacentHTML('beforeend',
      '<p>需要获准的 CDSE 公开客户端、PKCE S256、站点跨域权限及回调地址</p>'+
      '<code style="overflow-wrap:anywhere"></code><label>公开 Client ID<input autocomplete="off" placeholder="不要填写密钥或密码"></label>'+
      '<button>授权连接</button> <button>断开</button>'+
      '<p>授权后可按需请求 Landsat 8/9 同日 B8，消耗服务额度。Sentinel-2 查询目录并勾选过境后选择一个图幅。下载完整 SAFE ZIP，可能超过 1 GB，工坊暂不解析此包。</p>'+
      '<select aria-label="CDSE 产品" style="max-width:100%"></select><button>下载原产品</button><p role="status"></p>');
    panel.querySelector('code').textContent=redirect;
    const input=panel.querySelector('input'), select=panel.querySelector('select'), status=panel.querySelector('[role=status]');
    const [connect,clear,save]=panel.querySelectorAll('button');
    input.value=client;
    const state=()=>status.textContent=token&&Date.now()<expires?'已授权':client?'未连接':'未配置公开客户端';
    state();
    let job;
    function refresh(){
      const names=[...document.querySelectorAll('#hits input:checked')].flatMap(box=>
        results[+box.value]?.tiles.filter(it=>!it.land).map(it=>it.properties['s2:product_uri'])||[]);
      select.replaceChildren(...names.map(name=>new Option(name,name)));
    }
    $('hits').addEventListener('change',refresh);
    $('batch').addEventListener('click',refresh);
    const observer=new MutationObserver(refresh);
    observer.observe($('hits'),{childList:true});
    $('dlg').addEventListener('close',()=>{observer.disconnect();job?.abort();},{once:true});
    async function perform(task){
      const ctrl=job=new AbortController();
      input.disabled=connect.disabled=save.disabled=true;
      status.textContent='等待响应…';
      try{await task(ctrl.signal);}
      catch(e){if(!ctrl.signal.aborted) status.textContent=e.name==='TypeError'?'网络或跨域请求失败，可改用官网导入':e.message;}
      finally{input.disabled=connect.disabled=save.disabled=false;}
    }
    input.oninput=()=>{disconnect();client=input.value.trim();state();};
    connect.onclick=()=>perform(async signal=>{
      if(!client||!isSecureContext) throw Error('请在 HTTPS 页面填写公开 Client ID');
      disconnect();await authorize(client,signal);state();
    });
    clear.onclick=()=>{job?.abort();disconnect();state();};
    save.onclick=()=>perform(signal=>product(select.value,signal,status));
  };
})();
