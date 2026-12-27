'use strict';

const textureUi = { files:{}, editId:0, autoPath:true, nextId:1, converting:false, job:0, rows:new Map() };

function textureStatus(message,failed=false) {
  $('texture-status').textContent=message;
  $('texture-status').dataset.error=String(failed);
}

function weaponTexturePath() {
  const id=value('mod-id');
  if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(id) || !portableFilename(id,'')) return '';
  const stem=value('name').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
    .replace(/[^a-z0-9]+/g,'-').replace(/^-+/,'').slice(0,80).replace(/-+$/,'');
  const filename=stem && portableFilename(`${stem}.dds`,'.dds') ? `${stem}.dds` : `${id}.dds`;
  return `textures/weapons/${id}/${filename}`;
}

function initializeTexturePath() {
  if (textureUi.autoPath) $('texture-diffuse-path').value=weaponTexturePath();
  renderTextureRows();
}

function renderTextureRows() {
  const pbr=$('texture-pbr').checked;
  $('texture-authored').hidden=!pbr;
  let paths={};
  try { paths=textureMaterialPaths(value('texture-diffuse-path')); } catch { /* Incomplete input while editing. */ }
  for (const [id,keys] of [['texture-classic-count',classicExtraKeys],['texture-pbr-count',pbrExtraKeys]]) {
    const count=keys.filter(key=>textureUi.files[key]).length;
    $(id).textContent=count ? ` · ${count} selected` : '';
  }
  for (const [key,{name,clear,output,input}] of textureUi.rows) {
    const file=textureUi.files[key];
    const hasOutput = file || (key==='normal'&&textureUi.files.specular) || (key==='orm'&&['occlusion','roughness','metallic'].some(k=>textureUi.files[k]));
    output.textContent=hasOutput ? paths[key] || '' : '';
    name.textContent=file?.name || materialSlots[key].note || '';
    clear.hidden=!file;
    input.disabled=key in authoredTextureSlots && !pbr;
  }
}

function renderTextureLibrary() {
  const list=$('texture-library');
  $('texture-zip').disabled=textureUi.converting||!ui.materials.size;
  if (!ui.materials.size) {
    const empty=document.createElement('li');
    empty.textContent='No converted materials'; empty.className='muted'; list.replaceChildren(empty);
    return;
  }
  list.replaceChildren(...[...ui.materials].map(([id,material])=>{
    const row=document.createElement('li'), text=document.createElement('div'), code=document.createElement('code'), detail=document.createElement('small');
    const actions=document.createElement('div'), edit=document.createElement('button'), remove=document.createElement('button');
    code.textContent=material.path;
    detail.textContent=`${material.entries.length} DDS file${material.entries.length===1?'':'s'} · ${material.nifSlots.pbr?'Classic + PBR':'Classic'}`;
    text.append(code,detail);
    actions.className='actions';
    edit.type=remove.type='button'; edit.className=remove.className='quiet';
    edit.textContent='Edit'; remove.textContent='Remove';
    edit.setAttribute('aria-label',`Edit ${material.path}`);
    remove.setAttribute('aria-label',`Remove ${material.path}`);
    edit.onclick=()=>{ if (!textureUi.converting) setTextureDraft(material.settings,id); };
    remove.onclick=()=>{
      if (textureUi.converting) return;
      ui.materials.delete(id); ui.textureRevision++;
      if (textureUi.editId===id) setTextureDraft();
      renderTextureLibrary();
      textureStatus(`Removed ${material.path} from the mod export.`);
    };
    actions.append(edit,remove);row.append(text,actions);
    return row;
  }));
}

function setTextureDraft(settings,id=0) {
  textureUi.editId=id;
  textureUi.autoPath=!settings;
  textureUi.files={...settings?.files};
  $('texture-diffuse-path').value=settings?.path || '';
  $('texture-pbr').checked=settings?.pbr ?? false;
  $('texture-normal-orientation').value=settings?.flip?'up':'down';
  $('texture-specular-alpha').checked=settings?.specularAlpha ?? true;
  $('texture-convert').textContent=id?'Convert & update material':'Convert & add material';
  initializeTexturePath();
  textureStatus('');
}

function resetTextureMaterials() {
  textureUi.job++;
  textureUi.converting=ui.textureConverting=false;
  refreshModExportButton();
  ui.materials.clear(); ui.textureRevision++;
  $('texture-form').disabled=$('texture-new').disabled=$('texture-convert').disabled=false;
  const download=$('texture-zip-file');
  if (!download.hidden) URL.revokeObjectURL(download.querySelector('a').href);
  download.hidden=true;
  setTextureDraft();
  renderTextureLibrary();
}

function populateMaterialSlots(slots,target) {
  for (const [key,spec] of Object.entries(slots)) {
    const row=document.createElement('div'), desc=document.createElement('div');
    const title=document.createElement('h4'), name=document.createElement('small'), output=document.createElement('code');
    const button=document.createElement('label'), input=document.createElement('input'), clear=document.createElement('button');
    row.className='texture-row'; title.textContent=spec.label;
    output.className='texture-output';
    button.className='file-button';button.textContent='Choose file';
    input.type='file'; input.accept=key==='cube'?'.dds':key==='specular'||['occlusion','roughness','metallic'].includes(key)?'.png,.jpg,.jpeg,.webp':'.png,.jpg,.jpeg,.webp,.dds';
    input.setAttribute('aria-label',`Choose ${spec.label}`);
    clear.type='button';clear.className='quiet';clear.textContent='Remove';clear.setAttribute('aria-label',`Remove ${spec.label}`);
    input.onchange=(event)=>{
      const file=event.target.files[0];
      event.target.value='';
      if (!file) return;
      textureUi.files[key]=file;
      renderTextureRows();
    };
    clear.onclick=()=>{delete textureUi.files[key];renderTextureRows();input.focus();};
    desc.append(title,name,output); button.append(input); row.append(desc,button,clear); target.append(row);
    textureUi.rows.set(key,{name,output,clear,input});
  }
}

const classicExtraKeys=['glow','height','cube','envMask'];
const pbrExtraKeys=['occlusion','roughness','metallic','pbrNormal','pbrHeight'];
for (const [slots,keys,main,extra] of [
  [classicTextureSlots,classicExtraKeys,'texture-classic','texture-classic-extras'],
  [authoredTextureSlots,pbrExtraKeys,'texture-pbr-slots','texture-pbr-extras'],
]) {
  populateMaterialSlots(Object.fromEntries(Object.entries(slots).filter(([key])=>!keys.includes(key))),$(main));
  populateMaterialSlots(Object.fromEntries(keys.map(key=>[key,slots[key]])),$(extra));
}
$('texture-pbr').onchange=renderTextureRows;
$('texture-diffuse-path').oninput=()=>{textureUi.autoPath=false;renderTextureRows();};
$('texture-use-name').onclick=()=>{
  const path=weaponTexturePath();
  if (!path) { textureStatus('Enter a valid Mod ID in Setup to use the weapon name.',true); return; }
  textureUi.autoPath=true;
  initializeTexturePath();
  textureStatus('');
};
$('texture-new').onclick=()=>{setTextureDraft();$('texture-diffuse-path').focus();$('texture-diffuse-path').select();};
$('texture-convert').onclick=async()=>{
  const job=++textureUi.job;
  const settings={path:value('texture-diffuse-path'),pbr:$('texture-pbr').checked,flip:value('texture-normal-orientation')==='up',specularAlpha:$('texture-specular-alpha').checked,files:{...textureUi.files}};
  const editId=textureUi.editId;
  textureUi.converting=ui.textureConverting=true;
  refreshModExportButton();
  $('texture-zip').disabled=true;
  $('texture-form').disabled=$('texture-new').disabled=$('texture-convert').disabled=true;
  try {
    const material=await convertTextureMaterial(settings,(message)=>{if (job===textureUi.job) textureStatus(message);});
    if (job!==textureUi.job) return;
    const taken = new Set([...ui.materials].filter(([id])=>id!==editId).flatMap(([,m])=>m.entries.map(e=>e.path.toLowerCase())));
    const conflict = material.entries.find(entry=>taken.has(entry.path.toLowerCase()));
    requireValue(!conflict,`A converted material already contains ${conflict?.path}. Edit the existing material or choose a different diffuse path.`);
    requireValue(![...ui.materials].some(([id,m])=>id!==editId && m.path.toLowerCase()===material.path.toLowerCase()),'Edit the existing material with this diffuse path, or use a different path.');
    const id=editId||textureUi.nextId++;
    material.settings=settings;
    ui.materials.set(id,material); ui.textureRevision++;
    setTextureDraft(settings,id);
    renderTextureLibrary();
    textureStatus(`${material.entries.length} DDS file${material.entries.length===1?'':'s'} ready. The material is available in the rigging window and Full weapon mod ZIP.`);
  } catch(error) { if (job===textureUi.job) textureStatus(error.message,true); }
  finally {
    if (job===textureUi.job) {
      textureUi.converting=ui.textureConverting=false;
      refreshModExportButton();
      $('texture-zip').disabled=!ui.materials.size;
      $('texture-form').disabled=$('texture-new').disabled=$('texture-convert').disabled=false;
    }
  }
};
$('texture-zip').onclick=async()=>{
  $('texture-zip').disabled=true;
  try {
    const entries=[...ui.materials.values()].flatMap(material=>material.entries.map(({path,file})=>[path,file]));
    const file=await archive(entries);
    presentDownload('texture-zip-file',file,'nvforever-textures.zip',textureStatus);
    textureStatus('Textures ZIP ready.');
  } catch(error) { textureStatus(error.message,true); }
  finally { $('texture-zip').disabled=!ui.materials.size; }
};
renderTextureRows();
renderTextureLibrary();
