'use strict';

const templateUnpack = {directory:null, busy:false, revision:0, scopes:[], scopeScan:0, onScopesChanged:null};
const canChooseExtractionFolder = Boolean(window.gunKitDesktop?.pickExtractionFolder)
  || (window.top === window && typeof window.showDirectoryPicker === 'function');

function templateUnpackStatus(message, failed=false) {
  const status=$('template-unpack-status');
  setLocalizedText(status,message);
  status.dataset.error=String(failed);
}

function templateUnpackSelection() {
  const weapon=ui.master?.weapons.get(Number.parseInt(ui.template,16));
  if (!ui.gameData || !weapon) return null;
  const firstPerson=value('template-nif-view')==='first';
  return {gameData:ui.gameData, path:weaponReferencePath(ui.master,weapon,firstPerson), directory:templateUnpack.directory};
}

function updateTemplateUnpackControls() {
  const {directory,busy}=templateUnpack;
  $('template-unpack').disabled=busy || !ui.gameData || !ui.master?.weapons.has(Number.parseInt(ui.template,16));
  $('template-nif-view').disabled=busy;
  $('scope-unpack').disabled=busy || !canChooseExtractionFolder || !ui.gameData || !ui.master?.scopeOverlays.size;
  $('template-extraction-folder').hidden=!canChooseExtractionFolder;
  $('template-extraction-folder').disabled=busy;
  $('template-clear-folder').hidden=!directory;
  $('template-clear-folder').disabled=busy;
  $('template-folder-name').hidden=!directory;
  setLocalizedText($('template-folder-name'),directory ? message("ui.extraction-folder-name",{name:directory.name}) : '');
}

async function refreshScopeOverlays() {
  const revision=++templateUnpack.scopeScan;
  const {directory}=templateUnpack;
  const {master,gameData}=ui;
  const paths=[];
  for (const path of master?.scopeOverlays ?? []) {
    if (revision!==templateUnpack.scopeScan) return;
    try {
      if (await unpackedTemplateLocation(gameData,path,directory)) paths.push(path);
    } catch { /* The extraction folder may no longer be readable. */ }
  }
  if (revision!==templateUnpack.scopeScan) return;
  templateUnpack.scopes=paths.sort();
  templateUnpack.onScopesChanged?.();
}

async function chooseTemplateExtractionFolder() {
  return window.gunKitDesktop?.pickExtractionFolder
    ? window.gunKitDesktop.pickExtractionFolder()
    : window.showDirectoryPicker({mode:'readwrite', id:'nvforever-template-nifs'});
}

function scopeUnpackStatus(message,failed=false) {
  const output=$('scope-unpack-status');
  output.hidden=false;
  setLocalizedText(output,message);
  output.dataset.error=String(failed);
}

function clearTemplateNifDownload() {
  const row=$('template-nif-file');
  if (!row.hidden) URL.revokeObjectURL(row.querySelector('a').href);
  row.hidden=true;
}

async function refreshTemplateUnpack() {
  const revision=++templateUnpack.revision;
  clearTemplateNifDownload();
  updateTemplateUnpackControls();
  if (templateUnpack.busy) return;
  try {
    const selection=templateUnpackSelection();
    if (!selection) {
      templateUnpackStatus(ui.gameData ? message('template.select') : message('template.choose-data'));
      return;
    }
    const {gameData,path,directory}=selection;
    templateUnpackStatus(message('template.checking'));
    const existing=await unpackedTemplateLocation(gameData,path,directory);
    if (revision!==templateUnpack.revision) return;
    templateUnpackStatus(existing ? message('template.already-unpacked',{path:existing}) : message('template.no-loose-copy',{path}));
  } catch (error) {
    if (revision===templateUnpack.revision) templateUnpackStatus(error.message,true);
  } finally {
    if (revision===templateUnpack.revision) await refreshScopeOverlays();
  }
}

$('template-nif-view').onchange=refreshTemplateUnpack;
$('template-clear-folder').onclick=()=>{
  templateUnpack.directory=null;
  refreshTemplateUnpack();
};
$('template-extraction-folder').onclick=async()=>{
  templateUnpack.busy=true;
  updateTemplateUnpackControls();
  let failure;
  try {
    const picked=await chooseTemplateExtractionFolder();
    if (picked) templateUnpack.directory=picked;
  } catch (error) {
    if (error.name!=='AbortError') failure=message('template.folder-failed');
  } finally {
    templateUnpack.busy=false;
    await refreshTemplateUnpack();
    if (failure) templateUnpackStatus(failure,true);
  }
};

$('template-unpack').onclick=async()=>{
  const revision=++templateUnpack.revision;
  templateUnpack.busy=true;
  updateTemplateUnpackControls();
  try {
    const {gameData,path,directory}=templateUnpackSelection();
    templateUnpackStatus(message('template.checking'));
    const existing=await unpackedTemplateLocation(gameData,path,directory);
    if (revision!==templateUnpack.revision) return;
    if (existing) {
      templateUnpackStatus(message('template.already-unpacked',{path:existing}));
      return;
    }
    templateUnpackStatus(message('template.extracting'));
    const {file}=await loadTemplateNif(gameData,path);
    if (revision!==templateUnpack.revision) return;
    if (directory) {
      try {
        const created=await saveExtractedTemplate(directory,path,file);
        if (revision===templateUnpack.revision) {
          templateUnpackStatus(message(created ? 'template.extracted-to' : 'template.already-unpacked',{path:`${directory.name}/${path}`}));
        }
      } catch {
        if (revision!==templateUnpack.revision) return;
        presentDownload('template-nif-file',file,file.name,templateUnpackStatus,false);
        templateUnpackStatus(message('template.write-failed'),true);
      }
    } else {
      presentDownload('template-nif-file',file,file.name,templateUnpackStatus,false);
      templateUnpackStatus(message('template.ready'));
    }
  } catch (error) {
    if (revision===templateUnpack.revision) templateUnpackStatus(error.message,true);
  } finally {
    templateUnpack.busy=false;
    if (revision===templateUnpack.revision) {
      updateTemplateUnpackControls();
      await refreshScopeOverlays();
    }
    else refreshTemplateUnpack();
  }
};

$('scope-unpack').onclick=async()=>{
  const {master,gameData}=ui;
  templateUnpack.busy=true;
  updateTemplateUnpackControls();
  try {
    const folder=templateUnpack.directory ?? await chooseTemplateExtractionFolder();
    if (!folder) return;
    templateUnpack.directory=folder;
    let created=0, existing=0, failed=0;
    for (const path of master.scopeOverlays) {
      scopeUnpackStatus(message('template.checking-overlay',{name:path.split('/').at(-1)}));
      try {
        if (await unpackedTemplateLocation(gameData,path,folder)) {
          existing++;
          continue;
        }
        const {file}=await loadTemplateNif(gameData,path);
        await validateNetImmerse(file,'.nif');
        if (await saveExtractedTemplate(folder,path,file)) created++;
        else existing++;
      } catch {
        failed++;
      }
    }
    const unavailable=failed ? message('template.unavailable-overlays',{count:failed}) : '';
    scopeUnpackStatus(message('template.overlays-summary',{created,existing,unavailable}),!created && !existing);
  } catch (error) {
    if (error.name!=='AbortError') scopeUnpackStatus(error.message,true);
  } finally {
    templateUnpack.busy=false;
    await refreshTemplateUnpack();
  }
};

refreshTemplateUnpack();
