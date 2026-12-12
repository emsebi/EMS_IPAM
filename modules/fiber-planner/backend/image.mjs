// Accept bounded PNG raster data only: never URLs, SVG, HTML or executable assets.
const fail=message=>{throw Object.assign(new Error(message),{status:400});};
const crcTable=Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc(bytes){let n=0xffffffff;for(const b of bytes)n=crcTable[(n^b)&255]^(n>>>8);return (n^0xffffffff)>>>0;}
export function pngBackground(value){
 if(typeof value!=='string'||value.length>2800000||!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value))fail('Choose a PNG image up to 2 MiB');
 const encoded=value.slice(22),bytes=Buffer.from(encoded,'base64');
 if(bytes.length>2*1024*1024||bytes.toString('base64')!==encoded||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')fail('Invalid PNG image');
 let offset=8,width,height,data=false,ended=false,header=false;
 while(offset<bytes.length){
  if(offset+12>bytes.length)fail('Truncated PNG image');
  const length=bytes.readUInt32BE(offset),end=offset+12+length;
  if(end>bytes.length)fail('Truncated PNG image');
  const type=bytes.toString('ascii',offset+4,offset+8),chunk=bytes.subarray(offset+8,end-4);
  if(crc(bytes.subarray(offset+4,end-4))!==bytes.readUInt32BE(end-4))fail('Invalid PNG checksum');
  if(!header){
   if(type!=='IHDR'||length!==13)fail('Invalid PNG header');header=true;width=chunk.readUInt32BE(0);height=chunk.readUInt32BE(4);
   if(!width||!height||width>8192||height>8192||width*height>16000000)fail('PNG dimensions exceed 8192 per side or 16 megapixels');
   const depths={0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]};
   if(!depths[chunk[9]]?.includes(chunk[8])||chunk[10]!==0||chunk[11]!==0||chunk[12]>1)fail('Unsupported PNG format');
  }else if(type==='IHDR')fail('Duplicate PNG header');
  if(type==='IDAT')data=true;
  if(type==='IEND'){if(length||!data||end!==bytes.length)fail('Invalid PNG ending');ended=true;}
  offset=end;
 }
 if(!header||!ended)fail('Incomplete PNG image');
 return {dataUrl:value,width,height};
}
