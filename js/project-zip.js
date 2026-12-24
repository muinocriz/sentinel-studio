// ZIP32 STORE. Build the archive from Blob parts, read only the directory and one entry at a time.
const packLimit=2**31-1;
const packCRCTables=(()=>{
  const t=Array.from({length:8},()=>new Uint32Array(256));
  for(let i=0;i<256;i++){
    let c=i;
    for(let j=0;j<8;j++)c=c&1?(c>>>1)^0xedb88320:c>>>1;
    t[0][i]=c>>>0;
  }
  for(let i=0;i<256;i++){
    let c=t[0][i];
    for(let j=1;j<8;j++){c=t[0][c&255]^(c>>>8);t[j][i]=c>>>0;}
  }
  return t;
})();
function crc32Sync(bytes){
  const t0=packCRCTables[0],t1=packCRCTables[1],t2=packCRCTables[2],t3=packCRCTables[3];
  const t4=packCRCTables[4],t5=packCRCTables[5],t6=packCRCTables[6],t7=packCRCTables[7];
  let crc=0xffffffff,i=0;
  const len=bytes.length,end8=len-7;
  while(i<end8){
    crc^=bytes[i]|(bytes[i+1]<<8)|(bytes[i+2]<<16)|(bytes[i+3]<<24);
    crc=t7[crc&255]^t6[(crc>>>8)&255]^t5[(crc>>>16)&255]^t4[(crc>>>24)&255]^
      t3[bytes[i+4]]^t2[bytes[i+5]]^t1[bytes[i+6]]^t0[bytes[i+7]];
    i+=8;
  }
  while(i<len)crc=(crc>>>8)^t0[(crc^bytes[i++])&255];
  return (~crc)>>>0;
}
async function entryCRC(bytes){
  let crc=0xffffffff;
  const t0=packCRCTables[0],t1=packCRCTables[1],t2=packCRCTables[2],t3=packCRCTables[3];
  const t4=packCRCTables[4],t5=packCRCTables[5],t6=packCRCTables[6],t7=packCRCTables[7];
  for(let start=0;start<bytes.length;start+=16777216){
    if(start)await new Promise(resolve=>setTimeout(resolve,0));
    const end=Math.min(bytes.length,start+16777216);
    let i=start;
    const end8=end-7;
    while(i<end8){
      crc^=bytes[i]|(bytes[i+1]<<8)|(bytes[i+2]<<16)|(bytes[i+3]<<24);
      crc=t7[crc&255]^t6[(crc>>>8)&255]^t5[(crc>>>16)&255]^t4[(crc>>>24)&255]^
        t3[bytes[i+4]]^t2[bytes[i+5]]^t1[bytes[i+6]]^t0[bytes[i+7]];
      i+=8;
    }
    while(i<end)crc=(crc>>>8)^t0[(crc^bytes[i++])&255];
  }
  return (~crc)>>>0;
}
const archiveWorker=(()=>{
  let worker=null,seq=0,idleTimer=0,disabled=false;
  const pending=new Map();
  function scheduleIdle(){
    clearTimeout(idleTimer);
    if(!pending.size && worker){
      idleTimer=setTimeout(()=>{
        if(!pending.size && worker){worker.terminate();worker=null;}
      },30000);
    }
  }
  function reset(err){
    clearTimeout(idleTimer);
    if(worker){worker.terminate();worker=null;}
    for(const {reject} of pending.values()) reject(err);
    pending.clear();
  }
  function ensure(){
    if(disabled || typeof Worker==='undefined') return null;
    if(!worker){
      try{
        worker=new Worker('./js/archive-worker.js');
        worker.onmessage=({data})=>{
          const job=pending.get(data.id);
          if(!job)return;
          pending.delete(data.id);
          scheduleIdle();
          if(data.error) job.reject(Error(data.error));
          else job.resolve(data);
        };
        worker.onerror=()=>{disabled=true;reset(Error('归档线程不可用'));};
      }catch{disabled=true;return null;}
    }
    clearTimeout(idleTimer);
    return worker;
  }
  async function call(msg,transfer){
    const w=ensure();
    if(!w) return null;
    const id=++seq;
    return new Promise((resolve,reject)=>{
      pending.set(id,{resolve,reject});
      try{w.postMessage({...msg,id},transfer);}
      catch(err){pending.delete(id);disabled=true;reset(err);resolve(null);}
    });
  }
  return {
    async hashAndCrc(buffer,{byteOffset=0,byteLength=buffer.byteLength-byteOffset,needHash=true,returnBuffer=false}={}){
      const res=await call({op:'hashAndCrc',buffer,byteOffset,byteLength,needHash,returnBuffer},[buffer]);
      if(res) return res;
      const view=new Uint8Array(buffer,byteOffset,byteLength);
      const crc=await entryCRC(view);
      const sha256=needHash?await hash(view):'';
      return {crc,sha256,buffer};
    },
    async zlib(bytes,{level=3,needHash=false}={}){
      const copy=bytes.slice();
      const res=await call({op:'zlib',buffer:copy.buffer,level,needHash},[copy.buffer]);
      if(res) return {out:res.out,sha256:res.sha256};
      if(typeof fflate==='undefined') await ensureFflate();
      const sha256=needHash?await hash(bytes):'';
      return {out:fflate.zlibSync(bytes,{level}),sha256};
    },
    async unzlib(bytes,maxOut=0){
      const copy=bytes.slice();
      const res=await call({op:'unzlib',buffer:copy.buffer,maxOut},[copy.buffer]);
      if(res) return res.out;
      if(typeof fflate==='undefined') await ensureFflate();
      return maxOut>0?fflate.unzlibSync(bytes,{out:new Uint8Array(maxOut)}):fflate.unzlibSync(bytes);
    }
  };
})();
function zipFields(size,shorts,longs){
  const view=new DataView(new ArrayBuffer(size));
  for(const [k,v] of Object.entries(shorts))view.setUint16(+k,v,true);
  for(const [k,v] of Object.entries(longs))view.setUint32(+k,v,true);
  return view.buffer;
}
function projectWriter(){
  const content=[],directory=[];
  let offset=0,count=0,central=0;
  return {
    async add(name,blob,knownBuffer=null){
      if(blob.size>512*1024**2||offset+blob.size>packLimit||++count>60000)
        throw Error('超过归档容量，请减少附加数据或拆分项目');
      const buffer=knownBuffer || await blob.arrayBuffer();
      const {crc,sha256}=await archiveWorker.hashAndCrc(buffer,{needHash:true,returnBuffer:false});
      const nameBytes=new TextEncoder().encode(name),n=nameBytes.byteLength,len=blob.size;
      content.push(zipFields(30,{4:20,6:0x0800,12:33,26:n},{0:0x04034b50,14:crc,18:len,22:len}),nameBytes,blob);
      directory.push(zipFields(46,{4:20,6:20,8:0x0800,14:33,28:n},{0:0x02014b50,16:crc,20:len,24:len,42:offset}),nameBytes);
      central+=46+n;
      offset+=30+n+len;
      return sha256;
    },
    finish(){
      if(offset+central+22>packLimit)throw Error('项目包需小于 2 GiB');
      return new Blob([...content,...directory,zipFields(22,{8:count,10:count},{0:0x06054b50,12:central,16:offset})],
        {type:'application/zip'});
    }
  };
}
async function openProjectZip(file){
  const check=ok=>{if(!ok)throw Error('项目 ZIP 目录、容量或校验无效');};
  check(file.size>=22&&file.size<=packLimit);
  const end=new DataView(await file.slice(-22).arrayBuffer());
  const count=end.getUint16(10,true),size=end.getUint32(12,true),offset=end.getUint32(16,true);
  check(end.getUint32(0,true)===0x06054b50&&end.getUint32(4,true)===0&&end.getUint16(8,true)===count&&
    count>0&&count<=60000&&size<=8*1024**2&&offset+size+22===file.size);
  const table=new DataView(await file.slice(offset,offset+size).arrayBuffer());
  const files=new Map(),ordered=[],decode=new TextDecoder();
  let cursor=0,minNext=0;
  for(let i=0;i<count;i++){
    const c=cursor;
    check(c+46<=size);
    const n=table.getUint16(c+28,true),length=table.getUint32(c+20,true),localOffset=table.getUint32(c+42,true);
    const extraCD=table.getUint16(c+30,true),commentCD=table.getUint16(c+32,true);
    check(table.getUint32(c,true)===0x02014b50&&table.getUint16(c+10,true)===0&&
      !(table.getUint16(c+8,true)&9)&&table.getUint32(c+24,true)===length&&length<=512*1024**2&&
      n>0&&n<=96&&c+46+n+extraCD+commentCD<=size);
    check(i===0?localOffset===0:localOffset>=minNext&&localOffset-minNext<=65535);
    const name=decode.decode(new Uint8Array(table.buffer,c+46,n));
    check(/^(project\.json|frames\/(?:\d+\.img|\d{8}(?:_\d+)?\.(?:jpg|png))|corrected\/(?:compare|collage|timelapse)\/\d{8}(?:_\d+)?\.png|nir\/\d+\.bin|data\/\d+\.(?:bin|png))$/.test(name)&&!files.has(name));
    const endMin=localOffset+30+n+length;
    check(endMin<=offset);
    const entry={name,n,length,localOffset,nextOffset:offset,crc:table.getUint32(c+16,true)};
    if(ordered.length) ordered[ordered.length-1].nextOffset=localOffset;
    ordered.push(entry);
    files.set(name,entry);
    minNext=endMin;
    cursor+=46+n+extraCD+commentCD;
  }
  const last=ordered[ordered.length-1];
  check(cursor===size&&last&&offset-(last.localOffset+30+last.n+last.length)<=65535&&
    files.get('project.json')?.length<=16*1024**2);
  async function take(name,digest,max=512*1024**2){
    const entry=files.get(name);
    check(entry&&entry.length<=max);
    files.delete(name);
    const raw=await file.slice(entry.localOffset,entry.nextOffset).arrayBuffer();
    const expectedExtra=entry.nextOffset-entry.localOffset-30-entry.n-entry.length;
    check(raw.byteLength===entry.nextOffset-entry.localOffset&&expectedExtra>=0&&expectedExtra<=65535);
    const header=new DataView(raw,0,30+entry.n);
    check(header.getUint32(0,true)===0x04034b50&&header.getUint16(8,true)===0&&header.getUint16(26,true)===entry.n&&
      header.getUint16(28,true)===expectedExtra&&header.getUint32(18,true)===entry.length&&
      header.getUint32(22,true)===entry.length&&header.getUint32(14,true)===entry.crc&&
      decode.decode(new Uint8Array(raw,30,entry.n))===name);
    const dataOffset=30+entry.n+expectedExtra;
    const needHash=name!=='project.json';
    const res=await archiveWorker.hashAndCrc(raw,{byteOffset:dataOffset,byteLength:entry.length,needHash,returnBuffer:true});
    check(res.crc===entry.crc&&(!needHash||res.sha256===digest));
    const bytes=new Uint8Array(res.buffer,dataOffset,entry.length);
    return {bytes,blob:file.slice(entry.localOffset+dataOffset,entry.nextOffset)};
  }
  const p=JSON.parse(decode.decode((await take('project.json')).bytes));
  check([1,2,3,4].includes(p.schemaVersion)&&Array.isArray(p.frames)&&p.frames.length&&p.frames.length<=2000);
  return {p,take,files};
}
