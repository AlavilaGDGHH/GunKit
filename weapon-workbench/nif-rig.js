'use strict';

// Field layouts follow NVForever's schemas/nif/{core,scene}.json for Bethesda 20.2.0.7.
const rigNodeTypes = new Set('NiNode BSFadeNode BSMultiBoundNode NiBillboardNode BSValueNode BSOrderedNode BSRangeNode BSBlastNode BSDamageStage BSDebrisNode BSMasterParticleSystem NiSwitchNode NiLODNode NiSortAdjustNode NiBone'.split(' '));

function nifReader(bytes) {
  const data = view(bytes);
  let at = 0;
  return {
    get offset() { return at; },
    take(n) {
      requireValue(Number.isSafeInteger(n) && n >= 0 && at+n <= bytes.length, 'Truncated or invalid NIF data.');
      const p = at; at += n; return bytes.subarray(p,at);
    },
    seek(n) { this.take(n-at); },
    u8() { return this.take(1)[0]; },
    u16() { const i=at; this.take(2); return data.getUint16(i,true); },
    u32() { const i=at; this.take(4); return data.getUint32(i,true); },
    i32() { const i=at; this.take(4); return data.getInt32(i,true); },
    float() { const i=at; this.take(4); return data.getFloat32(i,true); },
    floats(n) { return Array.from({length:n}, () => this.float()); },
    refs() {
      const n = this.u32();
      requireValue(n <= 65536, 'Too many references in a NIF array.');
      return Array.from({length:n}, () => this.i32());
    },
    string() {
      const size = this.u32();
      requireValue(size <= 65536, 'NIF string exceeds the importer limit.');
      const raw = this.take(size);
      const utf = new TextDecoder('utf-8',{fatal:true});
      try { return utf.decode(raw); } catch { return legacy.decode(raw); }
    },
  };
}

const referenceShapeTypes = new Set(['NiTriShape','NiTriStrips','BSSegmentedTriShape']);

function readNifAvObject(r, bs) {
  const nameIndex=r.i32();
  r.refs(); r.i32();
  const flagsAt=r.offset, flags=bs>26 ? r.u32() : r.u16();
  const translationAt=r.offset, p=r.floats(3), rotation=r.floats(9), s=r.float();
  r.refs();
  const collisionAt=r.offset, collision=r.i32();
  requireValue(s>0 && s<=1e6 && [...p,...rotation].every(v=>Number.isFinite(v) && Math.abs(v)<=1e9),'Reference NIF has an invalid transform.');
  return {nameIndex,flagsAt,flags,translationAt,local:{p,r:rotation,s},collisionAt,collision};
}

function composeRigTransform(parent, local) {
  const world={p:rigApply(parent,local.p),r:rigMat(parent.r,local.r),s:parent.s*local.s};
  requireValue(world.s>=1e-9 && world.s<=1e9 && world.p.every(Number.isFinite),'Reference transform exceeds the supported range.');
  return world;
}

function readReferenceWireframe(bytes, type, transform, budget) {
  const r=nifReader(bytes);
  r.i32();
  const count=r.u16();
  r.u8(); r.u8();
  if (!count || !r.u8()) return null;
  requireValue(count <= budget.vertices, 'Reference preview exceeds its vertex limit.');
  const positions=new Float32Array(count*3);
  for (let i=0;i<count;i++) {
    const p=rigApply(transform,r.floats(3));
    requireValue(p.every(v=>Number.isFinite(v) && Math.abs(v)<=1e10),'Reference geometry contains an invalid position.');
    positions.set(p,i*3);
  }
  const dataFlags=r.u16();
  if (r.u8()) r.take(count*(dataFlags&0x1000 ? 36 : 12));
  r.take(16);
  if (r.u8()) r.take(count*16);
  if (dataFlags&1) r.take(count*8);
  r.take(6);
  const triangleCount=r.u16();
  const edges=new Set();
  let triangles=0;
  const edge=(a,b)=>{
    const min=Math.min(a,b), max=Math.max(a,b);
    edges.add(min*65536+max);
  };
  const triangle=(a,b,c)=>{
    requireValue(a<count && b<count && c<count,'Reference geometry has an invalid triangle index.');
    if (a===b || b===c || c===a) return;
    requireValue(++triangles<=budget.triangles,'Reference preview exceeds its triangle limit.');
    edge(a,b); edge(b,c); edge(c,a);
  };
  if (type==='NiTriShapeData') {
    r.u32();
    if (r.u8()) for (let i=0;i<triangleCount;i++) triangle(r.u16(),r.u16(),r.u16());
  } else if (type==='NiTriStripsData') {
    const lengths=Array.from({length:r.u16()},()=>r.u16());
    if (r.u8()) for (const length of lengths) {
      let a=-1,b=-1;
      for (let i=0;i<length;i++) {
        const c=r.u16();
        if (i>=2) triangle(a,b,c);
        a=b;b=c;
      }
    }
  }
  if (!edges.size) return null;
  const indices=new Uint16Array(edges.size*2);
  let i=0;
  for (const packed of edges) {
    indices[i++]=Math.floor(packed/65536);
    indices[i++]=packed%65536;
  }
  budget.vertices-=count;
  budget.triangles-=triangles;
  return {positions,indices};
}

function emptyRigReference() {
  return [{ name:'WeaponRoot', type:'BSFadeNode', source:0, parent:-1, depth:0, local:rigTransform(), world:rigTransform() }];
}

async function readGamebryoBlocks(file,extension) {
  await validateNetImmerse(file,extension);
  requireValue(file.size <= 32 * 1024 * 1024, 'Choose a Gamebryo file under 32 MiB.');
  const bytes = new Uint8Array(await file.arrayBuffer()), r = nifReader(bytes);
  r.seek(bytes.indexOf(10) + 1);
  r.u32(); r.u8(); r.u32();
  const n = r.u32(), bs = r.u32();
  requireValue(n > 0 && n <= 20000 && (bs >= 14 && bs <= 34), 'Use a New Vegas file with a supported Bethesda header.');
  for (let i=0; i<3; i++) r.take(r.u8());
  const prefix=bytes.subarray(0,r.offset), countOffset=bytes.indexOf(10)+10;
  const ntypes = r.u16();
  requireValue(ntypes > 0 && ntypes <= 2048, 'Invalid NIF block table.');
  const types = Array.from({length:ntypes}, () => r.string());
  const typeIndexes=Array.from({length:n}, () => r.u16());
  const ids=typeIndexes.map(id=>id & 0x7fff);
  const sizes = Array.from({length:n}, () => r.u32());
  const nstrings = r.u32(), longestString=r.u32();
  requireValue(nstrings <= 50000 && ids.every(i => i < types.length), 'Invalid NIF type or string table.');
  const rawStrings=[];
  const strings=Array.from({length:nstrings},()=>{
    const start=r.offset;
    const text=r.string();
    rawStrings.push(bytes.subarray(start,r.offset));
    return text;
  });
  const groupsStart=r.offset;
  r.refs();
  const groups=bytes.subarray(groupsStart,r.offset);
  const blocks=sizes.map(size=>r.take(size));
  const footer=bytes.subarray(r.offset);
  const roots=r.refs().filter(i=>i!==-1);
  requireValue(r.offset===bytes.length,'Invalid Gamebryo block-size table.');
  return {ids,strings,roots,document:{bs,prefix,countOffset,types,typeIndexes,rawStrings,longestString,groups,blocks,footer}};
}

async function importRigReference(file) {
  const {ids,strings,roots,document}=await readGamebryoBlocks(file,'.nif');
  const {bs,types,blocks}=document;
  requireValue(roots.length===1 && rigNodeTypes.has(types[ids[roots[0]]]),'Use a NIF with one supported scene root.');
  const nodes = [], wireframes = [], shapes = new Map();
  const budget = {vertices:400000, triangles:400000};
  let skippedShapes=0, hasCollision=false;
  function addWireframe(id, parent) {
    if (!referenceShapeTypes.has(types[ids[id]])) return;
    try {
      const shape=nifReader(blocks[id]);
      const {nameIndex,flagsAt,flags,local,collision}=readNifAvObject(shape,bs);
      hasCollision ||= collision>=0;
      const dataAt=shape.offset;
      const data=shape.i32(), skin=shape.i32();
      if (flags&1 || data<0) return;
      shapes.set(id,{name:strings[nameIndex] || '',flagsAt,dataAt});
      const type=types[ids[data]];
      if (skin>=0 || (type!=='NiTriShapeData' && type!=='NiTriStripsData')) { skippedShapes++; return; }
      const wireframe=readReferenceWireframe(blocks[data],type,composeRigTransform(nodes[parent].world,local),budget);
      if (wireframe) wireframes.push({...wireframe,source:id,parent});
    } catch {
      skippedShapes++;
    }
  }
  const seen = new Set();
  function visit(id, parent, depth) {
    requireValue(id >= 0 && id < blocks.length && depth <= 64 && !seen.has(id) && nodes.length < 1024, 'Reference node hierarchy is invalid or exceeds 1,024 nodes.');
    seen.add(id);
    const node = nifReader(blocks[id]);
    const {nameIndex,local:authored,translationAt,collisionAt,collision}=readNifAvObject(node,bs);
    hasCollision ||= collision>=0;
    const childrenAt=node.offset, children=node.refs(), childrenEnd=node.offset;
    node.refs();
    // Use the same root-relative frame as the held-weapon pipeline and rig nodes.
    requireValue([0,1,2].every((i) => [0,1,2].every((j) => Math.abs(rigDot(authored.r.slice(i*3,i*3+3),authored.r.slice(j*3,j*3+3)) - Number(i===j)) < 0.02)), 'Reference NIF has a nonorthogonal node rotation.');
    const local = depth === 0 ? rigTransform() : authored;
    const world = composeRigTransform(nodes[parent]?.world ?? rigTransform(),local);
    const index = nodes.length;
    nodes.push({ name:strings[nameIndex] || (depth === 0 ? 'WeaponRoot' : ''), type:types[ids[id]], source:id, parent, depth, local, world, childrenAt, childrenEnd, translationAt, collisionAt });
    for (const child of children) {
      if (child === -1) continue;
      requireValue(child >= 0 && child < blocks.length, 'Invalid NIF node child reference.');
      if (rigNodeTypes.has(types[ids[child]])) visit(child,index,depth+1);
      else addWireframe(child,index);
    }
  }
  visit(roots[0],-1,0);
  return {nodes,wireframes,shapes,skippedShapes,hasCollision,document};
}

class NifWriter {
  constructor() { this.bytes = new Uint8Array(256); this.data = view(this.bytes); this.length = 0; }
  reserve(n) {
    const start = this.length;
    this.length += n;
    if (this.length > this.bytes.length) {
      const larger = new Uint8Array(Math.max(this.length,this.bytes.length*2));
      larger.set(this.bytes); this.bytes = larger; this.data = view(larger);
    }
    return start;
  }
  raw(bytes) { const p=this.reserve(bytes.length); this.bytes.set(bytes,p); }
  u8(v) { const p=this.reserve(1); this.data.setUint8(p,v); }
  u16(v) { const p=this.reserve(2); this.data.setUint16(p,v,true); }
  u32(v) { const p=this.reserve(4); this.data.setUint32(p,v,true); }
  i32(v) { const p=this.reserve(4); this.data.setInt32(p,v,true); }
  float(v) { const p=this.reserve(4); this.data.setFloat32(p,v,true); }
  floats(values) { for (const v of values) this.float(v); }
  refs(values) { this.u32(values.length); for (const v of values) this.i32(v); }
  string(bytes) { this.u32(bytes.length); this.raw(bytes); }
  result() { return this.bytes.subarray(0,this.length); }
}

function nifTexturePath(path) {
  if (!path) return '';
  const segments = path.replaceAll('\\','/').split('/');
  requireValue(segments[0]?.toLowerCase() === 'textures' && segments.length >= 2 && path.length <= 240 && segments.every((s,i) => portableFilename(s, i === segments.length-1 ? '.dds' : '') && !s.endsWith('.')), 'Use a path like textures/weapons/my-weapon/body.dds.');
  return segments.join('\\');
}

function buildRigNif(nodes, meshes, placement) {
  requireValue(meshes.length && meshes.every(g => nodes[g.node]), 'Import a model and assign valid reference nodes.');
  const blocks = [], strings = [], stringIds = new Map();
  const index = (name) => {
    if (!name) return -1;
    if (!stringIds.has(name)) { stringIds.set(name,strings.length); strings.push(encode(name)); }
    return stringIds.get(name);
  };
  const block = (type) => {
    const w = new NifWriter(), id = blocks.length;
    blocks.push({type,w});
    return {w,id};
  };
  const {object,avObject}=rigObjectWriters(index);
  const nodeBlocks = nodes.map((node,i) => ({ ...block(i===0 ? 'BSFadeNode' : 'NiNode'), children:[], count:0 }));
  nodes.forEach((node,i) => { if (i) nodeBlocks[node.parent].children.push(i); });
  for (const mesh of meshes) {
    const parent = nodes[mesh.node], out = nodeBlocks[mesh.node];
    const fallback=`${parent.name || 'Part'}:${out.count++}`;
    const name=mesh.name || fallback;
    out.children.push(writeRigShape(mesh,parent,placement,name,{block,object,avObject}));
  }
  nodes.forEach((node,i) => {
    const {w,children} = nodeBlocks[i];
    avObject(w,node.name,node.local,[],0x0008000e);
    w.refs(children); w.refs([]);
  });

  const header = new NifWriter(), footer = new NifWriter();
  const types = [...new Set(blocks.map(b => b.type))];
  header.raw(encode('Gamebryo File Format, Version 20.2.0.7\n'));
  header.u32(0x14020007); header.u8(1); header.u32(11); header.u32(blocks.length); header.u32(34);
  for (let i=0; i<3; i++) { header.u8(1); header.u8(0); }
  header.u16(types.length); for (const type of types) header.string(encode(type));
  for (const {type} of blocks) header.u16(types.indexOf(type));
  for (const {w} of blocks) header.u32(w.length);
  header.u32(strings.length); header.u32(Math.max(0,...strings.map(s => s.length)));
  for (const string of strings) header.string(string);
  header.u32(0); footer.refs([0]);
  return concat([header.result(),...blocks.map(({w}) => w.result()),footer.result()]);
}

function rigObjectWriters(index) {
  const object = (w, name) => { w.i32(index(name)); w.refs([]); w.i32(-1); };
  const avObject = (w, name, t, props, flags) => {
    object(w,name); w.u32(flags); w.floats(t.p); w.floats(t.r); w.float(t.s); w.refs(props); w.i32(-1);
  };
  return {object,avObject};
}

function writeRigShape(mesh,parent,placement,name,{block,object,avObject}) {
  const { w:shape, id } = block('NiTriShape');
  const { w:geom, id:data } = block('NiTriShapeData');
  const { w:shader, id:shaderId } = block('BSShaderPPLightingProperty');
  const { w:textures, id:textureId } = block('BSShaderTextureSet');
  const slots = [mesh.diffuse,mesh.normal,mesh.glow,mesh.height,mesh.cube,mesh.envMask]
    .map((path) => nifTexturePath(path));
  const [diffuse,normal,glow,height,cube] = slots;
  requireValue(!slots.some(Boolean) || mesh.hasUV, `${mesh.name} needs UV coordinates to use a texture.`);
  const properties=[shaderId];
  if (glow) {
    // NVForever binds slot 2 only when the material emits light. A neutral
    // emissive color lets the map control the color and shape of the glow.
    const {w:material,id}=block('NiMaterialProperty');
    object(material,'');
    material.floats([1,1,1]); // Specular color.
    material.floats([1,1,1]); // Emissive color.
    material.float(10); // Engine's default glossiness.
    material.float(1); // Alpha.
    material.float(mesh.glowIntensity ?? 1); // Emissive multiplier.
    properties.push(id);
  }
  avObject(shape,name,rigTransform(),properties,0x0008000e);
  shape.i32(data); shape.i32(-1); shape.u32(0); shape.i32(-1); shape.u8(0);
  const tangents = mesh.hasUV && (normal || height || mesh.pbr);
  let shaderFlags = 0x80000000;
  if (normal && mesh.specular) shaderFlags |= 1;
  if (height) shaderFlags |= 1 << 11;
  if (cube) shaderFlags |= 1 << 7;
  object(shader,''); shader.u16(1); shader.u32(1); shader.u32(shaderFlags);
  shader.u32(0x21); shader.float(1); shader.u32(3); shader.i32(textureId);
  shader.float(0); shader.i32(0); shader.float(4); shader.float(1);
  textures.u32(6);
  for (const path of slots) textures.string(encode(path));

  const bind = parent.bind ?? parent.world;
  const inverse = rigTranspose(bind.r);
  const positions = mesh.vertices.map(({p}) => rigScale(rigMul(inverse,rigSub(rigApply(placement,p),bind.p)),1/bind.s));
  const normals = mesh.vertices.map(({n}) => rigUnit(rigMul(inverse,rigMul(placement.r,n))));
  const center = rigScale(positions.reduce(rigAdd,[0,0,0]),1/positions.length);
  let radius = 0;
  geom.i32(0); geom.u16(positions.length); geom.u8(0); geom.u8(0); geom.u8(1);
  for (const p of positions) {
    requireValue(p.every(v => Number.isFinite(v) && Math.abs(v) < 1e10), 'Scaled mesh exceeds the geometry range.');
    geom.floats(p); radius = Math.max(radius,Math.hypot(...rigSub(p,center)));
  }
  geom.u16(mesh.hasUV ? (tangents ? 0x1001 : 1) : 0); geom.u8(1);
  for (const n of normals) geom.floats(n);
  if (tangents) writeRigTangents(geom,mesh,positions,normals);
  geom.floats(center); geom.float(radius); geom.u8(1);
  const color = diffuse ? [1,1,1] : mesh.color;
  for (const _ of positions) geom.floats([...color,1]);
  if (mesh.hasUV) for (const vertex of mesh.vertices) geom.floats(vertex.uv);
  geom.u16(0x4000); geom.i32(-1); geom.u16(mesh.indices.length/3); geom.u32(mesh.indices.length); geom.u8(1);
  for (const triIndex of mesh.indices) geom.u16(triIndex);
  geom.u16(0);
  return id;
}

// Keep original block indices and scene order so node and texture references stay valid.
function attachRigMeshes(scene, attachments, collision=null, hidden=new Set(), offsets=new Map()) {
  const doc=scene.document;
  requireValue(doc.bs===34,'Writing geometry or collision requires a Bethesda 34 New Vegas NIF.');
  const types=doc.types.slice(), indexes=doc.typeIndexes.slice(), originals=doc.blocks.slice(), extra=[];
  for (const [i,delta] of offsets) {
    const node=scene.nodes[i], raw=originals[node.source].slice(), data=view(raw);
    for (const [axis,coordinate] of rigAdd(node.local.p,delta).entries()) {
      data.setFloat32(node.translationAt+axis*4,coordinate,true);
    }
    originals[node.source]=raw;
  }
  for (const id of hidden) {
    const {flagsAt,dataAt}=scene.shapes.get(id);
    const raw=originals[id].slice(), shape=view(raw);
    shape.setUint32(flagsAt,shape.getUint32(flagsAt,true)|1,true);
    // A visibility track can override the hidden flag. Clear the geometry reference
    // as well so the group stays absent through animations.
    shape.setInt32(dataAt,-1,true);
    originals[id]=raw;
  }
  const strings=doc.rawStrings.slice(), stringIds=new Map();
  let longest=doc.longestString;
  const index=name=>{
    if (!name) return -1;
    if (stringIds.has(name)) return stringIds.get(name);
    const id=strings.length, bytes=encode(name), writer=new NifWriter();
    writer.string(bytes); strings.push(writer.result()); longest=Math.max(longest,bytes.length);
    stringIds.set(name,id);
    return id;
  };
  const block=type=>{
    if (!types.includes(type)) types.push(type);
    indexes.push(types.indexOf(type));
    const w=new NifWriter(), id=originals.length+extra.length;
    extra.push(w);
    return {w,id};
  };
  const writers={block,...rigObjectWriters(index)};
  const children=new Map();
  for (const [i,{mesh,placement,node}] of attachments.entries()) {
    const parent=scene.nodes[node];
    requireValue(parent,'An attachment parent node was removed from the weapon mesh.');
    const id=writeRigShape(mesh,parent,placement,`GunKitAttachment:${i+1}`,writers);
    if (!children.has(parent)) children.set(parent,[]);
    children.get(parent).push(id);
  }
  for (const [parent,added] of children) {
    const raw=originals[parent.source], childTable=nifReader(raw);
    childTable.seek(parent.childrenAt);
    const patch=new NifWriter();
    patch.refs([...childTable.refs(),...added]);
    originals[parent.source]=concat([raw.subarray(0,parent.childrenAt),patch.result(),raw.subarray(parent.childrenEnd)]);
  }
  if (collision) {
    const root=scene.nodes[0];
    const rootBytes=originals[root.source].slice();
    view(rootBytes).setInt32(root.collisionAt,writeDroppedCollision(block,root.source,collision),true);
    originals[root.source]=rootBytes;
  }
  const blocks=[...originals,...extra.map(w=>w.result())];
  requireValue(blocks.length<=20000 && strings.length<=50000,'The gun mod variant exceeds the supported NIF block limit.');
  const prefix=doc.prefix.slice();
  view(prefix).setUint32(doc.countOffset,blocks.length,true);
  const header=new NifWriter();
  header.raw(prefix); header.u16(types.length);
  for (const type of types) header.string(encode(type));
  for (const id of indexes) header.u16(id);
  for (const bytes of blocks) header.u32(bytes.length);
  header.u32(strings.length); header.u32(longest);
  for (const string of strings) header.raw(string);
  header.raw(doc.groups);
  return concat([header.result(),...blocks,doc.footer]);
}

function writeRigTangents(writer, mesh, positions, normals) {
  const t = positions.map(() => [0,0,0]), b = positions.map(() => [0,0,0]);
  for (let i=0; i<mesh.indices.length; i+=3) {
    const [a,j,k] = mesh.indices.slice(i,i+3);
    const u = rigSub(mesh.vertices[j].uv,mesh.vertices[a].uv), v = rigSub(mesh.vertices[k].uv,mesh.vertices[a].uv);
    const det = u[0]*v[1]-u[1]*v[0];
    if (Math.abs(det) < 1e-12) continue;
    const p = rigSub(positions[j],positions[a]), q = rigSub(positions[k],positions[a]);
    const tan = rigScale(rigSub(rigScale(p,v[1]),rigScale(q,u[1])),1/det);
    const bit = rigScale(rigSub(rigScale(q,u[0]),rigScale(p,v[0])),1/det);
    for (const vertex of [a,j,k]) { t[vertex] = rigAdd(t[vertex],tan); b[vertex] = rigAdd(b[vertex],bit); }
  }
  const tangent = t.map((v,i) => {
    const n = normals[i], ortho = rigSub(v,rigScale(n,rigDot(v,n)));
    return rigUnit(Math.hypot(...ortho) > 1e-12 ? ortho : rigCross(Math.abs(n[2]) < 0.9 ? [0,0,1] : [0,1,0],n));
  });
  for (const v of tangent) writer.floats(v);
  for (const [i,v] of tangent.entries()) {
    const bit = rigCross(normals[i],v);
    writer.floats(rigScale(bit,rigDot(bit,b[i]) < 0 ? -1 : 1));
  }
}
