// ZIP32 STORE. Build the archive from Blob parts, read only the directory and one entry at a time.
const packLimit=2**31-1;
const packCRC=Uint32Array.from({length:256},(_,i)=>{
  for(let j=0;j<8;j++)i=i&1?(i>>>1)^0xedb88320:i>>>1;
  return i;
});
async function entryCRC(bytes){
  let crc=-1;
  for(let start=0;start<bytes.length;start+=8388608){
    if(start)await new Promise(resolve=>setTimeout(resolve,0));
    const end=Math.min(bytes.length,start+8388608);
    for(let i=start;i<end;i++)crc=(crc>>>8)^packCRC[(crc^bytes[i])&255];
  }
  return (~crc)>>>0;
}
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
    async add(name,blob){
      if(blob.size>512*1024**2||offset+blob.size>packLimit||++count>60000)
        throw Error('超过归档容量，请减少附加数据或拆分项目');
      const bytes=new Uint8Array(await blob.arrayBuffer()),crc=await entryCRC(bytes);
      const nameBytes=new TextEncoder().encode(name),n=nameBytes.byteLength,len=blob.size;
      content.push(zipFields(30,{4:20,6:0x0800,12:33,26:n},{0:0x04034b50,14:crc,18:len,22:len}),nameBytes,blob);
      directory.push(zipFields(46,{4:20,6:20,8:0x0800,14:33,28:n},{0:0x02014b50,16:crc,20:len,24:len,42:offset}),nameBytes);
      central+=46+n;
      offset+=30+n+len;
      return hash(bytes);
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
  const files=new Map(),decode=new TextDecoder();
  let cursor=0,start=0;
  for(let i=0;i<count;i++){
    const c=cursor,n=table.getUint16(c+28,true),length=table.getUint32(c+20,true);
    check(table.getUint32(c,true)===0x02014b50&&table.getUint16(c+10,true)===0&&
      !(table.getUint16(c+8,true)&9)&&table.getUint32(c+24,true)===length&&length<=512*1024**2&&
      table.getUint32(c+42,true)===start&&n>0&&n<=96);
    const name=decode.decode(new Uint8Array(table.buffer,c+46,n));
    check(/^(project\.json|frames\/(?:\d+\.img|\d{8}(?:_\d+)?\.(?:jpg|png))|data\/\d+\.(?:bin|png))$/.test(name)&&!files.has(name));
    const header=new DataView(await file.slice(start,start+30+n).arrayBuffer());
    check(header.getUint32(0,true)===0x04034b50&&header.getUint16(8,true)===0&&header.getUint16(26,true)===n&&
      header.getUint32(18,true)===length&&header.getUint32(22,true)===length&&
      decode.decode(new Uint8Array(header.buffer,30))===name&&header.getUint32(14,true)===table.getUint32(c+16,true));
    const from=start+30+n+header.getUint16(28,true);
    start=from+length;
    check(start<=offset);
    files.set(name,{blob:file.slice(from,start),crc:table.getUint32(c+16,true)});
    cursor+=46+n+table.getUint16(c+30,true)+table.getUint16(c+32,true);
  }
  check(cursor===size&&start===offset&&files.get('project.json')?.blob.size<=16*1024**2);
  async function take(name,digest,max=512*1024**2){
    const entry=files.get(name);
    check(entry&&entry.blob.size<=max);
    files.delete(name);
    const bytes=new Uint8Array(await entry.blob.arrayBuffer());
    check(await entryCRC(bytes)===entry.crc&&(name==='project.json'||await hash(bytes)===digest));
    return {bytes,blob:entry.blob};
  }
  const p=JSON.parse(decode.decode((await take('project.json')).bytes));
  check([1,2,3].includes(p.schemaVersion)&&Array.isArray(p.frames)&&p.frames.length&&p.frames.length<=2000);
  return {p,take,files};
}
