'use strict';

const desktop = window.gunKitDesktop;
let projectBusy=false;
let projectBaseline='';
const projectFileIds=new WeakMap();
const projectAssetKeys=new WeakMap();
let nextProjectFileId=0;

function projectSettings() {
  return { ...inputProject(), templateChoice:ui.template, codeTemplate:value('template-id'),
    automatic:value('automatic'), ignoreResistance:value('ignore-resistance'), weaponFlags:readWeaponFlags(),
    stats:{...ui.stats}, distribution:worldSpawning.rows,
    weaponSounds:Object.fromEntries(Object.entries(weaponSoundUi.slots).filter(([,sound])=>typeof sound==='number')),
    weaponVfx:Object.fromEntries(Object.entries(weaponVfxUi.slots).filter(([,choice])=>typeof choice==='number')),
    collisionMode:value('collision-mode') };
}

function captureRigState() {
  return {
    model:rigUi.modelFile, reference:rigUi.referenceFile,
    groups:rigUi.meshes.map(({node,materialId})=>({node,materialId:materialId ?? 0})),
    offsets:{...rigUi.offsets}, alignment:rigAxes.map(key=>$(`rig-${key}`).value),
    viewUp:value('rig-view-up'), selected:rigUi.selected, moveNode:rigUi.moveNode,
    toggles:Object.fromEntries(['show-nodes','show-node-names','show-reference','material-preview','move-nodes']
      .map(key=>[key,$(`rig-${key}`).checked])),
  };
}

function captureTextureDraft() {
  return {
    editId:textureUi.editId, autoPath:textureUi.autoPath, nextId:textureUi.nextId,
    settings:{path:value('texture-diffuse-path'),pbr:$('texture-pbr').checked,flip:value('texture-normal-orientation')==='up',
      specularAlpha:$('texture-specular-alpha').checked,files:{...textureUi.files}},
  };
}

function projectDocument() {
  return {version:2,...projectSettings(),gameSource:ui.gameSource,
    assets:{first:ui.first,third:ui.third,textures:ui.textures,fp:ui.fp,tp:ui.tp},
    materials:[...ui.materials], draft:captureTextureDraft(), rig:captureRigState(), applied:ui.rigSnapshots,
    gunMods:gunModUi.slots,gunScope:gunModUi.scope,weaponSounds:weaponSoundUi.slots,weaponVfx:weaponVfxUi.slots};
}

function projectFingerprint() {
  const state=projectDocument();
  // Game source is an app preference. Camera and preview selection are view state.
  const rig=({model,reference,groups,offsets,alignment})=>({model,reference,groups,offsets,alignment});
  const {gameSource, ...documentState}=state;
  documentState.rig=rig(state.rig);
  documentState.applied=Object.fromEntries(Object.entries(state.applied).map(([side,settings])=>[side,rig(settings)]));
  if (state.draft.autoPath) documentState.draft.settings.path='';
  return JSON.stringify(documentState,(_,item)=>{
    if (!(item instanceof Blob)) return item;
    if (!projectFileIds.has(item)) projectFileIds.set(item,++nextProjectFileId);
    return {$file:projectFileIds.get(item)};
  });
}

function syncProjectStatus() {
  setLocalizedText($('current-project-name'),value('name') || message("ui.untitled-project"));
  $('project-dirty').hidden=projectFingerprint()===projectBaseline;
}

function markProjectClean() {
  projectBaseline=projectFingerprint();
  syncProjectStatus();
}

async function writeDesktopProject(saveAs) {
  const state=projectDocument();
  state.distribution=validateWorldRows(state.distribution);
  const files=new Map();
  function snapshot(item) {
    if (item instanceof Blob) {
      if (!files.has(item)) files.set(item,{$asset:'',name:item.name || 'asset',type:item.type});
      return files.get(item);
    }
    if (Array.isArray(item)) return item.map(snapshot);
    if (item && typeof item==='object') return Object.fromEntries(Object.entries(item).map(([key,value])=>[key,snapshot(value)]));
    return item;
  }
  const manifest=snapshot(state);
  if (!await (saveAs ? desktop.beginSaveAs(state.id) : desktop.beginSave(state.id))) return false;
  try {
    const candidates=new Map();
    for (const file of files.keys()) {
      const key=projectAssetKeys.get(file);
      if (key) candidates.set(key,file.size);
    }
    const reusable=new Set(candidates.size ? await desktop.reuseAssets(Object.fromEntries(candidates)) : []);
    for (const [file,descriptor] of files) {
      const key=projectAssetKeys.get(file);
      if (reusable.has(key)) {
        descriptor.$asset=key;
        continue;
      }
      status(message("ui.saving-name",{name:descriptor.name}));
      descriptor.$asset=await desktop.saveAsset(await file.arrayBuffer());
      projectAssetKeys.set(file,descriptor.$asset);
      reusable.add(descriptor.$asset);
    }
    const filename=await desktop.finishSave(JSON.stringify(manifest,null,2)+'\n');
    status(message("ui.project-saved-to-filename",{filename}));
    return true;
  } catch (error) {
    await desktop.cancelSave().catch(()=>{});
    throw error;
  }
}

async function readDesktopAssets(data) {
  const cache=new Map();
  async function restore(item, depth=0) {
    requireValue(depth<=24,'Invalid project asset structure.');
    if (Array.isArray(item)) {
      const result=[];
      for (const entry of item) result.push(await restore(entry,depth+1));
      return result;
    }
    if (!item || typeof item!=='object') return item;
    if (Object.hasOwn(item,'$asset')) {
      const {$asset,name,type}=item;
      requireValue(typeof $asset==='string' && /^[0-9a-f]{64}$/.test($asset)
        && typeof name==='string' && name.length<=260 && !/[\\/]/.test(name)
        && typeof type==='string' && type.length<=128,'Invalid project asset reference.');
      if (!cache.has($asset)) {
        try { cache.set($asset,new Blob([await desktop.openAsset($asset)])); }
        catch { throw new Error(`Could not load ${name}. Keep the assets folder beside the project JSON.`); }
      }
      const file=new File([cache.get($asset)],name,{type});
      projectAssetKeys.set(file,$asset);
      return file;
    }
    const fields=[];
    for (const [key,value] of Object.entries(item)) fields.push([key,await restore(value,depth+1)]);
    return Object.fromEntries(fields);
  }
  return restore(data);
}

function validateProjectSettings(data) {
  requireValue((data?.version===1 || data?.version===2) && ['esp','code'].includes(data.mode)
    && data.stats && typeof data.stats==='object' && !Array.isArray(data.stats),'Choose a GunKit project JSON file.');
  const controls={ 'mod-id':'id','editor-id':'editor',name:'name',author:'author','template-id':'codeTemplate',automatic:'automatic' };
  for (const key of [...Object.values(controls),'templateChoice','ammo']) {
    requireValue(typeof data[key]==='string' && data[key].length<=128,'Project settings have an invalid text field.');
  }
  requireValue(data.modVersion===undefined || (typeof data.modVersion==='string' && data.modVersion.length<=48),'Project settings have an invalid mod version.');
  requireValue(data.collisionMode===undefined || droppedCollisionModes.has(data.collisionMode),'Project settings have an invalid collision shape.');
  requireValue(data.ignoreResistance===undefined || ['','yes','no'].includes(data.ignoreResistance),'Project settings have an invalid weapon resistance flag.');
  for (const [key,raw] of Object.entries(data.stats)) {
    requireValue(Object.hasOwn(stats,key) && typeof raw==='string' && raw.length<=48 && (raw==='' || Number.isFinite(Number(raw))),'Project settings contain an invalid override.');
  }
  return controls;
}

async function loadRigState(state) {
  if (!state) return null;
  requireValue((state.model instanceof File || state.model===null) && (state.reference instanceof File || state.reference===null)
    && Array.isArray(state.groups) && Array.isArray(state.alignment) && state.alignment.length===rigAxes.length
    && state.alignment.every(value=>typeof value==='string' && value.length<=32) && state.offsets && typeof state.offsets==='object',
  'Invalid rig state in project.');
  const reference=state.reference ? await importRigReference(state.reference) : null;
  const original=reference?.nodes ?? emptyRigReference();
  const meshes=state.model ? await importRigModel(state.model) : [];
  requireValue(meshes.length===state.groups.length,'The model groups no longer match the project.');
  for (const [index,offset] of Object.entries(state.offsets)) {
    requireValue(/^[1-9]\d*$/.test(index) && original[Number(index)] && Array.isArray(offset) && offset.length===3
      && offset.every(v=>Number.isFinite(v) && Math.abs(v)<=1e8),'Project contains an invalid rig node position.');
  }
  for (const [index,group] of state.groups.entries()) {
    requireValue(Number.isInteger(group?.node) && original[group.node]
      && Number.isSafeInteger(group.materialId) && group.materialId>=0,'Project contains an invalid group assignment.');
    meshes[index].node=group.node;
    meshes[index].materialId=group.materialId;
  }
  return {state,reference,meshes,nodes:rigOffsetNodes(original,state.offsets)};
}

function installRigState(loaded) {
  const {state,reference,meshes,nodes}=loaded ?? {state:null,reference:null,meshes:[],nodes:emptyRigReference()};
  Object.assign(rigUi,{reference,meshes,nodes,modelFile:state?.model ?? null,referenceFile:state?.reference ?? null,
    filename:state?.model?.name ?? '',offsets:state?.offsets ?? {},selected:meshes[state?.selected] ? state.selected : meshes.length ? 0 : -1,
    moveNode:nodes[state?.moveNode] && state.moveNode>0 ? state.moveNode : 1});
  for (const [i,key] of rigAxes.entries()) $(`rig-${key}`).value=state?.alignment[i] ?? (i===0?'1':'0');
  for (const key of ['show-nodes','show-node-names','show-reference','material-preview','move-nodes']) {
    $(`rig-${key}`).checked=state ? Boolean(state.toggles?.[key]) : key==='show-nodes';
  }
  setLocalizedText($('rig-model-name'),rigUi.filename || message("ui.no-model-selected"));
  setLocalizedText($('rig-reference-name'),rigUi.referenceFile?.name || message("ui.standalone-root"));
  $('rig-clear-reference').hidden=$('rig-view-up-label').hidden=!reference;
  $('rig-view-up').value=Object.hasOwn(rigViewAxes,state?.viewUp) ? state.viewUp : rigReferenceUp;
  rigUi.viewport?.model(meshes);
  rigUi.viewport?.reference(reference);
  rigUi.viewport?.setViewUp(reference ? value('rig-view-up') : '+Z');
  rigRefreshSelection();
  rigStatus('');
}

function reloadedGameFile({key,size,name}) {
  return {name,size,arrayBuffer:()=>desktop.readGame(key,0,size),
    slice:(start=0,end=size)=>({arrayBuffer:()=>desktop.readGame(key,Math.min(start,size),Math.min(end,size))})};
}

async function restoreProjectGame(source) {
  const found=await desktop.restoreGame(source);
  if (!found) return null;
  const masterFile=reloadedGameFile(found.master);
  const master=await readMaster(masterFile);
  const gameData=found.archives ? {
    master:masterFile, archiveIndices:new Map(),
    paths:new Map(Object.entries(found.archives).filter(([,entry])=>entry).map(([name,entry])=>[name,reloadedGameFile(entry)])),
    hasLoose:async path=>Boolean(await desktop.gameFile(path,found.directory)),
    readLoose:async path=>{
      const file=await desktop.gameFile(path,found.directory);
      if (!file || file.size>referenceNifLimit) return null;
      return new File([await desktop.readGame(file.key,0,file.size)],file.name);
    },
  } : null;
  return { master,gameData,gameSource:source };
}

if (desktop?.pickGame) {
  const gameChoices=[['master-file',false],['game-data-folder',true]];
  for (const [id,folder] of gameChoices) {
    const input=$(id), label=input.parentElement;
    const button=document.createElement('button');
    button.type='button';
    button.className='file-button';
    setLocalizedText(button,message(label.querySelector('[data-l10n]').dataset.l10n));
    button.setAttribute('aria-describedby','master-help');
    label.replaceWith(button,input);
    input.hidden=true;
    button.onclick=async()=>{
      const buttons=$('master-block').querySelectorAll('button.file-button');
      for (const control of buttons) control.disabled=true;
      for (const [choice] of gameChoices) $(choice).disabled=true;
      try {
        const source=await desktop.pickGame(folder);
        if (!source) return;
        setLocalizedText($('master-status'),message("ui.reading-the-master"));
        const game=await restoreProjectGame(source);
        requireValue(game,'Choose the New Vegas Data folder containing FalloutNV.esm.');
        Object.assign(ui,game);
        await desktop.rememberGame?.(source).catch(()=>{});
        setLocalizedText($('master-status'),message("ui.size-playable-weapon-templates-found-value2",{size:ui.master.weapons.size,value2:(ui.gameData?message("ui.data-folder-selected"):'')}));
        selectTemplate();
        updateStats();
        updateSummary();
        status('');
      } catch (error) {
        setLocalizedText($('master-status'),ui.master ? message("ui.previous-master-still-loaded") : message("ui.no-master-loaded"));
        status(error.message,true);
      } finally {
        for (const control of buttons) control.disabled=false;
        for (const [choice] of gameChoices) $(choice).disabled=false;
      }
    };
  }
}

async function openProjectData(data, fromDesktop=false) {
  const controls=validateProjectSettings(data);
  const weaponFlags=validateWeaponFlags(data.weaponFlags);
  const customAmmo=loadCustomAmmo(data.customAmmo);
  const distribution=validateWorldRows(data.distribution ?? []);
  let activeRig=null, game=null, gameMissing=false;
  let gunMods=await loadProjectGunMods();
  let scope=emptyGunScope();
  const applied={};
  if (data.version===2) {
    requireValue(fromDesktop,'Open this project with the GunKit desktop app to load its assets.');
    data=await readDesktopAssets(data);
    const {assets,materials,draft}=data;
    const isFile=file=>file instanceof File;
    requireValue(assets && ['first','third'].every(key=>assets[key]===null || isFile(assets[key]))
      && ['fp','tp','textures'].every(key=>Array.isArray(assets[key]))
      && ['fp','tp'].every(key=>assets[key].every(clip=>isFile(clip?.file) && typeof clip.name==='string'))
      && assets.textures.every(entry=>isFile(entry?.file) && typeof entry.path==='string' && entry.path.startsWith('textures/'))
      && Array.isArray(materials) && materials.every(pair=>Array.isArray(pair) && Number.isSafeInteger(pair[0]) && pair[0]>0
        && typeof pair[1]?.path==='string' && pair[1].nifSlots && Array.isArray(pair[1].entries)
        && pair[1].entries.every(entry=>isFile(entry?.file) && typeof entry.path==='string' && entry.path.startsWith('textures/')))
      && draft?.settings?.files && Object.values(draft.settings.files).every(isFile),'Invalid texture, mesh, or animation slots in project.');
    activeRig=await loadRigState(data.rig);
    gunMods=await loadProjectGunMods(data.gunMods);
    scope=await loadProjectGunScope(data.gunScope);
    for (const side of ['first','third']) {
      if (data.applied?.[side]) {
        requireValue(isFile(assets[side]),'The project is missing an applied mesh.');
        applied[side]=await loadRigState(data.applied[side]);
        const alignment=applied[side].state.alignment.map(Number);
        requireValue(alignment.every(v=>Number.isFinite(v) && Math.abs(v)<=1e8)
          && alignment[0]>=0.000001 && alignment[0]<=1000000,'Invalid applied mesh alignment.');
      }
    }
    if (data.gameSource) {
      if (ui.master && ui.gameSource?.master===data.gameSource.master && ui.gameSource.folder===data.gameSource.folder) {
        game={master:ui.master,gameData:ui.gameData,gameSource:ui.gameSource};
      } else {
        try { game=await restoreProjectGame(data.gameSource); } catch { /* The user can choose the local game again. */ }
      }
      gameMissing=!game;
    }
  }
  const weaponSounds=loadWeaponSoundSettings(data.weaponSounds);
  weaponVfxUi.slots=loadWeaponVfxSettings(data.weaponVfx);
  setLocalizedText($('vfx-status'),'');
  stopWeaponSound();
  Object.assign(weaponSoundUi,{slots:weaponSounds,clip:'fire-2d'});
  for (const [id,key] of Object.entries(controls)) $(id).value=data[key];
  Object.assign(ammoUi,{choice:data.ammo,custom:customAmmo,selected:null});
  $('mod-version').value=data.modVersion ?? '1.0.0';
  $('collision-mode').value=data.collisionMode ?? 'hull';
  $('ignore-resistance').value=data.ignoreResistance ?? '';
  for (const {id} of weaponFlagSpecs) $(`flag-${id}`).value=weaponFlags[id] ?? '';
  document.querySelector(`input[name=mode][value=${data.mode}]`).checked=true;
  ui.stats=data.stats;
  worldSpawning.rows=distribution;
  worldSpawning.traderSelection.clear();
  ui.template=data.templateChoice;
  if (data.version===2) {
    if (game) Object.assign(ui,game);
    setLocalizedText($('master-status'),ui.master ? message("ui.size-playable-weapon-templates-found-value2",{size:ui.master.weapons.size,value2:(ui.gameData?message("ui.data-folder-selected"):'')}) : message("ui.no-master-loaded"));
  }
  for (const side of ['first','third']) ui[side]=data.assets?.[side] ?? null;
  for (const slot of ['textures','fp','tp']) ui[slot]=data.assets?.[slot] ?? [];
  ui.rigExports={}; ui.rigSnapshots={};
  resetTextureMaterials();
  textureUi.nextId=1;
  if (data.version===2) {
    ui.materials=new Map(data.materials);
    textureUi.nextId=Math.max(0,...ui.materials.keys())+1;
    setTextureDraft(data.draft.settings,ui.materials.has(data.draft.editId) ? data.draft.editId : 0);
    textureUi.autoPath=Boolean(data.draft.autoPath);
    renderTextureLibrary();
    for (const [side,rig] of Object.entries(applied)) {
      const [s,x,y,z,rx,ry,rz]=rig.state.alignment.map(Number);
      const placement={p:[x,y,z],r:rigEuler(...[rx,ry,rz].map(v=>v*Math.PI/180)),s};
      ui.rigExports[side]=rigExport(ui[side].name,placement,rig.nodes,rig.meshes);
      ui.rigSnapshots[side]=rig.state;
    }
  }
  installRigState(activeRig);
  gunModUi.slots=gunMods;
  gunModUi.scope=scope;
  gunModUi.slot=0;
  Object.assign(gunModUi,{scene:null,positioned:null,moveNode:-1,meshes:[],group:0});
  gunModUi.viewport?.model([]);
  gunModUi.viewport?.reference(null);
  for (const id of ['mod-file','rig-file']) {
    const row=$(id);
    if (!row.hidden) {
      URL.revokeObjectURL(row.querySelector('a').href);
      row.querySelector('a').href='#';
      row.hidden=true;
    }
  }
  renderGunMods();
  selectTemplate();
  updateMeshes();
  updateClips('fp');
  updateClips('tp');
  updateMode();
  chooseTab($('tab-setup'));
  if (fromDesktop) await desktop.finishOpen(data.version===2);
  if (game?.gameSource) await desktop.rememberGame?.(game.gameSource).catch(()=>{});
  status(gameMissing ? message("ui.project-and-assets-opened-choose-the-new")
    : data.version===2 ? message("ui.project-and-assets-opened") : message("ui.project-settings-opened-reattach-assets-saved-separately"));
}

async function projectAction(action) {
  if (projectBusy) return;
  closeSaveOptions();
  if (rigUi.loading || gunModUi.loading || templateUnpack.busy || ui.exportInProgress || ui.textureConverting || fileOptions.some(id=>$(id).disabled)) {
    status(message("ui.wait-for-the-current-import-or-conversion"),true);
    return;
  }
  projectBusy=true;
  document.querySelector('.layout').inert=true;
  const buttons=['save-project','save-project-options','save-project-as','open-project','new-project'];
  for (const id of buttons) $(id).disabled=true;
  $('saved-projects').disabled=true;
  try { await action(); }
  catch (error) { status(error.message,true); }
  finally {
    projectBusy=false;
    document.querySelector('.layout').inert=false;
    for (const id of buttons) $(id).disabled=false;
    $('saved-projects').disabled=$('saved-projects').options.length<2;
    syncProjectStatus();
  }
}

function projectDialog(dialog) {
  return new Promise(resolve=>{
    dialog.returnValue='cancel';
    dialog.addEventListener('close',()=>resolve(dialog.returnValue),{once:true});
    dialog.showModal();
  });
}

async function refreshSavedProjects() {
  if (!desktop?.projectLibrary) return null;
  const library=await desktop.projectLibrary().catch(()=>null);
  if (!library) return null;
  const projects=library.projects ?? [], picker=$('saved-projects');
  const labels=projects.map(({name,folder})=>`${name} · ${folder}`);
  const counts=new Map();
  for (const label of labels) counts.set(label,(counts.get(label) ?? 0)+1);
  picker.replaceChildren(localizedOption(projects.length ? message("ui.choose-a-project") : message("ui.no-saved-projects-yet"),''),
    ...projects.map(({path},i)=>{
      const label=labels[i];
      const folderPath=path.replace(/[\\/][^\\/]+$/,'');
      return new Option(counts.get(label)>1 ? `${label} · ${folderPath}` : label,path);
    }));
  picker.disabled=projectBusy || !projects.length;
  $('saved-projects-label').hidden=false;
  return library;
}

async function saveCurrentProject(saveAs=false) {
  if (desktop) {
    if (!await writeDesktopProject(saveAs)) return false;
    markProjectClean();
    await refreshSavedProjects();
    return true;
  }
  const settings=projectSettings();
  const data={version:1,...settings,distribution:validateWorldRows(settings.distribution)};
  download(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}),'gunkit-project.json');
  status(message("ui.project-settings-saved-open-gunkit-desktop-to"));
  const hasAssets=!!ui.first || !!ui.third || ui.textures.length || ui.fp.length || ui.tp.length || ui.materials.size
    || Object.values(weaponSoundUi.slots).some(sound=>sound instanceof File)
    || Object.values(weaponVfxUi.slots).some(choice=>choice instanceof File)
    || Object.keys(textureUi.files).length || rigUi.modelFile || rigUi.referenceFile || gunModUi.scope.overlay
    || gunModUi.slots.some(mod=>mod.file || mod.enabled);
  if (hasAssets) return false;
  markProjectClean();
  return true;
}

async function maySwitchProject() {
  if (projectFingerprint()===projectBaseline) return true;
  setLocalizedText($('project-unsaved-message'),message("ui.save-your-changes-to-value1-before-switching",{value1:(value('name') || message("ui.untitled-project"))}));
  const choice=await projectDialog($('project-unsaved-dialog'));
  if (choice==='save') return saveCurrentProject();
  return choice==='discard';
}

async function openDesktopProject(read) {
  if (!await maySwitchProject()) return;
  const contents=await read();
  if (contents===null) return;
  await openProjectData(JSON.parse(contents),true);
  markProjectClean();
  await refreshSavedProjects();
}

$('save-project').onclick=()=>projectAction(saveCurrentProject);
const saveOptions=$('save-project-options');
const saveDropdown=$('save-project-dropdown');
const saveAsButton=$('save-project-as');
const saveGroup=saveOptions.parentElement;
saveOptions.hidden=!desktop?.beginSaveAs;

function closeSaveOptions() {
  saveDropdown.hidden=true;
  saveOptions.setAttribute('aria-expanded','false');
}

saveOptions.onclick=()=>{
  if (!saveDropdown.hidden) {
    closeSaveOptions();
    return;
  }
  saveDropdown.hidden=false;
  saveOptions.setAttribute('aria-expanded','true');
  saveAsButton.focus();
};
saveGroup.addEventListener('keydown',event=>{
  if (event.key!=='Escape' || saveDropdown.hidden) return;
  event.preventDefault();
  closeSaveOptions();
  saveOptions.focus();
});
saveGroup.addEventListener('focusout',event=>{
  if (!saveGroup.contains(event.relatedTarget)) closeSaveOptions();
});
document.addEventListener('click',event=>{
  if (!saveGroup.contains(event.target)) closeSaveOptions();
});
saveAsButton.onclick=async()=>{
  await projectAction(()=>saveCurrentProject(true));
  if (document.activeElement===document.body) saveOptions.focus();
};
$('open-project').onclick=()=>{
  if (!desktop) { $('project-file').click(); return; }
  projectAction(()=>openDesktopProject(()=>desktop.openProject()));
};
$('saved-projects').onchange=event=>{
  const path=event.target.value;
  event.target.value='';
  if (path) projectAction(()=>openDesktopProject(()=>desktop.openSavedProject(path)));
};
$('project-file').onchange=event=>{
  const file=event.target.files[0];
  event.target.value='';
  if (file) projectAction(async()=>{
    if (!await maySwitchProject()) return;
    requireValue(file.size<=16384,'Project settings file is too large for the browser editor.');
    await openProjectData(JSON.parse(await file.text()));
    markProjectClean();
  });
};

$('new-project').onclick=()=>projectAction(async()=>{
  const templates=ui.master ? [...ui.master.weapons.values()].sort((a,b)=>a.name.localeCompare(b.name) || a.id-b.id) : [];
  $('new-project-template').replaceChildren(localizedOption(message("ui.blank-project"),''),...templates.map(weapon=>new Option(
    `${weapon.name} · ${weapon.editor} · ${hex(weapon.id)}`,hex(weapon.id,1))));
  setLocalizedText($('new-project-game-hint'),ui.master ? message("ui.your-loaded-game-files-will-stay-available")
    : message("ui.load-falloutnv-esm-in-setup-to-choose"));
  if (await projectDialog($('new-project-dialog'))!=='create' || !await maySwitchProject()) return;
  const templateChoice=value('new-project-template');
  const weapon=ui.master?.weapons.get(Number.parseInt(templateChoice,16));
  if (desktop) {
    requireValue(desktop.resetProject,'Creating a new project requires the current GunKit desktop host.');
    await desktop.resetProject();
  }
  await openProjectData({version:1,mode:'esp',id:'',editor:'',name:weapon?.name ?? 'Untitled project',
    author:'Mod author',ammo:'',automatic:'',codeTemplate:templateChoice,templateChoice,stats:{}});
  markProjectClean();
  status(message("ui.new-project-created"));
});

markProjectClean();
document.addEventListener('input',syncProjectStatus);
setInterval(syncProjectStatus,450);
if (desktop?.projectLibrary) projectAction(async()=>{
  const library=await refreshSavedProjects();
  if (!library?.game || ui.master) return;
  try {
    const game=await restoreProjectGame(library.game);
    requireValue(game,'The saved game location is unavailable.');
    Object.assign(ui,game);
    setLocalizedText($('master-status'),message("ui.size-playable-weapon-templates-found-value2",{size:ui.master.weapons.size,value2:(ui.gameData?message("ui.data-folder-selected"):'')}));
    selectTemplate();
    updateStats();
    updateSummary();
  } catch {
    status(message("ui.choose-the-new-vegas-data-folder-to"),true);
  }
});
