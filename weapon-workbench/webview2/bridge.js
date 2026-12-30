'use strict';

(() => {
  const secret='GUNKIT_NATIVE_SECRET';
  const blockSize=512*1024;
  let nextID=0;
  const pending=new Map();
  const complete=(auth,id,reply)=>{
    if (auth!==secret || !pending.has(id)) return;
    const {resolve,reject}=pending.get(id);
    pending.delete(id);
    if (reply.error) reject(new Error(reply.error));
    else resolve(reply.value);
  };
  Object.defineProperty(window,'gunKitComplete',{value:complete});
  const call=(method,args=null)=>new Promise((resolve,reject)=>{
    const id=++nextID;
    pending.set(id,{resolve,reject});
    Promise.resolve().then(()=>window.gunKitNative(secret,method,args,id))
      .catch(error=>complete(secret,id,{error:error?.message || String(error)}));
  });
  let reads=Promise.resolve();
  const encode=bytes=>{
    if (bytes.toBase64) return bytes.toBase64();
    let binary='';
    for (let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return btoa(binary);
  };
  const decode=text=>Uint8Array.fromBase64 ? Uint8Array.fromBase64(text) : Uint8Array.from(atob(text),c=>c.charCodeAt(0));

  async function write(method,bytes) {
    const buffer=new Uint8Array(bytes);
    for (let i=0;i<buffer.length;i+=blockSize) await call(method,encode(buffer.subarray(i,i+blockSize)));
  }

  function read(method,args) {
    const job=reads.then(async()=>{
      const length=await call(method,args);
      const bytes=new Uint8Array(length);
      for (let offset=0;offset<length;) {
        const chunk=decode(await call('readChunk'));
        if (!chunk.length || chunk.length>length-offset) throw new Error('Incomplete GunKit file transfer.');
        bytes.set(chunk,offset);
        offset+=chunk.length;
      }
      return bytes.buffer;
    });
    reads=job.catch(()=>{});
    return job;
  }

  window.gunKitDesktop=Object.freeze({
    beginSave:name=>call('beginSave',name),
    beginSaveAs:name=>call('beginSaveAs',name),
    reuseAssets:candidates=>call('reuseAssets',candidates),
    cancelSave:()=>call('cancelSave'),
    async saveAsset(bytes) {
      await call('beginAsset',bytes.byteLength);
      try {
        await write('writeAsset',bytes);
        return await call('finishAsset');
      } catch (error) {
        await call('abortAsset').catch(()=>{});
        throw error;
      }
    },
    finishSave:project=>call('finishSave',project),
    openProject:()=>call('openProject'),
    openSavedProject:path=>call('openSavedProject',path),
    projectLibrary:()=>call('projectLibrary'),
    resetProject:()=>call('resetProject'),
    rememberGame:source=>call('rememberGame',source),
    loadLanguages:()=>call('loadLanguages'),
    saveLanguages:content=>call('saveLanguages',content),
    openAsset:key=>read('beginReadAsset',key),
    finishOpen:useSelectedFile=>call('finishOpen',useSelectedFile),
    pickGame:folder=>call('pickGame',folder),
    restoreGame:source=>call('restoreGame',source),
    gameFile:(key,directory)=>call('gameFile',{key,directory}),
    readGame:(key,start,end)=>read('beginReadGame',{key,start,end}),
    beginExport:(name,size)=>call('beginExport',{name,size}),
    writeExport:bytes=>write('writeExport',bytes),
    finishExport:success=>call('finishExport',success),
    async pickExtractionFolder() {
      const name=await call('pickExtractionFolder');
      if (!name) return null;
      return {
        name,
        contains:path=>call('hasExtracted',path),
        async save(path,file) {
          if (!await call('beginExtraction',{name:path,size:file.size})) return false;
          try {
            await write('writeExport',await file.arrayBuffer());
            await call('finishExport',true);
            return true;
          } catch (error) {
            await call('finishExport',false).catch(()=>{});
            throw error;
          }
        },
      };
    },
  });
  document.addEventListener('click',async event=>{
    const input=event.target;
    if (!(input instanceof HTMLInputElement) || input.type!=='file' || input.hidden || input.disabled) return;
    const folder=input.hasAttribute('webkitdirectory');
    if (!folder && !input.accept) return;
    const title=input.getAttribute('aria-label') || input.labels?.[0]?.textContent.trim() || 'Choose a file';
    event.preventDefault();
    input.disabled=true;
    refreshModExportButton();
    try {
      const choices=await call('pickImports',{key:input.id || title,title,accept:input.accept,
        multiple:input.multiple,folder});
      if (!choices?.length) return;
      const picked=new DataTransfer();
      for (const entry of choices) {
        const bytes=await read('beginReadGame',{key:entry.key,start:0,end:entry.size});
        const file=new File([bytes],entry.name);
        if (entry.relative) Object.defineProperty(file,'webkitRelativePath',{value:entry.relative});
        picked.items.add(file);
      }
      input.files=picked.files;
    } catch (error) {
      if (input.id==='language-import') {
        setLocalizedText(document.getElementById('language-status'),message('language.import-failed'));
        return;
      }
      const tell=input.closest('#gun-mod-dialog') ? gunModStatus : input.closest('#rig-dialog') ? rigStatus
        : input.closest('#textures') ? textureStatus : status;
      tell(error.message || String(error),true);
      return;
    } finally {
      input.disabled=false;
      refreshModExportButton();
    }
    input.dispatchEvent(new Event('change',{bubbles:true}));
  });
  // A stray file drop onto the workspace must not navigate away from the editor.
  window.addEventListener('dragover',event=>{if (event.target.type!=='file') event.preventDefault();});
  window.addEventListener('drop',event=>{if (event.target.type!=='file') event.preventDefault();});
})();
