'use strict';

const referenceNifLimit = 32 * 1024 * 1024;
const baseMeshArchives = ['update.bsa','fallout - meshes.bsa'];
const baseSoundArchives = ['update.bsa','fallout - sound.bsa'];
const lowerGamePath = (path) => path.replaceAll('\\','/').replace(/[A-Z]/g, c => c.toLowerCase());

function scopeOverlayPath(raw) {
  const local=lowerGamePath(raw.trim()).replace(/^(?:data\/)?meshes\//,'');
  return /^interface\/hud\/(?:[a-z0-9_ -]+\/)*[a-z0-9_ -][a-z0-9_. -]*\.nif$/.test(local)
    ? `meshes/${local}` : '';
}

function weaponReferencePath(master, weapon, firstPerson) {
  const path = (tag) => displayText(weapon.fields.find(field => field.tag === tag)?.bytes).trim();
  const base = path('MODL');
  const mod4 = path('MOD4');
  const stem = lowerGamePath(mod4).replace(/\.nif$/, '');
  const heldWorldModel = /\.nif$/i.test(mod4) && lowerGamePath(mod4) !== lowerGamePath(base)
    && !/(?:go|worldobject)$/.test(stem) && !/go_[^/]*$/.test(stem);
  const selected = firstPerson ? master.viewmodels.get(weaponViewmodelId(weapon)) || base : heldWorldModel ? mod4 : base;
  requireValue(selected, 'That template has no model path for the selected view. Choose another template or load a NIF manually.');
  const normalized = lowerGamePath(selected.trim());
  const local = normalized.replace(/^data\//, '');
  const mesh = local.startsWith('meshes/') ? local : `meshes/${local}`;
  requireValue(mesh.endsWith('.nif') && !/[:\u0000-\u001f]/.test(mesh) && mesh.split('/').every(part => part && part !== '.' && part !== '..'), `The template has an invalid NIF path: ${selected}`);
  return mesh;
}

function scanGameData(files) {
  const paths = new Map();
  for (const file of files) {
    const relative = lowerGamePath(file.webkitRelativePath);
    const slash = relative.indexOf('/');
    if (slash < 0) continue;
    const path = relative.slice(slash + 1);
    if (path === 'falloutnv.esm' || baseMeshArchives.includes(path) || baseSoundArchives.includes(path)
      || (path.startsWith('meshes/') && /\.(nif|kf)$/.test(path))
      || (path.startsWith('sound/') && /\.(wav|ogg)$/.test(path))) paths.set(path, file);
  }
  const master = paths.get('falloutnv.esm');
  requireValue(master, 'Select the New Vegas Data folder containing FalloutNV.esm.');
  return { master, paths, archiveIndices: new Map() };
}

function bsaNameHash(path, isFile) {
  const bytes = zstring(lowerGamePath(path).replaceAll('/','\\')).subarray(0,-1);
  const dot = isFile ? bytes.lastIndexOf(46) : -1;
  const stem = dot < 0 ? bytes : bytes.subarray(0,dot);
  const ext = dot < 0 ? [] : bytes.subarray(dot);
  const n = stem.length;
  let low = n ? stem[n-1] | (n > 2 ? stem[n-2] << 8 : 0) | (n << 16) | (stem[0] << 24) : 0;
  if (ext.length && String.fromCharCode(...ext) === '.nif') low |= 0x8000;
  if (ext.length && String.fromCharCode(...ext) === '.kf') low |= 0x80;
  if (ext.length && String.fromCharCode(...ext) === '.wav') low |= 0x80000000;
  const roll = (part) => part.reduce((sum, byte) => (Math.imul(sum,0x1003f) + byte) >>> 0, 0);
  const high = (roll(n > 2 ? stem.subarray(1,n-2) : []) + roll(ext)) >>> 0;
  return (BigInt(high) << 32n) | BigInt(low >>> 0);
}

async function indexMeshArchive(file) {
  const fail = `Invalid or unsupported New Vegas BSA directory in ${file.name}.`;
  const header = new Uint8Array(await file.slice(0,36).arrayBuffer());
  requireValue(header.length === 36 && signature(header,0) === 'BSA\0', fail);
  const h = view(header);
  const version=h.getUint32(4,true), start=h.getUint32(8,true), flags=h.getUint32(12,true);
  const nfolders=h.getUint32(16,true), nfiles=h.getUint32(20,true);
  const dirNames=Boolean(flags&1), fileNames=Boolean(flags&2);
  const dirBytes=dirNames ? h.getUint32(24,true)+nfolders : 0;
  const nameBytes=fileNames ? h.getUint32(28,true) : 0;
  const namesStart=nfolders*16+dirBytes+nfiles*16, total=namesStart+nameBytes;
  requireValue(version===104 && !(flags&0x40) && nfolders<=100000 && nfiles<=1000000 && total<=64*1024*1024 && start>=36 && start+total<=file.size, fail);
  const bytes=new Uint8Array(await file.slice(start,start+total).arrayBuffer());
  const data=view(bytes), folders=[];
  let cursor=nfolders*16, names=namesStart, seen=0;
  for (let i=0; i<nfolders; i++) {
    const count=data.getUint32(i*16+8,true);
    requireValue(seen+count<=nfiles,fail);
    const folder={hash:data.getBigUint64(i*16,true),name:'',count,records:0,fileNames:0};
    if (dirNames) {
      const len=bytes[cursor++];
      requireValue(len!==undefined && cursor+len<=namesStart,fail);
      folder.name=lowerGamePath(displayText(bytes.subarray(cursor,cursor+len)));
      cursor+=len;
    }
    folder.records=cursor;
    folder.fileNames=names;
    cursor+=count*16;
    requireValue(cursor<=namesStart,fail);
    if (fileNames) {
      for (let j=0; j<count; j++) {
        const end=bytes.indexOf(0,names);
        requireValue(end>=names,fail);
        names=end+1;
      }
    }
    seen+=count;
    folders.push(folder);
  }
  requireValue(seen===nfiles && cursor===namesStart,fail);
  return { file, flags, bytes, data, folders, fileNames, directoryEnd:start+total };
}

async function findMeshInArchive(index, path) {
  const {file,flags,bytes,data,folders,fileNames,directoryEnd}=index;
  const split=path.lastIndexOf('/'), dir=path.slice(0,split), name=path.slice(split+1);
  const folderHash=bsaNameHash(dir,false), fileHash=bsaNameHash(name,true);
  for (const folder of folders) {
    if (folder.name!==dir && folder.hash!==folderHash) continue;
    let at=folder.fileNames;
    for (let i=0; i<folder.count; i++) {
      const rec=folder.records+i*16;
      let stored='';
      if (fileNames) {
        const end=bytes.indexOf(0,at);
        stored=lowerGamePath(displayText(bytes.subarray(at,end)));
        at=end+1;
      }
      const named=folder.name===dir && stored===name;
      const hashed=folder.hash===folderHash && data.getBigUint64(rec,true)===fileHash;
      if (!named && !hashed) continue;
      const sizeField=data.getUint32(rec+8,true), size=sizeField&0x3fffffff;
      const offset=data.getUint32(rec+12,true);
      requireValue(size>0 && size<=referenceNifLimit+1024*1024 && offset>=directoryEnd && offset+size<=file.size, `Invalid or oversized ${path} entry in ${file.name}.`);
      let body=file.slice(offset,offset+size);
      // Desktop archive ranges can be read as bytes but do not expose Blob methods.
      if (!(body instanceof Blob)) body=new Blob([await body.arrayBuffer()]);
      if (flags&0x100) {
        const len=new Uint8Array(await body.slice(0,1).arrayBuffer())[0];
        requireValue(len+1<size, `Invalid embedded filename in ${file.name}.`);
        body=body.slice(1+len);
      }
      if (Boolean(flags&4)!==Boolean(sizeField&0x40000000)) {
        const prefix=await body.slice(0,4).arrayBuffer();
        requireValue(prefix.byteLength===4, `Truncated compressed entry in ${file.name}.`);
        body=await inflateExact(body.slice(4),new DataView(prefix).getUint32(0,true),referenceNifLimit,path);
      }
      return new File([body],name,{type:'application/octet-stream'});
    }
  }
  return null;
}

async function gameArchiveIndex(gameData,name) {
  const archive=gameData.paths.get(name);
  if (!archive) return null;
  if (!gameData.archiveIndices.has(name)) {
    gameData.archiveIndices.set(name,indexMeshArchive(archive).catch(error=>{
      gameData.archiveIndices.delete(name);
      throw error;
    }));
  }
  return gameData.archiveIndices.get(name);
}

async function findGameAsset(gameData,path,archives) {
  const loose=gameData.paths.get(path) ?? await gameData.readLoose?.(path);
  if (loose) return { file:loose, source:'loose file' };
  for (const name of archives) {
    const index=await gameArchiveIndex(gameData,name);
    if (!index) continue;
    const file=await findMeshInArchive(index,path);
    if (file) return { file, source:index.file.name };
  }
  return null;
}

const findGameMeshFile=(gameData,path)=>findGameAsset(gameData,path,baseMeshArchives);

async function loadTemplateNif(gameData,path) {
  const found=await findGameMeshFile(gameData,path);
  requireValue(found,`${path} was not found in the selected Data folder, Update.bsa or Fallout - Meshes.bsa. Load the NIF manually if it comes from a different archive or mod.`);
  return found;
}

async function templateDestination(directory, path, createParents) {
  const segments = path.split('/');
  requireValue(segments[0] === 'meshes' && segments.length > 1 && segments.every(part =>
    part && part !== '.' && part !== '..' && !/[<>:"\\|?*\u0000-\u001f]|[ .]$/.test(part)
  ), 'This NIF path cannot be saved as a local file.');
  const filename = segments.pop();
  for (const part of segments) directory = await directory.getDirectoryHandle(part, { create:createParents });
  return { directory, filename };
}

async function unpackedTemplateLocation(gameData, path, folder) {
  if (gameData?.paths.has(path) || await gameData?.hasLoose?.(path)) return `Data/${path}`;
  if (!folder) return null;
  if (folder.contains) return await folder.contains(path) ? `${folder.name}/${path}` : null;
  try {
    const {directory, filename}=await templateDestination(folder,path,false);
    await directory.getFileHandle(filename);
    return `${folder.name}/${path}`;
  } catch (error) {
    if (error.name!=='NotFoundError') throw error;
    return null;
  }
}

async function saveExtractedTemplate(folder, path, file) {
  if (folder.save) return folder.save(path,file);
  const { directory, filename } = await templateDestination(folder, path, true);
  try {
    await directory.getFileHandle(filename);
    return false;
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
  }
  const target = await directory.getFileHandle(filename, { create:true });
  // A file might appear between the lookup and create calls. Check for data
  // again while holding the browser's exclusive writer before committing.
  const output = await target.createWritable({ mode:'exclusive' });
  try {
    if ((await target.getFile()).size !== 0) {
      await output.abort();
      return false;
    }
    await output.write(file);
    await output.close();
    return true;
  } catch (error) {
    await output.abort().catch(() => {});
    throw error;
  }
}
