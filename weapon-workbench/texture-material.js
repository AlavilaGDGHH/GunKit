'use strict';

const classicTextureSlots = {
  diffuse:{ label:'Diffuse / base color', suffix:'.dds', role:'color' },
  normal:{ label:'Tangent-space normal', suffix:'_n.dds', role:'normal' },
  specular:{ label:'Specular mask', note:'Red channel packed into the classic normal map’s alpha.' },
  glow:{ label:'Glow / emissive', suffix:'_g.dds', role:'color' },
  height:{ label:'Classic height / parallax', suffix:'_p.dds', role:'linear' },
  cube:{ label:'Environment cubemap', suffix:'_e.dds', note:'Existing six-face DDS cubemap.' },
  envMask:{ label:'Environment mask', suffix:'_m.dds', role:'linear' },
};
const authoredTextureSlots = {
  orm:{ label:'Packed ORM', suffix:'_orm.dds', note:'Red occlusion · green roughness · blue metallic.' },
  occlusion:{ label:'Ambient occlusion', note:'Red channel. Defaults to white.' },
  roughness:{ label:'Roughness', note:'Red channel. Defaults to 0.5.' },
  metallic:{ label:'Metallic', note:'Red channel. Defaults to black.' },
  pbrNormal:{ label:'PBR normal override', suffix:'_n.dds', note:'Optional. The engine can reuse the classic normal.' },
  pbrHeight:{ label:'PBR height / parallax', suffix:'_p.dds', note:'Red channel. Brighter is higher.' },
};
const materialSlots = {...classicTextureSlots,...authoredTextureSlots};
const isDdsInput = (file) => /\.dds$/i.test(file.name);
const validGlowIntensity = value => typeof value==='number' && value>=0 && Number.isFinite(Math.fround(value));

function textureMaterialPaths(raw) {
  const diffuse=nifTexturePath(raw).replaceAll('\\','/');
  requireValue(diffuse && !diffuse.toLowerCase().startsWith('textures/pbr/'),'Use the diffuse path of the weapon, such as textures/weapons/my-mod/body.dds.');
  const base=diffuse.slice(0,-4);
  const sidecar=`textures/pbr/${base.slice('textures/'.length)}`;
  const paths={};
  for (const [key,spec] of Object.entries(materialSlots)) {
    if (spec.suffix) {
      paths[key]=key==='diffuse'?diffuse:`${key in authoredTextureSlots?sidecar:base}${spec.suffix}`;
      nifTexturePath(paths[key]);
    }
  }
  return {...paths,settings:`${sidecar}.toml`};
}

function exportTextureMaterials(materials) {
  const entries=[...materials.values()].flatMap(material=>material.entries.map(({path,file})=>[path,file]));
  const paths=new Set(entries.map(([path])=>path.toLowerCase()));
  for (const material of materials.values()) {
    if (!material.nifSlots.pbr) continue;
    const path=textureMaterialPaths(material.path).settings;
    const key=path.toLowerCase();
    if (paths.has(key)) continue;
    entries.push([path,'metal_gain = 1\n']);
    paths.add(key);
  }
  return entries;
}

async function materialDdsSource(file,{cube=false,authored=false,allowed}={}) {
  requireValue(file.size<=80*1024*1024,`${file.name} exceeds the 80 MiB DDS file limit.`);
  const info=inspectWorkbenchDds(new Uint8Array(await file.slice(0,148).arrayBuffer()),file.size);
  requireValue(info.cube===cube,cube?'Choose a six-face DDS cubemap.':`${file.name} is a cubemap. Choose a 2D texture for this slot.`);
  requireValue(!allowed || allowed.includes(info.format),`${file.name} uses a DDS format unsupported for this slot. Convert a PNG, JPEG or WebP source instead.`);
  if (authored) {
    requireValue(info.width%4===0 && info.height%4===0,`${file.name} must have width and height divisible by four for PBR.`);
    requireValue(info.mipmaps===info.maxMips,`${file.name} needs a full DDS mip chain for PBR.`);
    requireValue(!info.srgb,`${file.name} must use a linear DDS format for PBR.`);
  }
  return file;
}

function sameTextureSize(first,other,reason) {
  requireValue(first.width===other.width && first.height===other.height,reason);
}

function preparePackedNormal(image,mask,flip) {
  if (!image) image={width:mask.width,height:mask.height,pixels:new Uint8Array(mask.width*mask.height*4)};
  if (mask) sameTextureSize(image,mask,'Normal and specular inputs must have the same width and height.');
  const p=image.pixels;
  for (let i=0;i<p.length;i+=4) {
    if (mask && p[i]===0 && p[i+1]===0 && p[i+2]===0 && p[i+3]===0) { p[i]=128;p[i+1]=128;p[i+2]=255; }
    if (flip) p[i+1]=255-p[i+1];
    if (mask) p[i+3]=mask.pixels[i];
  }
  return image;
}

function prepareOrm(maps) {
  const {width,height}=maps.find(Boolean);
  const pixels=new Uint8Array(width*height*4);
  for (const map of maps.filter(Boolean)) sameTextureSize({width,height},map,'Separate occlusion, roughness and metallic maps must have the same width and height.');
  for (let i=0;i<pixels.length;i+=4) {
    pixels[i]=maps[0]?.pixels[i]??255;
    pixels[i+1]=maps[1]?.pixels[i]??128;
    pixels[i+2]=maps[2]?.pixels[i]??0;
    pixels[i+3]=255;
  }
  return {width,height,pixels};
}

async function convertTextureMaterial(settings,report=()=>{}) {
  const { path,files,pbr,flip,specularAlpha,glowIntensity=1 }=settings;
  requireValue(!files.glow || validGlowIntensity(glowIntensity),message('texture.glow.invalid-intensity'));
  const paths=textureMaterialPaths(path), entries=[];
  const nifSlots={diffuse:paths.diffuse,normal:'',glow:'',height:'',cube:'',envMask:'',specular:false,pbr:false};
  const read = readTextureImage;
  const put=async (key,image,format,role,options={})=>{
    report(`Converting ${materialSlots[key].label.toLowerCase()}…`);
    let file;
    if (image instanceof Blob && isDdsInput(image)) {
      file=await materialDdsSource(image,options);
    } else {
      requireValue(!options.cube,'Use an existing DDS cubemap with all six faces.');
      const data=image instanceof Blob?await read(image):image;
      if (options.authored) requireValue(data.width%4===0 && data.height%4===0,`${materialSlots[key].label} needs width and height divisible by four for PBR.`);
      file=await encodeWorkbenchDds(data,format,role);
    }
    entries.push({path:paths[key],file});
    if (key in classicTextureSlots) nifSlots[key]=paths[key];
  };
  if (files.envMask) requireValue(files.cube,'Choose an environment cubemap before adding an environment mask.');
  for (const [key,slot] of Object.entries(classicTextureSlots)) {
    if (!files[key] || key==='specular' || key==='normal') continue;
    await put(key,files[key],'bc3',slot.role,{cube:key==='cube'});
  }
  if (nifSlots.glow) nifSlots.glowIntensity=glowIntensity;
  if (files.normal || files.specular) {
    let normal=files.normal;
    if (flip || files.specular) {
      requireValue(!normal || !isDdsInput(normal),'Use PNG, JPEG or WebP normal input to flip green or pack a separate specular mask.');
      normal=preparePackedNormal(normal?await read(normal):null,files.specular?await read(files.specular):null,flip);
    }
    await put('normal',normal,'bc3','normal');
    nifSlots.specular=Boolean(files.specular||specularAlpha);
  }
  if (pbr) {
    const channels=['occlusion','roughness','metallic'];
    const separate=channels.some(key=>files[key]);
    requireValue(!(files.orm && separate),'Choose either packed ORM or separate occlusion, roughness and metallic maps.');
    const orm=files.orm || (separate?prepareOrm(await Promise.all(channels.map(key=>files[key]?read(files[key]):null))):null);
    requireValue(orm||files.pbrHeight,'Add ORM, at least one of its component maps, or a PBR height map.');
    requireValue(!files.pbrNormal||orm,'Add ORM to enable the PBR normal override.');
    if (orm) await put('orm',orm,'bc7','linear',{authored:true,allowed:['bc1','bc3','bc7']});
    if (files.pbrNormal) {
      let normal=files.pbrNormal;
      if (flip) normal=preparePackedNormal(await read(normal),null,true);
      await put('pbrNormal',normal,'bc5','normal',{authored:true,allowed:['bc1','bc3','bc5','bc5s','bc7']});
    }
    if (files.pbrHeight) await put('pbrHeight',files.pbrHeight,'bc4','linear',{authored:true,allowed:['bc1','bc3','bc4']});
    nifSlots.pbr=true;
  }
  requireValue(entries.length,'Choose at least one texture source.');
  return {path:paths.diffuse,entries,nifSlots};
}
