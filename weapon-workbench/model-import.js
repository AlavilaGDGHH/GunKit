'use strict';

const rigIdentity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const rigAdd = (a, b) => a.map((v, i) => v + b[i]);
const rigSub = (a, b) => a.map((v, i) => v - b[i]);
const rigScale = (a, scale) => a.map((v) => v * scale);
const rigDot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const rigCross = ([a,b,c], [x,y,z]) => [b*z-c*y, c*x-a*z, a*y-b*x];
const rigUnit = (a) => Math.hypot(...a) > 1e-15 ? rigScale(a, 1 / Math.hypot(...a)) : [0,0,1];
const rigMul = (m, v) => [0, 3, 6].map((i) => m[i]*v[0] + m[i+1]*v[1] + m[i+2]*v[2]);
const rigTranspose = (m) => [0,3,6,1,4,7,2,5,8].map((i) => m[i]);
const rigMat = (a,b) => a.map((_,i) => rigDot(a.slice(i-i%3,i-i%3+3), [b[i%3],b[i%3+3],b[i%3+6]]));
const rigApply = (t, v) => rigAdd(t.p, rigScale(rigMul(t.r, v), t.s));
const rigTransform = () => ({ p: [0,0,0], r: rigIdentity, s: 1 });

function rigEuler(x, y, z) {
  const [sx,sy,sz] = [x,y,z].map(Math.sin);
  const [cx,cy,cz] = [x,y,z].map(Math.cos);
  return [cz*cy, cz*sy*sx-sz*cx, cz*sy*cx+sz*sx, sz*cy, sz*sy*sx+cz*cx, sz*sy*cx-cz*sx, -sy, cy*sx, cy*cx];
}

function rigMesh(name) {
  return { name: name.slice(0, 120), vertices: [], indices: [], hasUV: false, color: [0.72, 0.75, 0.67], node: 0, diffuse: '', normal: '' };
}

function completeRigMesh(mesh) {
  requireValue(mesh.vertices.length <= 65535 && mesh.indices.length / 3 <= 65535, `${mesh.name} exceeds the NIF limit of 65,535 vertices or triangles per group. Split that group before export.`);
  const normals = mesh.vertices.map(() => [0,0,0]);
  let faces = 0;
  const triangles = [];
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a,b,c] = mesh.indices.slice(i,i+3);
    const n = rigCross(rigSub(mesh.vertices[b].p,mesh.vertices[a].p), rigSub(mesh.vertices[c].p,mesh.vertices[a].p));
    if (Math.hypot(...n) <= 1e-15) continue;
    faces++;
    triangles.push(a,b,c);
    for (const j of [a,b,c]) if (!mesh.vertices[j].n) normals[j] = rigAdd(normals[j], n);
  }
  requireValue(faces, `${mesh.name} has no nondegenerate triangles.`);
  mesh.indices = triangles;
  mesh.vertices.forEach((vertex, i) => { vertex.n = rigUnit(vertex.n ?? normals[i]); });
  return mesh;
}

function parseRigObj(text) {
  const positions = [], texcoords = [], normals = [], groups = [];
  let object = '', group = '', material = '', smoothing = 'off', mesh, lookup;
  const index = (value, items) => {
    const i = Number(value);
    const resolved = i < 0 ? items.length + i : i - 1;
    requireValue(Number.isInteger(i) && resolved >= 0 && resolved < items.length, 'OBJ face references an invalid vertex, normal, or UV.');
    return resolved;
  };
  text = text.replace(/\\\r?\n/g, ' ');
  let triangles = 0;
  for (const line of text.split(/\r?\n/)) {
    const [op, ...args] = line.split('#', 1)[0].trim().split(/\s+/);
    if (op === 'o' || op === 'g' || op === 'usemtl') {
      if (op === 'o') { object = args.join(' '); group = ''; }
      if (op === 'g') group = args.join(' ');
      if (op === 'usemtl') material = args.join(' ');
      mesh = null;
    } else if (op === 's') {
      smoothing = args[0] === '0' ? 'off' : args[0] || 'off';
    } else if (['v','vn','vt'].includes(op)) {
      const n = op === 'vt' ? 2 : 3;
      const values = args.slice(0,n).map(Number);
      requireValue(values.length === n && values.every((v) => Number.isFinite(v) && Math.abs(v) <= 1e9), `Invalid OBJ ${op} vector.`);
      ({ v: positions, vt: texcoords, vn: normals }[op]).push(values);
    } else if (op === 'f') {
      requireValue(args.length >= 3 && args.length <= 256, 'OBJ faces must have 3–256 vertices. Triangulate complex polygons before importing.');
      triangles += args.length - 2;
      requireValue(triangles <= 250000, 'Import up to 250,000 triangles per model.');
      if (!mesh) {
        mesh = rigMesh([object,group,material].filter(Boolean).join(' / ') || `Group ${groups.length + 1}`);
        groups.push(mesh);
        lookup = new Map();
      }
      const face = args.map((token) => {
        const [p,t,n] = token.split('/');
        const pi = index(p, positions);
        const ti = t ? index(t, texcoords) : -1;
        const ni = n ? index(n, normals) : -1;
        const key = `${pi}/${ti}/${ni}/${ni >= 0 ? '' : smoothing === 'off' ? triangles : smoothing}`;
        if (!lookup.has(key)) {
          lookup.set(key, mesh.vertices.length);
          mesh.hasUV ||= ti >= 0;
          mesh.vertices.push({ p: positions[pi], uv: ti >= 0 ? [texcoords[ti][0], 1-texcoords[ti][1]] : [0,0], n: ni >= 0 ? normals[ni] : null });
        }
        return lookup.get(key);
      });
      for (let i = 1; i < face.length - 1; i++) mesh.indices.push(face[0], face[i], face[i+1]);
    }
  }
  return groups.map(completeRigMesh);
}

function parseRigGlb(bytes) {
  const data = view(bytes);
  requireValue(bytes.length >= 20 && data.getUint32(0,true) === 0x46546c67 && data.getUint32(4,true) === 2 && data.getUint32(8,true) === bytes.length, 'Expected a valid glTF 2.0 binary (.glb).');
  let file, bin;
  for (let offset = 12; offset < bytes.length;) {
    requireValue(offset + 8 <= bytes.length, 'Truncated GLB chunk.');
    const len = data.getUint32(offset,true), tag = data.getUint32(offset+4,true);
    const body = bytes.subarray(offset+8, offset+8+len);
    requireValue(body.length === len, 'Truncated GLB chunk data.');
    if (tag === 0x4e4f534a) file = JSON.parse(new TextDecoder().decode(body));
    if (tag === 0x004e4942) bin = body;
    offset += 8 + len;
  }
  requireValue(file?.asset?.version === '2.0' && bin && file.buffers?.length === 1 && !file.buffers[0].uri, 'Export a self-contained, uncompressed GLB with one embedded geometry buffer.');
  const supported = new Set(['KHR_materials_unlit', 'KHR_texture_transform', 'KHR_materials_emissive_strength', 'KHR_materials_specular', 'KHR_materials_ior']);
  requireValue(!(file.extensionsRequired ?? []).some((ext) => !supported.has(ext)), 'The GLB requires an unsupported extension. Disable geometry compression and quantization before export.');
  const decoded = view(bin), groups = [];
  const item = (id, type, allowed) => {
    const a = file.accessors?.[id];
    const sizes = { 5120:1, 5121:1, 5122:2, 5123:2, 5125:4, 5126:4 };
    const readers = { 5120:'getInt8', 5121:'getUint8', 5122:'getInt16', 5123:'getUint16', 5125:'getUint32', 5126:'getFloat32' };
    const n = ({ SCALAR:1,VEC2:2,VEC3:3 })[type];
    const b = file.bufferViews?.[a?.bufferView];
    requireValue(a?.type === type && allowed.includes(a.componentType) && !a.sparse && b?.buffer === 0 && !b.extensions?.EXT_meshopt_compression, `Unsupported GLB ${type} accessor. Export an uncompressed model with standard attributes.`);
    const size = sizes[a.componentType], stride = b.byteStride ?? n*size, relative = a.byteOffset ?? 0, start = (b.byteOffset ?? 0) + relative;
    requireValue([stride,relative,start,b.byteLength,a.count].every(Number.isSafeInteger) && relative >= 0 && start >= 0 && stride >= n*size && a.count >= 1 && a.count <= 750000 && relative + (a.count-1)*stride+n*size <= b.byteLength && start + (a.count-1)*stride+n*size <= bin.length, 'Invalid GLB buffer bounds.');
    const divisor = a.normalized ? ({ 5121:255, 5123:65535 })[a.componentType] : 1;
    requireValue(divisor, 'Unsupported normalized GLB attribute.');
    return { count:a.count, get:i => Array.from({length:n}, (_,j) => decoded[readers[a.componentType]](start+i*stride+j*size,true) / divisor) };
  };
  function transform(node) {
    if (node.matrix) {
      const m = node.matrix;
      requireValue(m.length === 16 && m.every(Number.isFinite) && m[3] === 0 && m[7] === 0 && m[11] === 0 && m[15] === 1, 'Invalid GLB node matrix.');
      return { a:[m[0],m[4],m[8],m[1],m[5],m[9],m[2],m[6],m[10]], p:m.slice(12,15) };
    }
    const [x,y,z,w] = node.rotation ?? [0,0,0,1];
    const s = node.scale ?? [1,1,1], p = node.translation ?? [0,0,0];
    requireValue(s.length === 3 && p.length === 3 && [...s,...p,x,y,z,w].every(Number.isFinite), 'Invalid GLB node transform.');
    const a = [1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w),2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w),2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)];
    return { a:a.map((v,i) => v*s[i%3]), p };
  }
  const glbBasis = [1,0,0,0,0,-1,0,1,0];
  let total = 0, visits = 0;
  function visit(id, parent, stack) {
    const node = file.nodes?.[id];
    requireValue(node && stack.length < 64 && !stack.includes(id) && ++visits <= 4096, 'Invalid or overly complex GLB node hierarchy.');
    const local = transform(node);
    const t = { a:rigMat(parent.a, local.a), p:rigAdd(parent.p, rigMul(parent.a,local.p)) };
    if (node.mesh !== undefined) {
      const mesh = file.meshes?.[node.mesh];
      requireValue(mesh?.primitives?.length, 'GLB node references a missing mesh.');
      requireValue(node.skin === undefined && !node.extensions?.EXT_mesh_gpu_instancing, 'Export a rigid GLB mesh with armature modifiers applied and instances made real.');
      for (const [part, primitive] of mesh.primitives.entries()) {
        requireValue((primitive.mode ?? 4) === 4 && !primitive.targets?.length, 'Export GLB triangle primitives without morph targets.');
        const { POSITION, NORMAL, TEXCOORD_0 } = primitive.attributes ?? {};
        const p = item(POSITION,'VEC3',[5126]);
        const uv = TEXCOORD_0 === undefined ? null : item(TEXCOORD_0,'VEC2',[5126,5121,5123]);
        const n = NORMAL === undefined ? null : item(NORMAL,'VEC3',[5126]);
        const ind = primitive.indices === undefined ? null : item(primitive.indices,'SCALAR',[5121,5123,5125]);
        const count = ind?.count ?? p.count;
        total += count / 3;
        requireValue(count % 3 === 0 && total <= 250000 && groups.length < 512 && p.count <= 65535 && count/3 <= 65535 && (!uv || uv.count === p.count) && (!n || n.count === p.count), 'Invalid GLB triangle count or attribute lengths, or group limits exceeded.');
        const m = rigMat(glbBasis,t.a), translate = rigMul(glbBasis,t.p);
        // The cofactor matrix transforms normals by inverse-transpose, up to a scalar.
        const cf = [...rigCross(m.slice(3,6),m.slice(6,9)),...rigCross(m.slice(6,9),m.slice(0,3)),...rigCross(m.slice(0,3),m.slice(3,6))];
        const det = rigDot(m.slice(0,3),cf.slice(0,3));
        requireValue(Number.isFinite(det) && Math.abs(det) > 1e-15, 'GLB mesh has a singular transform.');
        const mat = file.materials?.[primitive.material];
        const g = rigMesh([node.name || mesh.name || `Mesh ${node.mesh + 1}`, mat?.name || (mesh.primitives.length > 1 ? `Part ${part + 1}` : '')].filter(Boolean).join(' / '));
        const color = mat?.pbrMetallicRoughness?.baseColorFactor?.slice(0,3);
        if (color?.length === 3 && color.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) g.color = color;
        g.hasUV = Boolean(uv);
        for (let i=0; i<p.count; i++) {
          const pos = rigAdd(rigMul(m,p.get(i)),translate), tex = uv ? uv.get(i) : [0,0], normal = n ? rigScale(rigMul(cf,n.get(i)),Math.sign(det)) : null;
          requireValue([...pos, ...tex, ...(normal ?? [])].every((v) => Number.isFinite(v) && Math.abs(v) <= 1e12), 'GLB contains invalid geometry data.');
          g.vertices.push({ p:pos, uv:tex, n:normal });
        }
        for (let i=0; i<count; i+=3) {
          const tri = ind ? [ind.get(i)[0],ind.get(i+1)[0],ind.get(i+2)[0]] : [i,i+1,i+2];
          requireValue(tri.every(j => Number.isInteger(j) && j >= 0 && j < p.count), 'Invalid GLB triangle index.');
          if (det < 0) [tri[1],tri[2]] = [tri[2],tri[1]];
          g.indices.push(...tri);
        }
        groups.push(completeRigMesh(g));
      }
    }
    for (const child of node.children ?? []) visit(child,t,[...stack,id]);
  }
  const roots = file.scenes?.[file.scene ?? 0]?.nodes;
  requireValue(Array.isArray(roots), 'GLB has no default scene.');
  for (const id of roots) visit(id,{a:rigIdentity,p:[0,0,0]},[]);
  return groups;
}

async function importRigModel(file) {
  requireValue(file.size > 0 && file.size <= 48*1024*1024, 'Choose a model under 48 MiB.');
  requireValue(/\.(obj|glb)$/i.test(file.name), 'Choose Wavefront OBJ or glTF binary (.glb).');
  const meshes = /\.obj$/i.test(file.name) ? parseRigObj(await file.text()) : parseRigGlb(new Uint8Array(await file.arrayBuffer()));
  requireValue(meshes.length > 0 && meshes.length <= 512, 'The model needs 1–512 polygon groups with usable geometry.');
  return meshes;
}
