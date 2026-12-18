import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants, deflateSync } from 'node:zlib';

const root = fileURLToPath(new URL('../../', import.meta.url));
const charcoal = [20, 20, 19], paper = [247, 245, 240], amber = [232, 106, 44];
const caps = {
  E: ['1111','1000','1110','1000','1111'],
  A: ['0110','1001','1111','1001','1001'],
  R: ['1110','1001','1110','1010','1001'],
  L: ['1000','1000','1000','1000','1111'],
  I: ['111','010','010','010','111'],
};
function rectangle(img, x, y, w, h, rgb) {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) {
    const p = 3 * (yy * img.w + xx);
    img.rgb[p] = rgb[0];
    img.rgb[p+1] = rgb[1];
    img.rgb[p+2] = rgb[2];
  }
}
function canvas(w,h,bg) {
  const img = {w,h,rgb: Buffer.alloc(w*h*3)};
  rectangle(img,0,0,w,h,bg);
  return img;
}
function mark(img,x,y,n) {
  rectangle(img,x,y,n,n,charcoal);
  const px = q => Math.floor(q * n / 16);
  const r = (a,b,c,d,col) => rectangle(img,x+px(a),y+px(b),px(c)-px(a),px(d)-px(b),col);
  r(4,3,6,13,paper);
  r(6,3,12,5,paper);
  r(6,7,10,9,paper);
  r(6,11,12,13,paper);
  r(11,7,13,9,amber);
}
function word(img,x,y,s,step) {
  for (const c of s) {
    const rows = caps[c];
    rows.forEach((row,j) => [...row].forEach((pixel,i) => {
      if (pixel === '1') rectangle(img,x+i*step,y+j*step,step,step,charcoal);
    }));
    x += (rows[0].length+1)*step;
  }
}
function crc(b) {
  let c = 0xffffffff;
  for (const v of b) {
    c ^= v;
    for (let i=0; i<8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(tag,b) {
  const payload = Buffer.concat([Buffer.from(tag,'ascii'),b]);
  const framing = Buffer.alloc(8);
  framing.writeUInt32BE(b.length);
  framing.writeUInt32BE(crc(payload),4);
  return Buffer.concat([framing.subarray(0,4),payload,framing.subarray(4)]);
}
function png(img) {
  const hdr = Buffer.alloc(13);
  hdr.writeUInt32BE(img.w); hdr.writeUInt32BE(img.h,4);
  hdr[8]=8; hdr[9]=2;
  const stride = img.w*3;
  const scan = Buffer.alloc(img.h*(stride+1));
  for(let y=0;y<img.h;y++) img.rgb.copy(scan,y*(stride+1)+1,y*stride,(y+1)*stride);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',hdr),
    chunk('IDAT',deflateSync(scan,{ level:9, strategy:constants.Z_FIXED })),chunk('IEND',Buffer.alloc(0))]);
}
const mode = process.argv.slice(2);
if (mode.length && (mode.length !== 1 || mode[0] !== '--check')) throw Error('Usage: node scripts/assets/generate-icons.mjs [--check]');
const outputs = new Map();
for (const n of [16,32,48,128]) {
  const img=canvas(n,n,charcoal); mark(img,0,0,n);
  outputs.set('apps/extension/public/icons/icon-'+n+'.png',png(img));
}
outputs.set('apps/demo-site/public/favicon.svg',Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges">' +
  '<path fill="#141413" d="M0 0h16v16H0z"/><path fill="#F7F5F0" d="M4 3h8v2H6v2h4v2H6v2h6v2H4z"/>' +
  '<path fill="#E86A2C" d="M11 7h2v2h-2z"/></svg>\n'));
const social = canvas(1280,640,paper);
mark(social,128,192,256);
word(social,472,282,'EARLIER',19);
rectangle(social,472,416,636,4,charcoal);
for (const [x,w,col] of [[472,96,amber],[596,44,charcoal],[680,96,charcoal],[816,44,charcoal],[884,224,charcoal]]) rectangle(social,x,436,w,12,col);
outputs.set('apps/demo-site/public/social.png',png(social));
for (const [path,bytes] of outputs) {
  const target=resolve(root,path);
  if (mode.length) {
    if (!readFileSync(target).equals(bytes)) throw Error(path+': differs from generator output');
  } else {
    mkdirSync(dirname(target),{recursive:true});
    writeFileSync(target,bytes);
  }
}
console.log('Verified '+outputs.size+' deterministic Earlier assets.');
