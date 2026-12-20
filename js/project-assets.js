// Project v3. Indices always refer to the manifest's frame order.
function packSampleShape(f){
  const scale=Math.min(1,Math.sqrt(78000/(f.w*f.h)));
  return {id:f.id,itemIds:f.itemIds,w:Math.max(1,Math.floor(f.w*scale)),h:Math.max(1,Math.floor(f.h*scale))};
}
const packKinds=['precise','quick','rgb'];
function packModes(f){
  const small=packSampleShape(f);
  const modes=[['display',f,false],['precise',f,true]];
  if(f.w!==small.w||f.h!==small.h)modes.push(['analysis',small,true]);
  return modes;
}
async function estimatePackSizes(list,level,withAI,active){
  const balance=balanceSnapshot(list);
  const sizes={tables:0,samples:0,masks:0,ai:0};
  for(const r of balance) sizes.tables+=r.tables.length*1024;
  let sampled=0,covered=0,versions=0,masksEstimated=false;
  const g=current?.grid;
  if(level!=='light'){
    const keyed=[],keys=[];
    for(let i=0;i<list.length;i++) if(list[i].key){keyed.push(i);keys.push(sampleRecordKey(list[i]));}
    const rows=await dbGetMany('cache',keys).catch(()=>[]);
    if(!active()) throw Error('已停止统计');
    for(const rec of rows){
      if(!rec) continue;
      let hit=false;
      for(const kind of packKinds) if(rec[kind]){sizes.samples+=rec[kind].byteLength;hit=true;}
      if(hit) sampled++;
    }
  }
  if(level==='full'&&g){
    const keyedIdx=[],importKeys=[];
    for(let i=0;i<list.length;i++){
      if(list[i].key&&list[i].itemIds?.length){
        keyedIdx.push(i);
        importKeys.push(JSON.stringify(['import-mask-v1',list[i].key]));
      }
    }
    const importRows=await dbGetMany('cache',importKeys).catch(()=>[]);
    if(!active()) throw Error('已停止统计');
    const coveredSet=new Set();
    const sclQueries=[];
    for(let j=0;j<keyedIdx.length;j++){
      const i=keyedIdx[j],f=list[i],records=importRows[j];
      for(const [kind,shape,precise] of packModes(f)){
        const rec=records?.find(r=>r.kind===kind);
        if(rec?.blob){
          sizes.masks+=rec.blob.size;
          coveredSet.add(i);
        }else{
          sclQueries.push({i,f:shape,g,precise});
        }
      }
    }
    if(sclQueries.length){
      const sclBytes=await localFrameMaskMetaMany(sclQueries);
      if(!active()) throw Error('已停止统计');
      for(let k=0;k<sclQueries.length;k++){
        if(sclBytes[k]>0){
          sizes.masks+=Math.ceil(sclBytes[k]*0.25);
          coveredSet.add(sclQueries[k].i);
          masksEstimated=true;
        }
      }
    }
    covered=coveredSet.size;
  }
  if(withAI){
    const aiStat=await AI.estimateSizes(list);
    if(!active()) throw Error('已停止统计');
    sizes.ai=aiStat.bytes;
    versions=aiStat.versions;
  }
  return {balance,sizes,sampled,covered,versions,level,withAI,masksEstimated};
}
async function packAssets(list,level,withAI,active,progress){
  const data=[],groups=[],sizes={samples:0,masks:0,ai:0,tables:0};
  const seen=new Map();
  let expanded=0;
  let covered=0,sampled=0,versions=0;
  function add(blob,type,png=false){
    const name='data/'+data.length+(png?'.png':'.bin');
    const item={name};
    data.push({item,blob});
    sizes[type]+=blob.size;
    return item;
  }
  const balance=balanceSnapshot(list).map(r=>({...r,tables:r.tables.map(([i,table])=>
    [i,add(new Blob([table]),'tables')])}));
  const g=current?.grid;
  let sampleMap=null,importMaskMap=null;
  if(level!=='light'){
    const idx=[],keys=[];
    for(let i=0;i<list.length;i++) if(list[i].key){idx.push(i);keys.push(sampleRecordKey(list[i]));}
    const rows=await dbGetMany('cache',keys).catch(()=>[]);
    sampleMap=new Map();
    for(let j=0;j<idx.length;j++) sampleMap.set(list[idx[j]],rows[j]||{});
  }
  if(level==='full'&&g){
    const idx=[],keys=[];
    for(let i=0;i<list.length;i++) if(list[i].key&&list[i].itemIds?.length){idx.push(i);keys.push(JSON.stringify(['import-mask-v1',list[i].key]));}
    const rows=await dbGetMany('cache',keys).catch(()=>[]);
    importMaskMap=new Map();
    for(let j=0;j<idx.length;j++) importMaskMap.set(list[idx[j]],rows[j]||null);
  }
  for(const [i,f] of list.entries()){
    if(!active())throw Error('已停止整理');
    progress(i);
    const entry={i,samples:[],masks:[]};
    if(level!=='light'){
      const samples=sampleMap?.get(f) ?? await frameSamples(f);
      for(const kind of packKinds)if(samples[kind]){
        expanded+=samples[kind].byteLength;
        entry.samples.push({kind,file:add(new Blob([samples[kind]]),'samples')});
      }
      if(entry.samples.length)sampled++;
    }
    if(level==='full'&&g&&f.itemIds?.length){
      const importedRecords=importMaskMap?.get(f) ?? null;
      for(const [kind,shape,precise] of packModes(f)){
        const mask=await projectMask(f,shape,g,precise,importedRecords);
        if(!mask)continue;
        expanded+=mask.byteLength;
        const {out:compressed,sha256:id}=await archiveWorker.zlib(mask,{level:3,needHash:true});
        if(!seen.has(id)){
          seen.set(id,add(new Blob([compressed]),'masks'));
        }
        entry.masks.push({kind,w:shape.w,h:shape.h,source:isLand(f)?'QA_PIXEL':'SCL',
          spacingX:g.w/shape.w,spacingY:g.h/shape.h,file:seen.get(id)});
      }
      if(entry.masks.length)covered++;
    }
    if(withAI){
      const group=await AI.archiveGroup(f);
      if(group?.items.length){
        const items=group.items.map(v=>{
          const item={roi:v.roi,hash:v.hash,time:v.time};
          for(const key of ['blob','native','preview','thumb'])if(v[key])item[key]=add(v[key],'ai',true);
          return item;
        });
        versions+=items.length;
        entry.ai={selected:group.selected,items};
      }
    }
    if(expanded>4*1024**3)throw Error("采样和展开掩膜超过 4 GiB，请降低档位");
    if(entry.ai||entry.samples.length||entry.masks.length)groups.push(entry);
  }
  return {data,groups,balance,sizes,covered,sampled,versions,level,withAI};
}
function packOptions(){
  const level=$('packLevel')?.value||'standard';
  return [level,level==='full'||(level==='standard'&&!!$('packAI')?.checked)];
}
function packDescription(a,n){
  return '匀色 '+a.balance.length+' 个模式'+(a.level==='light'?'':' · 采样 '+a.sampled+'/'+n+' 帧')+
    (a.level==='full'?' · 已有掩膜 '+a.covered+'/'+n+' 帧':'')+(a.withAI?' · AI '+a.versions+' 版':'');
}
function packCheck(ok){
  if(!ok)throw Error('项目附加数据无效，未覆盖原项目');
}
async function restorePackAssets(p,list,g,take){
  const valid=i=>Number.isInteger(i)&&i>=0&&i<list.length;
  const bin=async (file,max)=>{
    packCheck(typeof file?.name==='string'&&/^data\/\d+\.bin$/.test(file.name));
    return (await take(file.name,file.sha256,max)).bytes;
  };
  const modes=new Set();
  packCheck(Array.isArray(p.balance)&&p.balance.length<=3&&Array.isArray(p.groups)&&p.groups.length<=list.length);
  for(const r of p.balance){
    packCheck([1,2,3].includes(r.scope)&&!modes.has(r.scope)&&valid(r.ref)&&typeof r.enabled==='boolean'&&
      typeof r.histogram==='boolean'&&[...packKinds,'auto'].includes(r.policy)&&
      Number.isFinite(r.strength)&&r.strength>=0&&r.strength<=1&&Array.isArray(r.tables)&&r.tables.length<=list.length);
    modes.add(r.scope);
    const indices=new Set([r.ref]);
    for(const pair of r.tables){
      packCheck(Array.isArray(pair)&&valid(pair[0])&&!indices.has(pair[0]));
      indices.add(pair[0]);
      const bytes=await bin(pair[1],1024);
      packCheck(bytes.byteLength===1024);
      const lut=new Float32Array(bytes.buffer,bytes.byteOffset,256);
      packCheck(lut.length===256&&lut.every(v=>Number.isFinite(v)&&Math.abs(v)<=18));
      pair[1]=lut;
    }
  }
  const groups=new Map(),masks=new Map();
  let expanded=0;
  for(const record of p.groups){
    const i=record.i,f=list[i];
    packCheck(valid(i)&&!groups.has(f)&&Array.isArray(record.samples)&&record.samples.length<=3&&
      Array.isArray(record.masks)&&record.masks.length<=3);
    const entry={samples:{},masks:[]},small=packSampleShape(f);
    for(const {kind,file} of record.samples){
      packCheck(packKinds.includes(kind)&&!entry.samples[kind]);
      const n=small.w*small.h*4;
      expanded+=n;
      packCheck(expanded<=4*1024**3);
      const bytes=await bin(file,n);
      packCheck(bytes.length===n);
      entry.samples[kind]=bytes;
    }
    for(const m of record.masks){
      const mode=packModes(f).find(([kind])=>kind===m.kind);
      packCheck(g&&mode&&f.itemIds?.length&&m.w===mode[1].w&&m.h===mode[1].h&&
        m.source===(isLand(f)?'QA_PIXEL':'SCL')&&!entry.masks.some(a=>a.kind===m.kind));
      const size=m.w*m.h;
      expanded+=size;
      packCheck(size<=32*1024**2&&expanded<=4*1024**3);
      let cached=masks.get(m.file.name);
      if(!cached){
        const bytes=await bin(m.file,Math.ceil(size*1.1)+1024);
        const decoded=await archiveWorker.unzlib(bytes,size+1);
        packCheck(decoded.length===size&&decoded.every(v=>v<=11));
        cached={blob:new Blob([bytes]),size,sha:m.file.sha256};
        masks.set(m.file.name,cached);
      }
      packCheck(cached.size===size&&cached.sha===m.file.sha256);
      entry.masks.push({kind:m.kind,blob:cached.blob});
    }
    if(record.ai)entry.ai=await readPackAI(record.ai,f,g,take);
    groups.set(f,entry);
  }
  return groups;
}

async function readPackAI(group,f,g,take){
  packCheck(g&&(isLand(f)||/^S2[A-Z]_MSIL2A_/.test(f.id))&&Array.isArray(group.items)&&group.items.length);
  const items=[],ids=new Set();
  for(const item of group.items){
    const {roi:r,hash,time}=item;
    packCheck(typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash)&&Number.isFinite(time)&&
      [r.l,r.t,r.w,r.h].every(Number.isFinite)&&r.w>0&&r.h>0&&r.l>=g.l&&r.t<=g.t&&
      r.l+r.w<=g.l+g.w+.001&&r.t-r.h>=g.t-g.h-.001);
    const roi={l:r.l,t:r.t,w:r.w,h:r.h,step:r.step??10,scale:r.scale??4};
    if(r.inputSide===160)roi.inputSide=160;
    packCheck(isLand(f)?[15,30].includes(roi.step)&&roi.scale===3:roi.step===10&&roi.scale===4);
    const id=AI.versionKey(roi,hash);
    packCheck(!ids.has(id));
    ids.add(id);
    const v={roi,hash,time,id,full:r.w===g.w&&r.h===g.h,
      box:[(r.l-g.l)/g.w,(g.t-r.t)/g.h,r.w/g.w,r.h/g.h]};
    const dims=hdBudget(roi);
    for(const k of ['blob','native','preview','thumb']){
      if(!item[k]&&(k==='preview'||k==='thumb'))continue;
      const file=item[k];
      packCheck(typeof file?.name==='string'&&/^data\/\d+\.png$/.test(file.name));
      const {bytes,blob}=await take(file.name,file.sha256);
      packCheck(frameExtension(bytes)==='png'&&bytes.length>=33);
      const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),w=view.getUint32(16),h=view.getUint32(20);
      packCheck(w&&h&&w<=16384&&h<=16384);
      if(k==='blob')packCheck(w===dims.width&&h===dims.height);
      if(k==='native')packCheck(w===dims.w&&h===dims.h);
      if(k==='preview'||k==='thumb')packCheck(Math.max(w,h)<=2048);
      v[k]=blob.slice(0,blob.size,'image/png');
    }
    items.push(v);
  }
  packCheck(['original','locals'].includes(group.selected)||ids.has(group.selected));
  return {version:2,items,selected:group.selected};
}
function savePackExtras(cache,project,g,f,entry){
  if(!entry)return;
  if(Object.keys(entry.samples).length)cache.put(entry.samples,sampleRecordKey(f));
  if(entry.masks.length)cache.put(entry.masks,JSON.stringify(['import-mask-v1',f.key]));
  if(entry.ai){
    const v2Key=JSON.stringify(['ai-v2',project,f.key,f.id,g.epsg,g.l,g.t,g.w,g.h]);
    const metaItems=entry.ai.items.map(v=>{
      cache.put({blob:v.blob,native:v.native,preview:v.preview||null},JSON.stringify(['ai-blob-v2',v2Key,v.id]));
      return {
        id:v.id,roi:v.roi,hash:v.hash,time:v.time,box:v.box,full:v.full,thumb:v.thumb||null,
        sizes:{blob:v.blob?.size||0,native:v.native?.size||0,preview:v.preview?.size||0,thumb:v.thumb?.size||0}
      };
    });
    cache.put({version:2,selected:entry.ai.selected,items:metaItems},v2Key);
  }
}
function remapBalances(records,from,to){
  const index=new Map(to.map((f,i)=>[f.key,i]));
  const map=i=>index.get(from[i]?.key);
  return (records||[]).map(r=>({...r,ref:map(r.ref),
    tables:r.tables.map(([i,t])=>[map(i),t]).filter(([i])=>i!==undefined)}))
    .filter(r=>r.ref!==undefined&&r.tables.length);
}

async function projectMask(f,shape,g,precise,cachedRecords){
  if(f.key){
    const records=cachedRecords!==undefined?cachedRecords:await db('cache',JSON.stringify(['import-mask-v1',f.key])).catch(()=>null);
    const kind=precise?(shape.w===f.w&&shape.h===f.h?'precise':'analysis'):'display';
    const record=records?.find(r=>r.kind===kind);
    if(record){
      const bytes=new Uint8Array(await record.blob.arrayBuffer());
      const data=await archiveWorker.unzlib(bytes,shape.w*shape.h+1);
      packCheck(data.length===shape.w*shape.h);
      return data;
    }
  }
  return localFrameMask(shape,g,precise);
}
