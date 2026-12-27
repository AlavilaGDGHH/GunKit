'use strict';

const droppedCollisionModes=new Set(['hull','box','original']);
const havokGameUnits=7;

function collisionPoints(scene, attachments) {
  const chunks=scene.wireframes.map(({positions,indices})=>{
    const vertices=new Set(indices);
    const points=new Float32Array(vertices.size*3);
    let offset=0;
    for (const index of vertices) {
      points.set(positions.subarray(index*3,index*3+3),offset);
      offset+=3;
    }
    return points;
  });
  for (const {mesh,placement} of attachments) {
    const points=new Float32Array(mesh.vertices.length*3);
    mesh.vertices.forEach(({p},i)=>points.set(rigApply(placement,p),i*3));
    chunks.push(points);
  }
  return chunks.filter(points=>points.length);
}

function collisionSupport(chunks, x, y, z, offset=0) {
  let best=-Infinity, point=null;
  for (const points of chunks) {
    for (let i=0;i<points.length;i+=3) {
      const score=x*points[i]+y*points[i+1]+z*points[i+2]-offset;
      if (score<=best) continue;
      best=score;
      point=points.subarray(i,i+3);
    }
  }
  return {best,point};
}

function collisionHull(chunks, center, epsilon) {
  const candidates=new Map();
  const add=raw=>{
    const point=Array.from(raw,(v,i)=>(v-center[i])/havokGameUnits);
    candidates.set(point.join(','),point);
  };
  const sampled=chunks.reduce((count,points)=>count+points.length/3,0)>256;
  if (sampled) {
    for (let x=-2;x<=2;x++) {
      for (let y=-2;y<=2;y++) {
        for (let z=-2;z<=2;z++) {
          // All-even directions are already represented at half length.
          if (x%2 || y%2 || z%2) add(collisionSupport(chunks,x,y,z).point);
        }
      }
    }
  } else {
    for (const points of chunks) {
      for (let i=0;i<points.length;i+=3) add(points.subarray(i,i+3));
    }
  }
  const points=[...candidates.values()];
  if (points.length<4) return null;
  const farthest=distance=>points.reduce((best,p,i)=>distance(p)>distance(points[best])?i:best,0);
  const a=0, b=farthest(p=>Math.hypot(...rigSub(p,points[a])));
  const axis=rigUnit(rigSub(points[b],points[a]));
  const lineDistance=p=>Math.hypot(...rigCross(axis,rigSub(p,points[a])));
  const c=farthest(lineDistance);
  if (lineDistance(points[c])<=epsilon) return null;
  const normal=rigUnit(rigCross(axis,rigSub(points[c],points[a])));
  const planeDistance=p=>Math.abs(rigDot(normal,rigSub(p,points[a])));
  const d=farthest(planeDistance);
  if (planeDistance(points[d])<=epsilon) return null;
  const seed=new Set([a,b,c,d]);
  const inside=rigScale([...seed].map(i=>points[i]).reduce(rigAdd),0.25);
  const face=(i,j,k)=>{
    let n=rigUnit(rigCross(rigSub(points[j],points[i]),rigSub(points[k],points[i])));
    if (rigDot(n,rigSub(inside,points[i]))>0) {
      [j,k]=[k,j];
      n=rigScale(n,-1);
    }
    return {indices:[i,j,k],normal:n,distance:rigDot(n,points[i])};
  };
  let faces=[face(a,b,c),face(a,b,d),face(a,c,d),face(b,c,d)];
  for (const [index,p] of points.entries()) {
    if (seed.has(index)) continue;
    const boundary=new Map();
    faces=faces.filter(({indices,normal,distance})=>{
      if (rigDot(normal,p)-distance<=epsilon) return true;
      for (const [i,j] of [[indices[0],indices[1]],[indices[1],indices[2]],[indices[2],indices[0]]]) {
        const key=Math.min(i,j)*points.length+Math.max(i,j);
        if (boundary.has(key)) boundary.delete(key);
        else boundary.set(key,[i,j]);
      }
      return false;
    });
    for (const [i,j] of boundary.values()) faces.push(face(i,j,index));
  }

  // A dense model uses fewer hull vertices. Enlarge about the interior point
  // as needed so support points omitted by sampling remain inside the collider.
  let scale=1;
  if (sampled) {
    for (const {normal,distance} of faces) {
      const inner=rigDot(normal,inside), depth=distance-inner;
      if (depth<=0) return null;
      const {best}=collisionSupport(chunks,...normal,rigDot(normal,center));
      scale=Math.max(scale,(best/havokGameUnits-inner)/depth);
    }
  }
  const vertices=[...new Set(faces.flatMap(face=>face.indices))].map(i=>rigAdd(inside,rigScale(rigSub(points[i],inside),scale)));
  const planes=new Map();
  for (const {normal,distance} of faces) {
    const inner=rigDot(normal,inside);
    const plane=[...normal,-(inner+(distance-inner)*scale)];
    planes.set(plane.map(v=>Math.round(v*1e7)).join(','),plane);
  }
  return {vertices,planes:[...planes.values()]};
}

function fitDroppedCollision(scene, mode, attachments=[]) {
  if (mode==='original' || scene.hasCollision) return null;
  const chunks=collisionPoints(scene,attachments);
  requireValue(chunks.length,'Collision requires visible rigid geometry in the world NIF.');
  const min=[], max=[];
  for (const [i,axis] of [[1,0,0],[0,1,0],[0,0,1]].entries()) {
    min[i]=-collisionSupport(chunks,...rigScale(axis,-1)).best;
    max[i]=collisionSupport(chunks,...axis).best;
  }
  const center=min.map((v,i)=>(v+max[i])*0.5);
  const half=min.map((v,i)=>Math.max(0.25,(max[i]-v)*0.5)/havokGameUnits);
  const hull=mode==='hull' ? collisionHull(chunks,center,Math.max(1e-5,Math.max(...half)*1e-6)) : null;
  return {center:rigScale(center,1/havokGameUnits),half,hull};
}

// Bethesda Havok layouts follow NVForever's schemas/nif/havok.json.
function writeDroppedCollision(block, root, {center,half,hull}) {
  const {id:object,w:collision}=block('bhkCollisionObject');
  const {id:body,w:rigid}=block('bhkRigidBodyT');
  const {id:shape,w:geometry}=block(hull?'bhkConvexVerticesShape':'bhkBoxShape');
  collision.i32(root);
  collision.u16(1); // Active.
  collision.i32(body);

  rigid.i32(shape);
  rigid.u32(4); // Havok filter, clutter layer.
  rigid.u32(0); rigid.u32(1); // World info, entity broad phase.
  rigid.reserve(12); // World info property.
  rigid.u8(1); rigid.u8(0); rigid.u16(0xffff); // Simple contact response.
  rigid.u32(0); rigid.u32(4); rigid.u32(0); // Body info padding and filter.
  rigid.u8(1); rigid.u8(0); rigid.u16(0xffff); rigid.u32(0);
  rigid.floats([...center,0,0,0,0,1]);
  rigid.reserve(32); // Linear and angular velocities.
  const mass=2, [x,y,z]=half.map(v=>v*v*mass/3);
  rigid.floats([y+z,0,0,0,0,x+z,0,0,0,0,x+y,0]);
  rigid.reserve(16); // Center of mass in the body's local space.
  rigid.floats([mass,0.1,0.05,0.5,0.1,104.4,31.57,0.05]);
  rigid.u8(4); rigid.u8(2); rigid.u8(2); rigid.u8(4); // Dynamic box inertia, spatial, low, moving.
  rigid.reserve(12); rigid.u32(0); rigid.u32(0); // Padding, constraints and body flags.

  geometry.u32(5); // Metal.
  geometry.float(0.01);
  if (hull) {
    for (const entries of [hull.vertices,hull.planes]) {
      geometry.u32(0); geometry.u32(entries.length); geometry.u32(0x80000000+entries.length);
    }
    geometry.u32(hull.vertices.length);
    for (const p of hull.vertices) geometry.floats([...p,0]);
    geometry.u32(hull.planes.length);
    for (const plane of hull.planes) geometry.floats(plane);
  } else {
    geometry.reserve(8); geometry.floats(half); geometry.float(0);
  }
  return object;
}

const droppedNifCache=new WeakMap();

async function addDroppedCollision(file, mode) {
  if (mode==='original') return {file,kind:'original'};
  if (droppedNifCache.get(file)?.mode===mode) return droppedNifCache.get(file).result;
  const scene=await importRigReference(file);
  const fit=fitDroppedCollision(scene,mode);
  const result=fit
    ? {file:new File([attachRigMeshes(scene,[],fit)],file.name,{type:file.type}),kind:fit.hull?'hull':'box'}
    : {file,kind:'original'};
  droppedNifCache.set(file,{mode,result});
  return result;
}
