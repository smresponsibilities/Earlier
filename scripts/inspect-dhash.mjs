import { mkdir, writeFile } from 'node:fs/promises';
import { deflateSync, crc32 } from 'node:zlib';
import { computeDHash64, hammingDistance64 } from '../packages/core/src/dhash.ts';

const glyphs = {
  D:['110','101','101','101','110'], R:['110','101','110','101','101'],
  O:['111','101','101','101','111'], P:['110','101','110','100','100'],
  K:['101','101','110','101','101'], E:['111','100','110','100','111'],
  0:['111','101','101','101','111'], 1:['010','110','010','010','111'],
  2:['111','001','111','100','111'], 3:['111','001','111','001','111'],
  4:['101','101','111','001','001'], 5:['111','100','111','001','111'],
  6:['111','100','111','101','111'], 7:['111','001','010','010','010'],
  8:['111','101','111','101','111'], 9:['111','101','111','001','111'],
  ' ':['000','000','000','000','000'],
};
const w=90,h=80,W=230,H=300;
const rows = Buffer.alloc((W*3+1)*H);
const pixel=(x,y,r,g,b)=> {
  const i=y*(W*3+1)+1+x*3;
  rows[i]=r;rows[i+1]=g;rows[i+2]=b;
};
const page=(x,y)=>Math.floor((x+y)/10)%2 * 200;
function frame(fn) {
  const rgba=new Uint8ClampedArray(w*h*4);
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
    const i=(y*w+x)*4;
    rgba.fill(fn(x,y),i,i+3);rgba[i+3]=255;
  }
  return rgba;
}
function paint(buffer,x0,y0) {
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
    const v=buffer[(y*w+x)*4];pixel(x0+x,y0+y,v,v,v);
  }
}
function label(msg,x0,y0) {
  for(const [i,letter] of [...msg].entries()) {
    for(const [row,line] of glyphs[letter].entries()) {
      for(const [col,v] of [...line].entries()) if(v==='1') {
        for(let dy=0;dy<2;dy++) for(let dx=0;dx<2;dx++) pixel(x0+i*8+col*2+dx,y0+row*2+dy,225,240,255);
      }
    }
  }
}
const base=frame(page), orig=computeDHash64(base,w,h);
for(const [i,other] of [base,frame((x,y)=>x===5&&y===5?255:page(x,y)),frame((x,y)=>page(x,y+32))].entries()) {
  const d=hammingDistance64(orig,computeDHash64(other,w,h));
  const y=i*100+4;
  paint(base,10,y);paint(other,116,y);label(`${d<=4?'DROP':'KEEP'} ${d}`,10,y+83);
}
function chunk(tag,data) {
  const type=Buffer.from(tag);
  const meta=Buffer.alloc(4), checksum=Buffer.alloc(4);
  meta.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(Buffer.concat([type,data])));
  return Buffer.concat([meta,type,data,checksum]);
}
const header=Buffer.alloc(13);
header.writeUInt32BE(W,0);header.writeUInt32BE(H,4);header[8]=8;header[9]=2;
const dst=new URL('../tests/artifacts/',import.meta.url);
await mkdir(dst,{recursive:true});
await writeFile(new URL('dhash-sheet.png',dst),Buffer.concat([
  Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
  chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0)),
]));
