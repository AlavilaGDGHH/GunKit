'use strict';

function previewBcAlpha(bytes, offset, pixel, signed=false) {
  const endpoint = index => signed ? Math.max(-127, (bytes[index] << 24) >> 24) : bytes[index];
  const a=endpoint(offset), b=endpoint(offset+1);
  const bit=pixel*3;
  const at=offset+2+(bit>>3);
  const window=bytes[at] | (bit%8>5 ? bytes[at+1]<<8 : 0);
  const index=(window>>(bit%8))&7;
  let value;
  if (index<2) value=index ? b : a;
  else if (a>b) value=((8-index)*a+(index-1)*b)/7;
  else if (index<6) value=((6-index)*a+(index-1)*b)/5;
  else value=index===6 ? (signed?-127:0) : (signed?127:255);
  return signed ? (value/127*0.5+0.5)*255 : value;
}

function previewBcColor(data, offset, pixel, allowTransparent) {
  const unpack = word => [(word>>11)*255/31, ((word>>5)&63)*255/63, (word&31)*255/31];
  const a=data.getUint16(offset,true), b=data.getUint16(offset+2,true);
  const index=(data.getUint32(offset+4,true) >>> (pixel*2))&3;
  const first=unpack(a), second=unpack(b);
  if (index===0) return [...first,255];
  if (index===1) return [...second,255];
  if (allowTransparent && a<=b) return index===3 ? [0,0,0,0] : [...first.map((v,i)=>(v+second[i])*0.5),255];
  return [...first.map((v,i)=>(v*(4-index)+second[i]*(index-1))/3),255];
}

function previewBc7Mode6(bytes, offset) {
  if ((bytes[offset]&127)!==64) return null;
  let bit=7;
  const read = count => {
    const index=offset+(bit>>3), shift=bit%8;
    bit+=count;
    return ((bytes[index] | (bytes[index+1]<<8))>>shift)&((1<<count)-1);
  };
  const endpoints=Array.from({length:4},()=>[read(7),read(7)]);
  const pbits=[read(1),read(1)];
  return Array.from({length:16},(_,i)=>{
    const weight=bc7Weights[read(i ? 4 : 3)];
    return endpoints.map(([a,b])=>((64-weight)*(2*a+pbits[0])+weight*(2*b+pbits[1])+32)>>6);
  });
}

function previewDdsPixels(bytes, info) {
  const {width,height,format}=info;
  const data=view(bytes), dx10=signature(bytes,84)==='DX10', start=dx10?148:128;
  const output=new Uint8Array(width*height*4);
  const type=ddsTypes[format];
  if (type.pixel) {
    const bgr=dx10 ? [87,88,91,93].includes(data.getUint32(128,true)) : data.getUint32(92,true)===0x00ff0000;
    const hasAlpha=dx10 ? ![88,93].includes(data.getUint32(128,true)) : data.getUint32(104,true)!==0;
    for (let i=0;i<width*height;i++) {
      const at=start+i*type.pixel;
      output.set([bytes[at+(bgr?2:0)],bytes[at+1],bytes[at+(bgr?0:2)],hasAlpha&&type.pixel===4?bytes[at+3]:255],4*i);
    }
    return output;
  }
  let offset=start;
  for (let y=0;y<height;y+=4) for (let x=0;x<width;x+=4,offset+=type.block) {
    const mode6=format==='bc7' ? previewBc7Mode6(bytes,offset) : null;
    if (format==='bc7' && !mode6) return null;
    for (let row=0;row<4 && y+row<height;row++) for (let column=0;column<4 && x+column<width;column++) {
      const i=row*4+column;
      let rgba;
      if (mode6) rgba=mode6[i];
      else if (format==='bc1') rgba=previewBcColor(data,offset,i,true);
      else if (format==='bc2' || format==='bc3') {
        rgba=previewBcColor(data,offset+8,i,false);
        rgba[3]=format==='bc2' ? ((bytes[offset+(i>>1)]>>(4*(i&1)))&15)*17 : previewBcAlpha(bytes,offset,i);
      } else {
        const r=previewBcAlpha(bytes,offset,i,format.endsWith('s'));
        if (format.startsWith('bc5')) {
          const g=previewBcAlpha(bytes,offset+8,i,format.endsWith('s'));
          const z=Math.sqrt(Math.max(0,1-(r/127.5-1)**2-(g/127.5-1)**2));
          rgba=[r,g,127.5+127.5*z,255];
        } else rgba=[r,r,r,255];
      }
      output.set(rgba,((y+row)*width+x+column)*4);
    }
  }
  return output;
}

function createMaterialPreview(gl, redraw, report) {
  const textures=new Map();
  const fallback=gl.createTexture();
  const bptc=gl.getExtension('EXT_texture_compression_bptc');
  gl.bindTexture(gl.TEXTURE_2D,fallback);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([255,255,255,255]));
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  const maxSize=Math.min(4096,gl.getParameter(gl.MAX_TEXTURE_SIZE));
  async function upload(file, entry) {
    const bytes=new Uint8Array(await file.arrayBuffer());
    const info=inspectWorkbenchDds(bytes,bytes.length);
    if (textures.get(file)!==entry) return;
    const {width,height,format,cube}=info;
    if (cube || width>maxSize || height>maxSize) throw new Error('Preview supports 2D textures up to 4096 pixels per side.');
    const pixels=format==='bc7' && bptc ? null : previewDdsPixels(bytes,info);
    if (!pixels && !bptc) throw new Error('This BC7 texture needs GPU BPTC support for preview.');
    entry.texture=gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,entry.texture);
    if (pixels) gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    else gl.compressedTexImage2D(gl.TEXTURE_2D,0,bptc.COMPRESSED_RGBA_BPTC_UNORM_EXT,width,height,0,bytes.subarray(148,148+ddsLevelSize(width,height,ddsTypes.bc7)));
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    if (gl.getError()!==gl.NO_ERROR) {
      gl.deleteTexture(entry.texture);
      entry.texture=null;
      throw new Error('The graphics driver could not display this texture.');
    }
    redraw();
  }
  return {
    prepare(groups) {
      const used=new Set(groups.flat().filter(Boolean));
      for (const [file,entry] of textures) if (!used.has(file)) {
        if (entry.texture) gl.deleteTexture(entry.texture);
        textures.delete(file);
      }
      for (const file of used) if (!textures.has(file)) {
        const entry={texture:null};
        textures.set(file,entry);
        upload(file,entry).catch(error=>{
          if (textures.get(file)===entry) report(`Material preview: ${error.message}`);
        });
      }
    },
    bind(files) {
      return [0,1,2,3].map(i=>{
        const entry=textures.get(files?.[i]);
        gl.activeTexture(gl.TEXTURE0+i);
        gl.bindTexture(gl.TEXTURE_2D,entry?.texture ?? fallback);
        return Number(Boolean(entry?.texture));
      });
    },
  };
}

function rigMaterialFiles(material) {
  if (!material) return [];
  const paths=textureMaterialPaths(material.path);
  const files=new Map(material.entries.map(({path,file})=>[path,file]));
  return [files.get(paths.diffuse),files.get(paths.pbrNormal) ?? files.get(paths.normal),files.get(paths.orm),files.get(paths.glow)];
}
