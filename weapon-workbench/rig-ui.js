'use strict';

const rigUi = { meshes:[], nodes:emptyRigReference(), selected:-1, viewport:null, initialized:false, loading:0,
  filename:'', reference:null, modelFile:null, referenceFile:null, offsets:{}, moveNode:1 };
const rigAxes = ['scale','x','y','z','rx','ry','rz'];
let clearRigMeshMode=()=>{};

function readRigAlignment(prefix) {
  return rigAxes.map((key,i)=>{
    const number=$(`${prefix}-${key}`).valueAsNumber;
    return Number.isFinite(number) ? number : i===0 ? 1 : 0;
  });
}

function writeRigAlignment(prefix,index,number) {
  const field=$(`${prefix}-${rigAxes[index]}`);
  field.value=String(Number(number.toPrecision(9)));
  field.dispatchEvent(new Event('input'));
}

function rigStatus(message, failed=false) {
  setLocalizedText($('rig-status'),message);
  $('rig-status').dataset.error = String(failed);
}

function rigPlacement(strict=false) {
  return rigAlignment(rigAxes.map(id => $(`rig-${id}`).valueAsNumber),strict);
}

function rigAlignment(numbers,strict=false) {
  const valid = numbers.every(v => Number.isFinite(v) && Math.abs(v) <= 1e8) && numbers[0] >= 0.000001 && numbers[0] <= 1000000;
  if (!valid && strict) throw new Error('Enter finite alignment values and a scale between 0.000001 and 1,000,000.');
  if (!valid) return rigTransform();
  const [s,x,y,z,rx,ry,rz] = numbers;
  return {p:[x,y,z],r:rigEuler(...[rx,ry,rz].map(v => v*Math.PI/180)),s};
}

function rigMaterialOptions(selected) {
  const options=[localizedOption(message("ui.none"),''),...[...ui.materials].map(([id,material])=>new Option(material.path,String(id)))];
  if (selected && !ui.materials.has(selected)) options.push(localizedOption(message("ui.removed-material"),String(selected)));
  return options;
}

function resolveRigMaterial(mesh,materials=ui.materials) {
  if (!mesh.materialId) return mesh;
  const material=materials.get(mesh.materialId);
  requireValue(material,`${mesh.name} uses a removed texture material. Reassign it in the mesh editor.`);
  return {...mesh,...material.nifSlots};
}

function rigRefreshPreview() {
  const showNodes=$('rig-show-nodes').checked;
  const names=$('rig-show-node-names');
  names.disabled=!showNodes || !rigUi.reference;
  const moving=$('rig-move-nodes').checked && !$('rig-move-nodes').disabled;
  setLocalizedText($('rig-view-hint'),moving ? message("ui.click-a-node-to-select-it-drag")
    : message("ui.drag-to-orbit-scroll-to-zoom-click"));
  rigUi.viewport?.update({ nodes:rigUi.nodes, meshes:rigUi.meshes, placement:rigPlacement(), selected:rigUi.selected,
    highlighted:rigUi.meshes[rigUi.selected]?.node ?? -1, showNodes, showNodeNames:names.checked && !names.disabled,
    showReference:$('rig-show-reference').checked, moveNode:moving ? rigUi.moveNode : -1,
    materials:$('rig-material-preview').checked ? ui.materials : null });
}

function rigOffsetNodes(reference, offsets) {
  const nodes=[];
  for (const [index, base] of reference.entries()) {
    const local={...base.local,p:rigAdd(base.local.p,offsets[index] ?? [0,0,0])};
    nodes.push({...base,bind:base.world,local,world:composeRigTransform(nodes[base.parent]?.world ?? rigTransform(),local)});
  }
  return nodes;
}

function selectMoveNode(index) {
  rigUi.moveNode=index;
  $('rig-move-node').value=String(index);
  rigRefreshPreview();
}

function moveRigNode(index, delta) {
  const parent=rigUi.nodes[rigUi.nodes[index].parent].world;
  const local=rigScale(rigMul(rigTranspose(parent.r),delta),1/parent.s);
  const offset=rigAdd(rigUi.offsets[index] ?? [0,0,0],local);
  if (!offset.every(value=>Number.isFinite(value) && Math.abs(value)<=1e8)) return;
  rigUi.offsets[index]=offset;
  rigUi.nodes=rigOffsetNodes(rigUi.reference.nodes,rigUi.offsets);
  rigRefreshPreview();
}

function rigRefreshButtons() {
  const disabled = !rigUi.meshes.length || rigUi.loading > 0;
  $('rig-download').disabled=disabled;
  const template = selectedRigTemplate();
  $('rig-load-template').disabled=rigUi.loading>0 || !ui.gameData || !template;
  $('rig-reference').disabled=rigUi.loading>0;
  $('rig-clear-reference').disabled=rigUi.loading>0;
  $('rig-template-view').disabled=rigUi.loading>0;
  setLocalizedText($('rig-template-source'),!ui.gameData ? message("ui.choose-the-game-data-folder-in-setup")
    : template ? template.name : message("ui.choose-a-template-weapon-in-setup"));
  $('rig-apply-third').disabled=$('rig-apply-first').disabled=$('rig-apply-both').disabled=disabled || mode() !== 'esp';
}

function selectedRigTemplate() {
  return ui.master?.weapons.get(Number.parseInt(ui.template,16));
}

function rigRefreshSelection(rebuild=true) {
  const {meshes,nodes,selected} = rigUi, mesh = meshes[selected];
  if (rebuild) {
    const buttons = meshes.map((group,i) => {
      const li=document.createElement('li'), button=document.createElement('button'), detail=document.createElement('small');
      button.type='button';
      setLocalizedText(button,group.name);
      setLocalizedText(detail,message("ui.value1-tris-value2",{value1:group.indices.length/3,value2:(nodes[group.node].name || message("ui.node-source",{source:nodes[group.node].source}))}));
      button.append(detail);
      button.setAttribute('aria-pressed',String(i===selected));
      button.onclick=() => { rigUi.selected=i; rigRefreshSelection(false); };
      li.append(button);
      return li;
    });
    if (!buttons.length) {
      const li=document.createElement('li'); setLocalizedText(li,message("ui.no-groups-yet")); li.className='muted'; buttons.push(li);
    }
    $('rig-groups').replaceChildren(...buttons);
  } else {
    $('rig-groups').querySelectorAll('button').forEach((b,i) => b.setAttribute('aria-pressed',String(i===selected)));
  }
  $('rig-assignment').hidden=!mesh;
  if (mesh) {
    setLocalizedText($('rig-selection'),mesh.name);
    $('rig-parent').replaceChildren(...nodes.map((node,i) => new Option(`${'\u00a0\u00a0'.repeat(Math.min(node.depth,10))}${node.name || 'Unnamed node'} · #${node.source}`, String(i))));
    $('rig-parent').value=String(mesh.node);
    $('rig-material').replaceChildren(...rigMaterialOptions(mesh.materialId));
    $('rig-material').value=mesh.materialId ? String(mesh.materialId) : '';
  }
  if (rebuild) $('rig-move-node').replaceChildren(...nodes.slice(1).map((node,i)=>localizedOption(node.name || message("ui.node-source-2",{source:node.source}),String(i+1))));
  $('rig-move-nodes').disabled=nodes.length<2;
  $('rig-move-label').hidden=$('rig-move-nodes').disabled || !$('rig-move-nodes').checked;
  $('rig-move-node').value=String(rigUi.moveNode);
  const hasWireframe=Boolean(rigUi.reference?.wireframes.length);
  $('rig-show-reference').disabled=!hasWireframe;
  $('rig-empty').hidden=meshes.length>0 || (hasWireframe && $('rig-show-reference').checked);
  rigRefreshPreview();
  rigRefreshButtons();
}

$('rig-open').onclick=() => {
  $('rig-dialog').showModal();
  if (!rigUi.initialized) {
    rigUi.initialized=true;
    try {
      rigUi.viewport=createRigViewport($('rig-canvas'),$('rig-joints'),{
        pick(index) {
          rigUi.selected=index;
          rigRefreshSelection(false);
          $('rig-groups').children[index]?.scrollIntoView({block:'nearest'});
        },
        report: error=>rigStatus(error,true), selectNode:selectMoveNode, moveNodeBy:moveRigNode,
        readAlignment:()=>readRigAlignment('rig'), writeAlignment:(i,n)=>writeRigAlignment('rig',i,n),
      });
      clearRigMeshMode=bindRigViewportTools($('rig-dialog'),rigUi.viewport,()=>{
        $('rig-move-nodes').checked=false;
        rigRefreshSelection(false);
      });
      rigUi.viewport?.model(rigUi.meshes);
      rigUi.viewport?.reference(rigUi.reference);
      rigUi.viewport?.setViewUp(rigUi.reference ? value('rig-view-up') : '+Z');
    } catch (error) { rigStatus(error.message,true); }
  }
  rigRefreshSelection();
};
$('rig-close').onclick=() => $('rig-dialog').close();
$('rig-reset-view').onclick=() => rigUi.viewport?.reset();
$('rig-view-up').onchange=(event) => rigUi.viewport?.setViewUp(event.target.value);
$('rig-show-nodes').onchange=rigRefreshPreview;
$('rig-show-node-names').onchange=rigRefreshPreview;
$('rig-show-reference').onchange=()=>rigRefreshSelection(false);
$('rig-material-preview').onchange=rigRefreshPreview;
$('rig-move-nodes').onchange=()=>{
  if ($('rig-move-nodes').checked) clearRigMeshMode();
  rigRefreshSelection(false);
};
$('rig-move-node').onchange=()=>selectMoveNode(Number(value('rig-move-node')));
for (const key of rigAxes) $(`rig-${key}`).oninput=rigRefreshPreview;
$('rig-parent').onchange=() => {
  rigUi.meshes[rigUi.selected].node=Number($('rig-parent').value);
  rigRefreshSelection();
};
$('rig-material').onchange=() => {
  rigUi.meshes[rigUi.selected].materialId=Number($('rig-material').value);
  rigRefreshSelection(false);
};

function rigInput(id, load) {
  $(id).onchange=async (event) => {
    const file=event.target.files[0];
    event.target.value='';
    if (!file) return;
    $(id).disabled=true; rigUi.loading++; rigRefreshButtons();
    try { await load(file); } catch (error) { rigStatus(error.message,true); }
    finally { $(id).disabled=false; rigUi.loading--; rigRefreshButtons(); }
  };
}
rigInput('rig-model',async (file) => {
  const meshes=await importRigModel(file);
  rigUi.meshes=meshes; rigUi.selected=0; rigUi.filename=file.name; rigUi.modelFile=file;
  setLocalizedText($('rig-model-name'),file.name);
  rigUi.viewport?.model(meshes);
  rigRefreshSelection();
  rigStatus(message(meshes.length===1 ? 'rig.groups-loaded-one' : 'rig.groups-loaded-many',{count:meshes.length}));
});
async function applyRigReference(file, source='') {
  const scene=await importRigReference(file);
  const {nodes,wireframes,skippedShapes}=scene;
  rigUi.nodes=nodes;
  rigUi.reference=scene;
  rigUi.referenceFile=file;
  rigUi.offsets={}; rigUi.moveNode=1;
  $('rig-view-up').value=rigReferenceUp;
  $('rig-view-up-label').hidden=false;
  rigUi.viewport?.reference(scene);
  for (const mesh of rigUi.meshes) mesh.node=0;
  setLocalizedText($('rig-reference-name'),file.name);
  $('rig-clear-reference').hidden=false;
  rigRefreshSelection();
  const preview=message(wireframes.length ? 'rig.reference-toggle' : 'rig.no-rigid-geometry');
  const skipped=skippedShapes ? message(skippedShapes===1 ? 'rig.shape-skipped-one' : 'rig.shape-skipped-many',{count:skippedShapes}) : '';
  rigStatus(message("ui.length-reference-nodes-loaded-value2-preview-skipped",{length:nodes.length,value2:(source ? message("ui.from-source",{source}) : ''),preview,skipped}));
}
rigInput('rig-reference',applyRigReference);
$('rig-load-template').onclick=async()=>{
  const template=selectedRigTemplate();
  if (!template || !ui.gameData || rigUi.loading) return;
  const firstPerson=$('rig-template-view').value==='first';
  rigUi.loading++;
  rigRefreshButtons();
  rigStatus(message("ui.finding-the-template-mesh"));
  try {
    const path=weaponReferencePath(ui.master,template,firstPerson);
    const asset=await loadTemplateNif(ui.gameData,path);
    await applyRigReference(asset.file,asset.source);
  } catch (error) {
    rigStatus(error.message,true);
  } finally {
    rigUi.loading--;
    rigRefreshButtons();
  }
};
$('rig-clear-reference').onclick=() => {
  rigUi.nodes=emptyRigReference();
  rigUi.reference=null;
  rigUi.referenceFile=null;
  rigUi.offsets={}; rigUi.moveNode=1;
  $('rig-view-up-label').hidden=true;
  rigUi.viewport?.reference(null);
  for (const mesh of rigUi.meshes) mesh.node=0;
  setLocalizedText($('rig-reference-name'),message("ui.standalone-root"));
  $('rig-clear-reference').hidden=true;
  rigRefreshSelection();
  rigStatus(message("ui.reference-cleared-groups-are-attached-to-the"));
};

function rigExport(filename, placement, nodes, meshes) {
    let revision=-1, file;
    const exportMesh=()=>{
      if (!file || (revision!==ui.textureRevision && meshes.some(mesh=>mesh.materialId))) {
        const resolved=meshes.map(mesh=>resolveRigMaterial(mesh));
        const bytes=buildRigNif(nodes,resolved,placement);
        file=new File([bytes],filename,{type:'application/octet-stream'});
        revision=ui.textureRevision;
      }
      return file;
    };
    return exportMesh;
}

function rigOutput(side) {
  try {
    const filename=`${rigUi.filename.replace(/\.(obj|glb)$/i,'') || 'weapon'}-converted.nif`;
    const exportMesh=rigExport(filename,rigPlacement(true),rigUi.nodes,rigUi.meshes.map(mesh=>({...mesh})));
    const file=exportMesh();
    if (!side) {
      presentDownload('rig-file',file,filename,rigStatus);
      rigStatus(message("ui.nif-ready-check-your-browser-s-downloads"));
      return;
    }
    const snapshot=captureRigState();
    for (const view of side==='both' ? ['first','third'] : [side]) {
      ui[view]=file;
      ui.rigExports[view]=exportMesh;
      ui.rigSnapshots[view]=snapshot;
    }
    updateMeshes(); updateSummary();
    $('rig-dialog').close();
    status(side==='both' ? message("ui.filename-added-as-both-first-person-and",{filename})
      : message("ui.filename-added-as-the-value2-mesh",{filename,value2:(side==='first' ? message("ui.first-person-2") : message("ui.world"))}));
  } catch (error) { rigStatus(error.message,true); }
}
$('rig-download').onclick=() => rigOutput();
$('rig-apply-first').onclick=() => rigOutput('first');
$('rig-apply-third').onclick=() => rigOutput('third');
$('rig-apply-both').onclick=() => rigOutput('both');
