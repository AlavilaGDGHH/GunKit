'use strict';

// DDS_HEADER and DDS_HEADER_DXT10 as read by fnv-dds. Source images use RGBA byte order.
const ddsTypes = {
  bc1: { fourcc:'DXT1', block:8 }, bc2: { fourcc:'DXT3', block:16 }, bc3: { fourcc:'DXT5', block:16 },
  bc4: { fourcc:'BC4U', block:8 }, bc4s: { fourcc:'BC4S', block:8 },
  bc5: { fourcc:'ATI2', block:16 }, bc5s: { fourcc:'BC5S', block:16 },
  bc7: { fourcc:'DX10', block:16, dxgi:98 }, rgba8: { pixel:4 }, rgb8: { pixel:3 },
};

function ddsLevelSize(width,height,type) {
  return type.pixel ? width*height*type.pixel : Math.ceil(width/4)*Math.ceil(height/4)*type.block;
}

function inspectWorkbenchDds(bytes,size) {
  const d=view(bytes), get=(p)=>d.getUint32(p,true);
  requireValue(bytes.length >= 128 && signature(bytes,0)==='DDS ' && get(4)===124 && get(76)===32,'Invalid DDS header.');
  const width=get(16), height=get(12), mipmaps=get(28)||1;
  const maxMips=1+Math.floor(Math.log2(Math.max(width,height)));
  requireValue(width>0 && height>0 && width<=16384 && height<=16384 && mipmaps<=maxMips && !(get(112)&0x200000),'Unsupported DDS dimensions, volume or mip chain.');
  const code=get(80)&4 ? signature(bytes,84) : '';
  let format, offset=128, srgb=false, cube=Boolean(get(112)&0x200);
  if (code==='DX10') {
    requireValue(bytes.length>=148 && get(132)===3 && get(140)===1,'Use a single 2D DDS texture or cubemap.');
    const dxgi=get(128);
    format=({28:'rgba8',29:'rgba8',71:'bc1',72:'bc1',74:'bc2',75:'bc2',77:'bc3',78:'bc3',80:'bc4',81:'bc4s',83:'bc5',84:'bc5s',87:'rgba8',88:'rgba8',91:'rgba8',93:'rgba8',98:'bc7',99:'bc7'})[dxgi];
    srgb=[29,72,75,78,91,93,99].includes(dxgi);
    cube=Boolean(get(136)&4);
    offset=148;
  } else if (code) {
    format=({DXT1:'bc1',DXT3:'bc2',DXT5:'bc3',ATI1:'bc4',BC4U:'bc4',BC4S:'bc4s',ATI2:'bc5',BC5U:'bc5',BC5S:'bc5s'})[code];
  } else if (get(80)&0x40) {
    format=({24:'rgb8',32:'rgba8'})[get(88)];
  }
  requireValue(format,'Unsupported DDS format. Use PNG, JPEG or WebP as a conversion source.');
  if (cube) requireValue(width===height && (code==='DX10' || (get(112)&0xfc00)===0xfc00),'The DDS cubemap must contain all six square faces.');
  let payload=0;
  for (let i=0;i<mipmaps;i++) payload+=ddsLevelSize(Math.max(1,width>>i),Math.max(1,height>>i),ddsTypes[format]);
  requireValue(size===offset+payload*(cube?6:1),'DDS data length does not match its header and mip chain.');
  return { width,height,mipmaps,maxMips,cube,format,srgb };
}

const ddsClamp = (v) => Math.max(0,Math.min(255,Math.round(v)));
// Keep an unquantized sRGB lookup for colour mips only.
const ddsGamma = Array.from({length:256}, (_,i) => { const x=i/255; return x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4; });

function textureMip({width,height,pixels},role) {
  const w=Math.max(1,width>>1), h=Math.max(1,height>>1), data=new Uint8Array(w*h*4);
  const color=role==='color', normal=role==='normal';
  for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
    const x0=Math.floor(x*width/w), x1=Math.floor((x+1)*width/w);
    const y0=Math.floor(y*height/h), y1=Math.floor((y+1)*height/h);
    let r=0,g=0,b=0,a=0;
    for (let sy=y0;sy<y1;sy++) for (let sx=x0;sx<x1;sx++) {
      const i=(sy*width+sx)*4;
      r+=color?ddsGamma[pixels[i]]:pixels[i];
      g+=color?ddsGamma[pixels[i+1]]:pixels[i+1];
      b+=color?ddsGamma[pixels[i+2]]:pixels[i+2];
      a+=pixels[i+3];
    }
    const count=(x1-x0)*(y1-y0), p=(y*w+x)*4;
    if (normal) {
      const n=[r,g,b].map(v=>2*v/(255*count)-1);
      const m=Math.hypot(...n);
      const values=m>0.01?n.map(v=>(v/m+1)*127.5):[128,128,255];
      [data[p],data[p+1],data[p+2]]=values.map(ddsClamp);
    } else if (color) {
      const srgb=(v)=>{ const f=v/count; return ddsClamp((f<=0.0031308?12.92*f:1.055*f**(1/2.4)-0.055)*255); };
      data[p]=srgb(r); data[p+1]=srgb(g); data[p+2]=srgb(b);
    } else {
      data[p]=ddsClamp(r/count); data[p+1]=ddsClamp(g/count); data[p+2]=ddsClamp(b/count);
    }
    data[p+3]=ddsClamp(a/count);
  }
  return { width:w,height:h,pixels:data };
}

function ddsAlphaBlock(dst,at,block,channel) {
  let min=255,max=0;
  for (let i=channel;i<64;i+=4) { min=Math.min(min,block[i]); max=Math.max(max,block[i]); }
  dst[at]=max; dst[at+1]=min;
  if (min===max) return;
  // BC4 and BC3 alpha share two endpoints and sixteen little-endian 3-bit indices.
  let word=0,bits=0,out=at+2;
  for (let i=channel;i<64;i+=4) {
    const rank=Math.max(0,Math.min(7,Math.round((max-block[i])*7/(max-min))));
    const selector=rank===0?0:rank===7?1:rank+1;
    word|=selector<<bits; bits+=3;
    if (bits>=8) { dst[out++]=word&255; word>>>=8; bits-=8; }
  }
}

function ddsColorEndpoints(block) {
  // Use the two actual texels furthest apart along the block's dominant colour axis.
  let r=0,g=0,b=0;
  for (let i=0;i<64;i+=4) { r+=block[i]; g+=block[i+1]; b+=block[i+2]; }
  r/=16; g/=16; b/=16;
  let xx=0,xy=0,xz=0,yy=0,yz=0,zz=0;
  for (let i=0;i<64;i+=4) {
    const x=block[i]-r,y=block[i+1]-g,z=block[i+2]-b;
    xx+=x*x;xy+=x*y;xz+=x*z;yy+=y*y;yz+=y*z;zz+=z*z;
  }
  let x=xx>=yy&&xx>=zz?1:0,y=yy>xx&&yy>=zz?1:0,z=zz>xx&&zz>yy?1:0;
  for (let i=0;i<3;i++) {
    const a=xx*x+xy*y+xz*z,c=xy*x+yy*y+yz*z,d=xz*x+yz*y+zz*z;
    const norm=Math.max(1,Math.abs(a),Math.abs(c),Math.abs(d));
    x=a/norm; y=c/norm; z=d/norm;
  }
  let lo=Infinity,hi=-Infinity,low=0,high=0;
  for (let i=0;i<64;i+=4) {
    const p=block[i]*x+block[i+1]*y+block[i+2]*z;
    if (p<lo) { lo=p;low=i; }
    if (p>hi) { hi=p;high=i; }
  }
  return [low,high];
}

function ddsColorBlock(dst,at,block) {
  const to565=(i)=>(Math.round(block[i]*31/255)<<11)|(Math.round(block[i+1]*63/255)<<5)|Math.round(block[i+2]*31/255);
  const from565=(p)=>[((p>>11)*255/31),((p>>5&63)*255/63),((p&31)*255/31)];
  let [lo,hi]=ddsColorEndpoints(block).map(to565);
  if (lo>hi) [lo,hi]=[hi,lo];
  // BC3's colour half always uses the four-colour palette, irrespective of order.
  const a=from565(hi),b=from565(lo);
  const palette=[a,b,a.map((v,i)=>(2*v+b[i])/3),a.map((v,i)=>(v+2*b[i])/3)];
  dst[at]=hi&255; dst[at+1]=hi>>8; dst[at+2]=lo&255; dst[at+3]=lo>>8;
  for (let i=0;i<16;i++) {
    let best=0,delta=Infinity;
    const p=i*4;
    for (let j=0;j<4;j++) {
      const c=palette[j], distance=(block[p]-c[0])**2+(block[p+1]-c[1])**2+(block[p+2]-c[2])**2;
      if (distance<delta) { delta=distance;best=j; }
    }
    dst[at+4+(i>>2)]|=best<<((i&3)*2);
  }
}

// BC7 mode 6 is a single opaque RGBA subset, with 7-bit endpoints and 4-bit weights.
// The anchor (texel zero) omits its high index bit, so swap endpoint order when needed.
const bc7Weights=[0,4,9,13,17,21,26,30,34,38,43,47,51,55,60,64];
function ddsOrmBc7Block(dst,at,block) {
  let [ix,jx]=ddsColorEndpoints(block);
  let a=[block[ix]|1,block[ix+1]|1,block[ix+2]|1], b=[block[jx]|1,block[jx+1]|1,block[jx+2]|1];
  const indices=new Uint8Array(16);
  const base=b.map((v,i)=>v-a[i]);
  const norm=base[0]**2+base[1]**2+base[2]**2;
  if (norm) for (let i=0;i<16;i++) {
    const p=i*4;
    const dot=(block[p]-a[0])*base[0]+(block[p+1]-a[1])*base[1]+(block[p+2]-a[2])*base[2];
    const rank=Math.max(0,Math.min(15,Math.round(dot*15/norm)));
    let best=rank,error=Infinity;
    for (let j=Math.max(0,rank-1);j<=Math.min(15,rank+1);j++) {
      const w=bc7Weights[j]/64;
      const d=(block[p]-a[0]-base[0]*w)**2+(block[p+1]-a[1]-base[1]*w)**2+(block[p+2]-a[2]-base[2]*w)**2;
      if (d<error) { best=j;error=d; }
    }
    indices[i]=best;
  }
  if (indices[0]>=8) { [a,b]=[b,a]; for (let i=0;i<16;i++) indices[i]=15-indices[i]; }
  let bits=0,word=0,out=at;
  const put=(value,n)=>{
    word|=value<<bits; bits+=n;
    if (bits>=8) { dst[out++]=word&255; word>>>=8; bits-=8; }
  };
  put(64,7);
  for (let i=0;i<3;i++) { put(a[i]>>1,7); put(b[i]>>1,7); }
  put(127,7);put(127,7);put(1,1);put(1,1);
  for (let i=0;i<16;i++) put(indices[i],i===0?3:4);
}

async function encodeWorkbenchDds(image,format,role) {
  const type=ddsTypes[format], {width,height}=image;
  requireValue(type && ['bc3','bc4','bc5','bc7'].includes(format),'Unsupported conversion format.');
  const mipmaps=1+Math.floor(Math.log2(Math.max(width,height)));
  let size=type.dxgi?148:128;
  for (let i=0;i<mipmaps;i++) size+=ddsLevelSize(Math.max(1,width>>i),Math.max(1,height>>i),type);
  const bytes=new Uint8Array(size), d=view(bytes);
  const put=(p,v)=>d.setUint32(p,v,true);
  bytes.set(encode('DDS ')); put(4,124);put(8,0xA1007);put(12,height);put(16,width);
  put(20,ddsLevelSize(width,height,type));put(28,mipmaps);put(76,32);put(80,4);bytes.set(encode(type.fourcc),84);
  put(108,mipmaps>1?0x401008:0x1000);
  let at=128;
  if (type.dxgi) { put(128,type.dxgi);put(132,3);put(140,1);at=148; }
  const block=new Uint8Array(64);
  let level=image;
  for (let l=0;l<mipmaps;l++) {
    const {width:w,height:h,pixels}=level;
    for (let y=0;y<h;y+=4) {
      for (let x=0;x<w;x+=4) {
        for (let j=0;j<4;j++) for (let i=0;i<4;i++) {
          const p=(Math.min(y+j,h-1)*w+Math.min(x+i,w-1))*4;
          const q=(j*4+i)*4;
          block[q]=pixels[p];block[q+1]=pixels[p+1];block[q+2]=pixels[p+2];block[q+3]=pixels[p+3];
        }
        if (format==='bc7') ddsOrmBc7Block(bytes,at,block);
        if (format==='bc3') { ddsAlphaBlock(bytes,at,block,3);ddsColorBlock(bytes,at+8,block); }
        if (format==='bc4'||format==='bc5') ddsAlphaBlock(bytes,at,block,0);
        if (format==='bc5') ddsAlphaBlock(bytes,at+8,block,1);
        at+=type.block;
      }
      // Large images still let the browser display progress and process input.
      if (y%128===124) await new Promise(resolve=>setTimeout(resolve,0));
    }
    if (l+1<mipmaps) level=textureMip(level,role);
  }
  return new Blob([bytes],{type:'image/vnd-ms.dds'});
}

async function readTextureImage(file) {
  requireValue(file.size>0 && file.size<=80*1024*1024,`${file.name} exceeds the 80 MiB source file limit.`);
  requireValue(/\.(png|jpe?g|webp)$/i.test(file.name),`Use PNG, JPEG or WebP for ${file.name} when packing channels or flipping a normal map.`);
  const bitmap=await createImageBitmap(file,{colorSpaceConversion:'none',premultiplyAlpha:'none'}).catch(()=>null);
  requireValue(bitmap,`Could not decode ${file.name} as an image.`);
  try {
    const {width,height}=bitmap;
    requireValue(width>0 && height>0 && width<=4096 && height<=4096,`${file.name} exceeds 4096 × 4096.`);
    const canvas=document.createElement('canvas');
    canvas.width=width;canvas.height=height;
    const context=canvas.getContext('2d',{willReadFrequently:true});
    requireValue(context,'The browser could not open a texture conversion canvas.');
    context.drawImage(bitmap,0,0);
    return {width,height,pixels:context.getImageData(0,0,width,height).data};
  } finally { bitmap.close(); }
}
