import {deflateSync} from 'node:zlib';
const crc=bytes=>{let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=c&1?0xedb88320^(c>>>1):c>>>1;}return (c^0xffffffff)>>>0;};
function chunk(type,data){const out=Buffer.alloc(data.length+12);out.writeUInt32BE(data.length);out.write(type,4);data.copy(out,8);out.writeUInt32BE(crc(out.subarray(4,-4)),out.length-4);return out;}
export function fixturePng(width=16,height=12,variant=0){
 const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
 const rows=Buffer.alloc((width*3+1)*height);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=y*(width*3+1)+1+x*3,wall=x%100<3||y%100<3,room=x>width*.15&&x<width*.45&&y>height*.2&&y<height*.6;
  rows[i]=wall?80:room?175:232;rows[i+1]=wall?110:room?205:237;rows[i+2]=wall?145:room?220:242;if(variant)rows[i]=255-rows[i];
 }
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}
export const dataUrl=bytes=>'data:image/png;base64,'+bytes.toString('base64');
