'use strict';

const gunModEffects=new Map([
  [0,{name:'Appearance only'}],
  [1,{name:'Increase damage',amount:'Damage added'}],
  [2,{name:'Increase magazine capacity',amount:'Rounds added',integer:true}],
  [3,{name:'Decrease spread',amount:'Minimum spread reduction'}],
  [4,{name:'Decrease weight',amount:'Weight reduction'}],
  [5,{name:'Regenerate ammo (shots)',hint:'Every fourth shot uses no ammo.'}],
  [6,{name:'Regenerate ammo (seconds)',amount:'Change in recharge time (seconds)',min:-10000,
    hint:'Enter a negative number to recharge faster. The weapon needs a positive base Ammo recharge time in Stats.'}],
  [8,{name:'Increase fire rate',amount:'Fire rate bonus',hint:'Enter a fraction. For example, 0.2 increases fire rate by 20%.'}],
  [9,{name:'Increase projectile speed',amount:'Projectile speed multiplier',positive:true,initial:'1.5',
    hint:'For example, 1.5 increases projectile speed by 50%. Applies to traveling projectiles.'}],
  [10,{name:'Increase condition',amount:'Condition added'}],
  [11,{name:'Silence'}],
  [12,{name:'Split beam',amount:'Projectiles added or removed',integer:true,min:-10000,second:true,initial:'2',
    hint:'Use a negative number to remove projectiles. A spread multiplier of 1 keeps the current spread.'}],
  [14,{name:'Increase zoom',amount:'Aim field of view reduction (degrees)',initial:'15'}],
  [16,{name:'Suppressor'}],
]);
const initialGunModAlignment=()=>['1','0','0','0','0','0','0'];
const emptyGunMod=()=>({enabled:false,name:'',description:'',value:'0',effect:0,amount:'0',second:'1',file:null,groups:[],poses:{},hiddenGroups:{},nodeOffsets:{},separateFirst:false});
const emptyGunScope=()=>({enabled:false,nightVision:false,overlay:null,choice:''});
const gunModUi={slots:Array.from({length:3},emptyGunMod),slot:0,side:'third',group:0,loading:false,
  scope:emptyGunScope(),scene:null,positioned:null,previewWireframes:[],moveNode:-1,meshes:[],viewport:null,scenes:new WeakMap(),models:new WeakMap()};
const gunModCurrent=()=>gunModUi.slots[gunModUi.slot];
const enabledGunMods=()=>gunModUi.slots.flatMap((mod,index)=>mod.enabled ? [{...mod,index}] : []);
const gunModEditSide=(mod,side)=>mod.separateFirst ? side : 'third';
const gunModPose=(mod,side)=>mod.poses[gunModEditSide(mod,side)] ?? mod.poses.third;
const gunModWeaponSide=(side,assets)=>side==='first' && assets.first ? 'first' : assets.third ? 'third' : null;
function gunModSharedMesh(assets=ui,templateId=Number.parseInt(ui.template,16)) {
  if (assets.first || assets.third) return Boolean(assets.third) && (!assets.first || assets.first===assets.third);
  const template=assets.master?.weapons.get(templateId);
  if (!template || !assets.gameData) return false;
  try {
    return weaponReferencePath(assets.master,template,true)===weaponReferencePath(assets.master,template,false);
  } catch {
    return false;
  }
}
const gunModStatus=(message,error=false)=>{
  setLocalizedText($('gun-mod-status'),message);
  $('gun-mod-status').dataset.error=String(error);
};

async function gunModBase(side,assets=ui,templateId=Number.parseInt(ui.template,16)) {
  const selected=gunModWeaponSide(side,assets);
  let file=selected && (assets.rigExports?.[selected]?.() ?? assets[selected]);
  if (!file) {
    const template=assets.master?.weapons.get(templateId);
    requireValue(template && assets.gameData,'Choose the game Data folder and a template, or apply a weapon NIF in Meshes.');
    file=(await loadTemplateNif(assets.gameData,weaponReferencePath(assets.master,template,side==='first'))).file;
  }
  if (!gunModUi.scenes.has(file)) gunModUi.scenes.set(file,importRigReference(file));
  return {file,scene:await gunModUi.scenes.get(file)};
}

function gunModModel(file) {
  if (!gunModUi.models.has(file)) gunModUi.models.set(file,importRigModel(file));
  return gunModUi.models.get(file);
}

function gunModTarget(choice,side,storedSide,sameMesh,candidates) {
  const exact=(choice.view ?? storedSide)===side || sameMesh;
  if (exact) return candidates.find(([source,target])=>source===choice.source && target.name===choice.name)?.[0];
  if (!choice.name) return undefined;
  const matches=candidates.filter(([,target])=>target.name===choice.name);
  return matches.length===1 ? matches[0][0] : undefined;
}

function gunModNode(mod,side,group,scene,sameMesh=gunModSharedMesh()) {
  const stored=gunModEditSide(mod,side);
  const poseSide=mod.poses[stored] ? stored : 'third';
  const choice=mod.poses[poseSide]?.nodes[group];
  if (!choice) return 0;
  if (choice.root) return 0;
  const source=gunModTarget(choice,side,poseSide,sameMesh,scene.nodes.map(node=>[node.source,node]));
  return scene.nodes.findIndex(node=>node.source===source);
}

function gunModSetPose() {
  const mod=gunModCurrent(), side=gunModEditSide(mod,gunModUi.side);
  if (!mod.poses[side]) {
    const source=mod.poses.third;
    mod.poses[side]={alignment:source?.alignment.slice() ?? initialGunModAlignment(),
      nodes:mod.groups.map((_,i)=>source?.nodes[i] ? {...source.nodes[i],view:source.nodes[i].view ?? 'third'} : null)};
  }
  return mod.poses[side];
}

function renderGunMods() {
  $('gun-mod-slot').replaceChildren(...gunModUi.slots.map((mod,i)=>localizedOption(message("ui.slot-value1-value2",{value1:i+1,value2:mod.enabled ? message('world.named-attachment',{name:mod.name || message('attachment.enabled')}) : ''}),String(i))));
  $('gun-mod-slot').value=String(gunModUi.slot);
  const mod=gunModCurrent();
  $('gun-mod-enabled').checked=mod.enabled;
  for (const key of ['name','description','value','effect','amount','second']) $(`gun-mod-${key}`).value=String(mod[key]);
  const effect=gunModEffects.get(mod.effect);
  $('gun-mod-amount-label').hidden=!effect.amount;
  setLocalizedText($('gun-mod-amount-name'),effect.amount ? message(`attachment.effect.${mod.effect}.amount`) : '');
  $('gun-mod-amount').min=String(effect.min ?? 0);
  $('gun-mod-amount').step=effect.integer ? '1' : 'any';
  $('gun-mod-second-label').hidden=!effect.second;
  $('gun-mod-effect-hint').hidden=!effect.hint;
  setLocalizedText($('gun-mod-effect-hint'),effect.hint ? message(`attachment.effect.${mod.effect}.hint`) : '');
  setLocalizedText($('gun-mod-file'),mod.file?.name ?? message("ui.no-attachment-mesh-imported"));
  $('gun-mod-clear').hidden=!mod.file;
  renderGunScope();
  renderWeaponSounds();
}

function renderGunScope() {
  const scope=gunModUi.scope, paths=templateUnpack.scopes;
  $('gun-mod-scope').checked=scope.enabled;
  $('gun-mod-scope-options').hidden=!scope.enabled;
  $('gun-mod-night-vision').checked=scope.nightVision;
  const picker=$('gun-mod-scope-overlay');
  const options=[localizedOption(message("ui.use-weapon-template-overlay"),'')];
  for (const path of paths) options.push(new Option(path.slice('meshes/'.length),path));
  if (scope.choice && scope.choice!=='custom' && !paths.includes(scope.choice)) {
    options.push(localizedOption(message("ui.value1-saved-selection",{value1:scope.choice.slice('meshes/'.length)}),scope.choice));
  }
  if (scope.overlay) options.push(localizedOption(message("ui.custom-name",{name:scope.overlay.name}),'custom'));
  picker.replaceChildren(...options);
  picker.value=scope.choice;
  setLocalizedText($('gun-mod-scope-source'),paths.length
    ? message("ui.length-vanilla-overlays-available-from-the-extraction",{length:paths.length})
    : message("ui.use-unpack-scope-overlays-in-setup-to"));
  $('gun-mod-overlay-name').hidden=true;
  $('gun-mod-clear-overlay').hidden=!scope.overlay;
}

templateUnpack.onScopesChanged=renderGunScope;

function gunModPreview() {
  const mod=gunModCurrent(), scene=gunModUi.scene;
  const meshes=gunModUi.meshes;
  const selected=gunModUi.group, side=gunModUi.side;
  const assignment=meshes.length>0 && Boolean(scene);
  $('gun-mod-assignment').hidden=!assignment;
  $('gun-mod-groups').replaceChildren(...meshes.map((mesh,i)=>{
    const li=document.createElement('li'),button=document.createElement('button');
    button.type='button'; setLocalizedText(button,mesh.name);
    button.setAttribute('aria-pressed',String(i===selected));
    button.onclick=()=>{gunModUi.group=i;gunModPreview();};
    li.append(button); return li;
  }));
  if (assignment) {
    const parent=gunModNode(mod,side,selected,scene);
    const options=scene.nodes.map((node,i)=>new Option(
      `${'\u00a0\u00a0'.repeat(Math.min(8,node.depth))}${node.name || 'Unnamed node'} · #${node.source}`,String(i)));
    if (parent<0) options.push(localizedOption(message("ui.choose-a-matching-node-for-this-view"),'-1'));
    $('gun-mod-parent').replaceChildren(...options);
    $('gun-mod-parent').value=String(parent);
    $('gun-mod-material').replaceChildren(...rigMaterialOptions(mod.groups[selected]));
    $('gun-mod-material').value=String(mod.groups[selected] || '');
  }
  gunModAlignPreview();
}

function gunModAlignPreview() {
  const mod=gunModCurrent(), scene=gunModUi.scene, side=gunModUi.side;
  const meshes=gunModUi.meshes, selected=gunModUi.group;
  const alignment=gunModPose(mod,side)?.alignment ?? initialGunModAlignment();
  gunModUi.viewport?.update({
    nodes:gunModUi.positioned?.nodes ?? [], meshes:meshes.map((mesh,i)=>({...mesh,
      node:scene ? gunModNode(mod,side,i,scene) : -1,materialId:mod.groups[i]})),
    placement:rigAlignment(alignment.map(value=>value===''?NaN:Number(value))), selected,
    highlighted:scene && meshes[selected] ? gunModNode(mod,side,selected,scene) : -1,
    showNodes:true,showNodeNames:false,showReference:$('gun-mod-show-base').checked,moveNode:gunModUi.moveNode,
    materials:$('gun-mod-preview-material').checked ? ui.materials : null,
  });
}

const gunModEntries=(mod,field,side)=>mod[field][gunModEditSide(mod,side)] ?? [];
const gunModShape=(scene,choice,mod,side,sameMesh=gunModSharedMesh())=>
  gunModTarget(choice,side,gunModEditSide(mod,side),sameMesh,[...scene.shapes]);
const hiddenWeaponGroups=(scene,groups,mod,side,sameMesh)=>
  new Set(groups.map(choice=>gunModShape(scene,choice,mod,side,sameMesh)).filter(id=>id!==undefined));
const visibleWeaponScene=(scene,hidden)=>({...scene,wireframes:scene.wireframes.filter(({source})=>!hidden.has(source))});
const weaponGroupLabel=(name,source)=>message('attachment.hidden-group',{name:name || message('attachment.unnamed-group'),source});

function gunModOffsetNode(scene,choice,mod,side,sameMesh=gunModSharedMesh()) {
  const source=gunModTarget(choice,side,gunModEditSide(mod,side),sameMesh,scene.nodes.slice(1).map(node=>[node.source,node]));
  return scene.nodes.findIndex(node=>node.source===source);
}

function resolvedGunModOffsets(scene, entries, mod, side, sameMesh) {
  const offsets=new Map();
  for (const choice of entries) {
    const index=gunModOffsetNode(scene,choice,mod,side,sameMesh);
    if (index>0) offsets.set(index,choice.delta);
  }
  return offsets;
}

function positionedWeaponScene(scene, offsets) {
  if (!offsets.size) return scene;
  const nodes=rigOffsetNodes(scene.nodes,Object.fromEntries(offsets));
  const wireframes=scene.wireframes.map(shape=>{
    const {parent}=shape, shift=rigSub(nodes[parent].world.p,scene.nodes[parent].world.p);
    if (!shift.some(Boolean)) return shape;
    return {...shape,positions:shape.positions.map((v,i)=>v+shift[i%3])};
  });
  return {...scene,nodes,wireframes};
}

const gunModOffsetEntries=()=>gunModEntries(gunModCurrent(),'nodeOffsets',gunModUi.side);
const gunModOffsetInputs=['x','y','z'].map(axis=>$(`gun-mod-offset-${axis}`));

function updateGunModReference(keepView) {
  const {scene,side,viewport}=gunModUi;
  const mod=gunModCurrent();
  const saved=gunModOffsetEntries();
  const offsets=scene ? resolvedGunModOffsets(scene,saved,mod,side) : new Map();
  const positioned=scene && positionedWeaponScene(scene,offsets);
  gunModUi.positioned=positioned;
  const hidden=scene && hiddenWeaponGroups(scene,gunModEntries(mod,'hiddenGroups',side),mod,side);
  const preview=positioned && visibleWeaponScene(positioned,hidden);
  const wireframes=preview?.wireframes ?? [], previous=gunModUi.previewWireframes;
  if (!keepView || wireframes.length!==previous.length || wireframes.some((frame,i)=>frame!==previous[i])) {
    viewport?.reference(preview,keepView);
    gunModUi.previewWireframes=wireframes;
  }
  const missing=saved.length-offsets.size;
  setLocalizedText($('gun-mod-offset-summary'),missing
    ? message('attachment.missing-offsets',{count:missing}) : saved.length ? message('attachment.offset-count',{count:saved.length}) : '');
  $('gun-mod-offset-clear-missing').hidden=!missing || !scene;
  gunModAlignPreview();
}

function selectGunModOffsetNode(index) {
  gunModUi.moveNode=index;
  $('gun-mod-offset-node').value=String(index);
  $('gun-mod-offset-fields').hidden=index<0;
  const {scene,side}=gunModUi;
  const entry=scene && index>0
    ? gunModOffsetEntries().find(choice=>gunModOffsetNode(scene,choice,gunModCurrent(),side)===index) : null;
  for (const [i,input] of gunModOffsetInputs.entries()) input.value=entry?.delta[i] ?? 0;
  gunModAlignPreview();
}

function setGunModOffset(index,delta) {
  const {scene,side}=gunModUi, mod=gunModCurrent(), node=scene?.nodes[index];
  if (index<=0 || !node || !delta.every(v=>Number.isFinite(v) && Math.abs(v)<=1e8)) return;
  const stored=gunModEditSide(mod,side);
  const entries=gunModOffsetEntries().filter(choice=>gunModOffsetNode(scene,choice,mod,side)!==index
    && !((choice.view ?? stored)===side && choice.source===node.source));
  if (delta.some(Boolean)) entries.push({source:node.source,name:node.name,view:side,delta});
  mod.nodeOffsets[stored]=entries;
  updateGunModReference(true);
}

function renderGunModOffsetPicker() {
  const nodes=gunModUi.scene?.nodes ?? [];
  $('gun-mod-node-offsets').disabled=nodes.length<2 && !gunModOffsetEntries().length;
  $('gun-mod-offset-node').replaceChildren(localizedOption(message('attachment.choose-offset-node'),'-1'),
    ...nodes.slice(1).map((node,i)=>localizedOption(weaponGroupLabel(node.name,node.source),String(i+1))));
  selectGunModOffsetNode(-1);
}

$('gun-mod-offset-node').onchange=event=>selectGunModOffsetNode(Number(event.target.value));
for (const input of gunModOffsetInputs) {
  input.oninput=()=>setGunModOffset(gunModUi.moveNode,gunModOffsetInputs.map(field=>Number(field.value)));
  input.onblur=()=>selectGunModOffsetNode(gunModUi.moveNode);
}
$('gun-mod-offset-reset').onclick=()=>{
  setGunModOffset(gunModUi.moveNode,[0,0,0]);
  selectGunModOffsetNode(gunModUi.moveNode);
};
$('gun-mod-offset-clear-missing').onclick=()=>{
  const {scene,side}=gunModUi;
  if (!scene) return;
  const mod=gunModCurrent();
  mod.nodeOffsets[gunModEditSide(mod,side)]=gunModOffsetEntries().filter(choice=>gunModOffsetNode(scene,choice,mod,side)>0);
  updateGunModReference(true);
};

function renderGunModHiddenGroups(keepView=false) {
  const {scene,side}=gunModUi;
  const mod=gunModCurrent();
  const saved=gunModEntries(mod,'hiddenGroups',side);
  const hidden=scene ? hiddenWeaponGroups(scene,saved,mod,side) : new Set();
  const picker=$('gun-mod-hide-group');
  const visible=document.createElement('optgroup'), restore=document.createElement('optgroup');
  setLocalizedContent(visible,"label",message("ui.hide"));
  setLocalizedContent(restore,"label",message("ui.show-again"));
  for (const [source,{name}] of scene?.shapes ?? []) {
    if (!hidden.has(source)) visible.append(localizedOption(weaponGroupLabel(name,source),`hide:${source}`));
  }
  for (const [i,choice] of saved.entries()) {
    const group=weaponGroupLabel(choice.name,choice.source);
    const label=scene && gunModShape(scene,choice,mod,side)!==undefined ? group : message('attachment.unavailable',{group});
    restore.append(localizedOption(label,`show:${i}`));
  }
  picker.replaceChildren(localizedOption(message("ui.choose-a-group"),''),visible,restore);
  picker.disabled=gunModUi.loading || (!visible.children.length && !restore.children.length);
  setLocalizedText($('gun-mod-hidden-summary'),saved.length
    ? message("ui.size-hidden-in-this-view-value2",{size:hidden.size,value2:(saved.length>hidden.size ? message("ui.restore-unavailable-selections-and-choose-their-replacements") : '')})
    : scene?.shapes.size ? message("ui.groups-you-hide-here-are-removed-when")
    : message("ui.this-view-has-no-selectable-weapon-geometry"));
  updateGunModReference(keepView);
}

$('gun-mod-hide-group').onchange=event=>{
  const [action,raw]=event.target.value.split(':');
  const mod=gunModCurrent(), {side,scene}=gunModUi;
  const stored=gunModEditSide(mod,side);
  const groups=mod.hiddenGroups[stored] ??= [];
  const id=Number(raw);
  const shape=scene?.shapes.get(id);
  if (action==='hide' && shape) mod.hiddenGroups[stored]=[
    ...groups.filter(choice=>!((choice.view ?? stored)===side && choice.source===id)),
    {source:id,name:shape.name,view:side},
  ];
  if (action==='show') groups.splice(id,1);
  renderGunModHiddenGroups(true);
};

async function showGunModBase() {
  gunModUi.loading=true;
  gunModUi.scene=null;
  gunModUi.positioned=null;
  gunModUi.moveNode=-1;
  $('gun-mod-node-offsets').disabled=true;
  $('gun-mod-view').disabled=$('gun-mod-model').disabled=true;
  $('gun-mod-separate-first').disabled=true;
  $('gun-mod-copy-transform').disabled=true;
  $('gun-mod-hide-group').disabled=true;
  gunModStatus(message("ui.loading-the-weapon-mesh"));
  try {
    const mod=gunModCurrent();
    gunModUi.meshes=mod.file ? await gunModModel(mod.file) : [];
    gunModUi.viewport?.model(gunModUi.meshes);
    const {scene,file}=await gunModBase(gunModUi.side);
    gunModUi.scene=scene;
    setLocalizedText($('gun-mod-base-name'),file.name);
    gunModStatus('');
  } catch (error) {
    setLocalizedText($('gun-mod-base-name'),message("ui.weapon-mesh-unavailable"));
    gunModStatus(error.message,true);
  } finally {
    gunModUi.loading=false;
    $('gun-mod-view').disabled=$('gun-mod-model').disabled=false;
    $('gun-mod-separate-first').disabled=false;
    $('gun-mod-separate-first').checked=gunModCurrent().separateFirst;
    const alignment=gunModPose(gunModCurrent(),gunModUi.side)?.alignment ?? initialGunModAlignment();
    for (const [i,key] of rigAxes.entries()) $(`gun-mod-${key}`).value=alignment[i];
    $('gun-mod-copy-transform').disabled=!ui.rigSnapshots[gunModWeaponSide(gunModUi.side,ui)];
    renderGunModOffsetPicker();
    renderGunModHiddenGroups();
    gunModPreview();
  }
}

$('gun-mod-effect').replaceChildren(...[...gunModEffects.keys()].map(code=>localizedOption(message(`attachment.effect.${code}.name`),String(code))));
$('gun-mod-slot').onchange=()=>{gunModUi.slot=Number(value('gun-mod-slot'));renderGunMods();};
$('gun-mod-enabled').onchange=()=>{
  gunModCurrent().enabled=$('gun-mod-enabled').checked;
  renderGunMods();
};
for (const key of ['name','description','value','amount','second']) {
  $(`gun-mod-${key}`).oninput=event=>{gunModCurrent()[key]=event.target.value;};
}
$('gun-mod-effect').onchange=()=>{
  const mod=gunModCurrent();
  mod.effect=Number(value('gun-mod-effect'));
  mod.amount=gunModEffects.get(mod.effect).initial ?? '0';
  renderGunMods();
};
$('gun-mod-scope').onchange=()=>{
  gunModUi.scope.enabled=$('gun-mod-scope').checked;
  renderGunMods();
};
$('gun-mod-night-vision').onchange=()=>{gunModUi.scope.nightVision=$('gun-mod-night-vision').checked;};
$('gun-mod-scope-overlay').onchange=()=>{gunModUi.scope.choice=value('gun-mod-scope-overlay');};
$('gun-mod-clear-overlay').onclick=()=>{
  gunModUi.scope.overlay=null;
  if (gunModUi.scope.choice==='custom') gunModUi.scope.choice='';
  renderGunScope();
};
$('gun-mod-overlay').onchange=async event=>{
  const [file]=event.target.files;
  event.target.value='';
  if (!file) return;
  try {
    await validateNetImmerse(file,'.nif');
    gunModUi.scope.overlay=file;
    gunModUi.scope.choice='custom';
    renderGunScope();
  } catch (error) {
    setLocalizedText($('gun-mod-overlay-name'),error.message);
    $('gun-mod-overlay-name').hidden=false;
  }
};
$('gun-mod-clear').onclick=()=>{
  Object.assign(gunModCurrent(),{enabled:false,file:null,groups:[],poses:{}});
  renderGunMods();
};
const gunModAxisLabels=['scale','x-offset','y-offset','z-offset','x-rotation','y-rotation','z-rotation'];
$('gun-mod-copy-transform').onclick=()=>{
  const snapshot=ui.rigSnapshots[gunModWeaponSide(gunModUi.side,ui)];
  if (!snapshot) return;
  const alignment=gunModSetPose().alignment;
  for (const [i,key] of rigAxes.entries()) {
    alignment[i]=snapshot.alignment[i];
    $(`gun-mod-${key}`).value=alignment[i];
  }
  gunModAlignPreview();
  gunModStatus(message("ui.copied-the-weapon-scale-position-and-rotation"));
};
for (const [i,key] of rigAxes.entries()) {
  const label=document.createElement('label'),input=document.createElement('input');
  setLocalizedText(label,message(`ui.${gunModAxisLabels[i]}`));
  input.id=`gun-mod-${key}`; input.type='number'; input.step='any';
  input.oninput=()=>{
    gunModSetPose().alignment[i]=input.value;
    gunModAlignPreview();
  };
  label.append(input); $('gun-mod-alignment').append(label);
}
$('gun-mod-open').onclick=async()=>{
  if (gunModUi.loading) return;
  gunModUi.group=0;
  gunModUi.side='third';
  $('gun-mod-view').value='third';
  $('gun-mod-dialog').showModal();
  if (!gunModUi.viewport) {
    try {
      gunModUi.viewport=createRigViewport($('gun-mod-canvas'),$('gun-mod-joints'),{
        pick(index) { gunModUi.group=index; gunModPreview(); },
        selectNode:selectGunModOffsetNode,
        moveNodeBy(index,worldDelta) {
          const node=gunModUi.positioned.nodes[index], parent=gunModUi.positioned.nodes[node.parent].world;
          const delta=rigScale(rigMul(rigTranspose(parent.r),worldDelta),1/parent.s);
          const current=rigSub(node.local.p,gunModUi.scene.nodes[index].local.p);
          setGunModOffset(index,rigAdd(current,delta));
          selectGunModOffsetNode(index);
        },
        report:error=>gunModStatus(error,true),
        readAlignment:()=>readRigAlignment('gun-mod'), writeAlignment:(i,n)=>writeRigAlignment('gun-mod',i,n),
      });
      bindRigViewportTools($('gun-mod-dialog'),gunModUi.viewport);
    } catch (error) { gunModStatus(error.message,true); }
  }
  await showGunModBase();
};
$('gun-mod-view').onchange=async()=>{
  gunModUi.side=value('gun-mod-view'); await showGunModBase();
};
$('gun-mod-separate-first').onchange=event=>{
  const mod=gunModCurrent();
  mod.separateFirst=event.target.checked;
  if (mod.separateFirst) {
    for (const field of ['hiddenGroups','nodeOffsets']) {
      mod[field].first ??= structuredClone(mod[field].third ?? []).map(choice=>({...choice,view:choice.view ?? 'third'}));
    }
    if (!mod.poses.first && mod.poses.third) {
      mod.poses.first=structuredClone(mod.poses.third);
      for (const choice of mod.poses.first.nodes) if (choice) choice.view ??= 'third';
    }
  }
  const alignment=gunModPose(mod,gunModUi.side)?.alignment ?? initialGunModAlignment();
  for (const [i,key] of rigAxes.entries()) $(`gun-mod-${key}`).value=alignment[i];
  selectGunModOffsetNode(gunModUi.moveNode);
  renderGunModHiddenGroups(true);
  gunModPreview();
};
$('gun-mod-reset').onclick=()=>gunModUi.viewport?.reset();
$('gun-mod-show-base').onchange=$('gun-mod-preview-material').onchange=gunModPreview;
$('gun-mod-parent').onchange=()=>{
  const index=Number(value('gun-mod-parent')), node=gunModUi.scene.nodes[index];
  if (node) gunModSetPose().nodes[gunModUi.group]={root:index===0,name:node.name,source:node.source,view:gunModUi.side};
  gunModPreview();
};
$('gun-mod-material').onchange=()=>{
  gunModCurrent().groups[gunModUi.group]=Number(value('gun-mod-material'));
  gunModPreview();
};
$('gun-mod-model').onchange=async event=>{
  const file=event.target.files[0];
  event.target.value='';
  if (!file) return;
  const mod=gunModCurrent();
  gunModUi.loading=true;
  $('gun-mod-model').disabled=$('gun-mod-view').disabled=true;
  try {
    const meshes=await gunModModel(file);
    Object.assign(mod,{file,groups:meshes.map(()=>0),poses:{},enabled:true});
    if (!mod.name) mod.name=file.name.replace(/\.(obj|glb)$/i,'').slice(0,80);
    renderGunMods();
    if (mod!==gunModCurrent()) return;
    gunModUi.meshes=meshes;
    gunModUi.group=0;
    gunModUi.viewport?.model(meshes);
    for (const [i,key] of rigAxes.entries()) $(`gun-mod-${key}`).value=initialGunModAlignment()[i];
    gunModPreview();
    gunModStatus(message("ui.length-attachment-groups-loaded",{length:meshes.length}));
  } catch (error) {
    gunModStatus(error.message,true);
  } finally {
    gunModUi.loading=false;
    $('gun-mod-model').disabled=$('gun-mod-view').disabled=false;
  }
};

async function loadProjectGunMods(raw) {
  if (raw===undefined) return Array.from({length:3},emptyGunMod);
  requireValue(Array.isArray(raw) && raw.length===3,'Invalid Gun Mods project settings.');
  for (const mod of raw) {
    requireValue(typeof mod?.enabled==='boolean' && [mod.name,mod.description,mod.value,mod.amount].every(x=>typeof x==='string' && x.length<=160)
      && gunModEffects.has(mod.effect) && (mod.file===null || mod.file instanceof File)
      && Array.isArray(mod.groups) && mod.groups.every(id=>Number.isSafeInteger(id) && id>=0)
      && mod.poses && typeof mod.poses==='object' && !Array.isArray(mod.poses),'Invalid Gun Mods project settings.');
    mod.second ??= '1';
    mod.hiddenGroups ??= {};
    mod.nodeOffsets ??= {};
    const validView=view=>view===undefined || ['first','third'].includes(view);
    requireValue(typeof mod.nodeOffsets==='object' && !Array.isArray(mod.nodeOffsets)
      && Object.entries(mod.nodeOffsets).every(([side,entries])=>['first','third'].includes(side)
        && Array.isArray(entries) && entries.length<=1023
        && entries.every(entry=>Number.isInteger(entry?.source) && entry.source>=0 && entry.source<20000 && validView(entry.view)
          && typeof entry.name==='string' && entry.name.length<=65536 && Array.isArray(entry.delta) && entry.delta.length===3
          && entry.delta.every(v=>Number.isFinite(v) && Math.abs(v)<=1e8))
        && new Set(entries.map(entry=>`${entry.view ?? side}:${entry.source}`)).size===entries.length),'Invalid attachment node offsets in project.');
    requireValue(typeof mod.hiddenGroups==='object' && !Array.isArray(mod.hiddenGroups)
      && Object.entries(mod.hiddenGroups).every(([side,groups])=>['first','third'].includes(side)
        && Array.isArray(groups) && groups.length<=20000
        && groups.every(group=>Number.isInteger(group?.source) && group.source>=0 && group.source<20000 && validView(group.view)
          && typeof group.name==='string' && group.name.length<=65536)
        && new Set(groups.map(group=>`${group.view ?? side}:${group.source}`)).size===groups.length),'Invalid hidden weapon groups in project.');
    requireValue(typeof mod.second==='string' && mod.second.length<=32,'Invalid secondary Gun Mods effect value.');
    const expected=mod.file ? (await gunModModel(mod.file)).length : 0;
    requireValue(mod.groups.length===expected,'The attachment polygon groups no longer match the project.');
    for (const [view,pose] of Object.entries(mod.poses)) {
      requireValue(['third','first'].includes(view) && Array.isArray(pose?.alignment) && pose.alignment.length===7
        && pose.alignment.every(x=>typeof x==='string' && x.length<=32)
        && Array.isArray(pose.nodes) && pose.nodes.length===expected && pose.nodes.every(node=>node===null
          || typeof node?.name==='string' && typeof node.root==='boolean' && Number.isInteger(node.source) && validView(node.view)),
      'Invalid attachment alignment or parent nodes in project.');
    }
    // Older projects only shared alignment. A world-only hide or offset was
    // itself a view difference, even when the first-person list was absent.
    mod.separateFirst ??= Object.hasOwn(mod.poses,'first') || Object.hasOwn(mod.hiddenGroups,'first')
      || Object.hasOwn(mod.nodeOffsets,'first') || Boolean(mod.hiddenGroups.third?.length || mod.nodeOffsets.third?.length);
    requireValue(typeof mod.separateFirst==='boolean','Invalid first-person attachment setting.');
    if (mod.separateFirst) {
      mod.hiddenGroups.first ??= [];
      mod.nodeOffsets.first ??= [];
    }
  }
  return raw;
}

async function loadProjectGunScope(scope=emptyGunScope()) {
  requireValue(typeof scope?.enabled==='boolean' && typeof scope.nightVision==='boolean'
    && (scope.overlay===null || scope.overlay instanceof File),'Invalid scope project settings.');
  scope.choice ??= scope.overlay ? 'custom' : '';
  requireValue(scope.choice==='' || (scope.choice==='custom' && scope.overlay)
    || (typeof scope.choice==='string' && scopeOverlayPath(scope.choice)===scope.choice),'Invalid scope overlay selection.');
  if (scope.overlay) await validateNetImmerse(scope.overlay,'.nif');
  return scope;
}

async function prepareGunModExport(project,assets) {
  if (project.mode!=='esp') return null;
  const active=enabledGunMods().map(mod=>({...mod,groups:mod.groups.slice(),poses:structuredClone(mod.poses),
    hiddenGroups:structuredClone(mod.hiddenGroups),nodeOffsets:structuredClone(mod.nodeOffsets)}));
  const scope={...gunModUi.scope};
  const template=assets.master.weapons.get(project.template);
  const entries=[],slots=[];
  let scopeRecord=null;
  if (scope.enabled) {
    requireValue(active.some(mod=>mod.effect===14),'Enable an upgrade with Increase Zoom to use the scope.');
    const inherited=displayText(template.fields.find(field=>field.tag==='MOD3')?.bytes);
    requireValue(scope.choice || inherited,'Choose a scope overlay NIF. The weapon template has no scope overlay.');
    let model=inherited;
    if (scope.choice==='custom') {
      model=`interface\\HUD\\${project.id}\\scope.nif`;
      entries.push([`meshes/${model.replaceAll('\\','/')}`,scope.overlay]);
    } else if (scope.choice) {
      model=scope.choice.slice('meshes/'.length).replaceAll('/','\\');
    }
    scopeRecord={model,nightVision:scope.nightVision,replaceOverlay:!!scope.choice};
  }
  if (!active.length) return null;
  if (active.some(mod=>mod.effect===6)) {
    const recharge=project.stats.regen_rate ?? inheritedStat(template,'regen_rate');
    requireValue(recharge>0,'Set a positive Ammo recharge time in Stats to use Regenerate ammo (seconds).');
  }
  const third=(await gunModBase('third',assets,project.template)).scene;
  const first=gunModSharedMesh(assets,project.template) ? third : (await gunModBase('first',assets,project.template)).scene;
  const root=`weapons\\${project.id}\\attachments\\`;
  const nifEntry=(model,bytes)=>entries.push([`meshes/${model.replaceAll('\\','/')}`,bytes]);
  for (const mod of active) {
    const {index}=mod;
    const name=mod.name.trim(), description=mod.description.trim();
    const effect=gunModEffects.get(mod.effect), worth=Number(mod.value);
    const amount=effect.amount ? Number(mod.amount) : 0, second=effect.second ? Number(mod.second || '1') : 0;
    requireValue(name && mod.file,`Gun Mods slot ${index+1} needs a name and an attachment mesh.`);
    requireValue(Number.isInteger(worth) && worth>=0 && worth<=2147483647 && Number.isFinite(amount)
      && amount>=(effect.min ?? 0) && amount<=10000 && (!effect.integer || Number.isInteger(amount))
      && (!effect.positive || Math.fround(amount)>0) && Number.isFinite(second) && second>=0 && second<=10000,
    `Check the value and effect amount for ${name}.`);
    zstring(name); zstring(description);
    const meshes=(await gunModModel(mod.file)).map((mesh,i)=>resolveRigMaterial({...mesh,materialId:mod.groups[i]},assets.materials));
    const model=`${root}item-${index+1}.nif`;
    const itemFile=new File([buildRigNif(emptyRigReference(),meshes,rigTransform())],`item-${index+1}.nif`);
    nifEntry(model,(await addDroppedCollision(itemFile,assets.collisionMode)).file);
    const parts={}, hidden={}, offsets={};
    for (const [side,scene] of [['third',third],['first',first]]) {
      const saved=gunModEntries(mod,'hiddenGroups',side);
      hidden[side]=hiddenWeaponGroups(scene,saved,mod,side,first===third);
      requireValue(hidden[side].size===saved.length,`Review the hidden weapon groups for ${name} in the ${side==='first'?'first-person':'world'} view. The mesh has changed.`);
      const entries=gunModEntries(mod,'nodeOffsets',side);
      offsets[side]=resolvedGunModOffsets(scene,entries,mod,side,first===third);
      requireValue(offsets[side].size===entries.length,message('attachment.stale-node-offsets',{
        name,view:message(side==='first' ? 'ui.first-person' : 'ui.world-third-person'),
      }));
      const alignment=gunModPose(mod,side)?.alignment ?? initialGunModAlignment();
      const placement=rigAlignment(alignment.map(value=>value===''?NaN:Number(value)),true);
      parts[side]=meshes.map((mesh,i)=>{
        const node=gunModNode(mod,side,i,scene,first===third);
        requireValue(node>=0,`Choose an attachment parent for ${name} in the ${side==='first'?'first-person':'third-person'} view.`);
        return {mesh,placement,node};
      });
    }
    slots.push({index,name,description,model,effect:mod.effect,amount,second,value:worth,parts,hidden,offsets,hasFirstPose:Boolean(mod.separateFirst && mod.poses.first)});
  }
  const selected=slots.reduce((mask,mod)=>mask | (1<<mod.index),0), variants=[];
  for (let mask=1;mask<=7;mask++) {
    if ((mask & selected)!==mask) continue;
    const applied=slots.filter(mod=>mask & (1<<mod.index));
    const world=`${root}world-${mask}.nif`, firstModel=`${root}first-${mask}.nif`;
    const thirdParts=applied.flatMap(mod=>mod.parts.third), firstParts=applied.flatMap(mod=>mod.parts.first);
    const thirdHidden=new Set(applied.flatMap(mod=>[...mod.hidden.third]));
    const firstHidden=new Set(applied.flatMap(mod=>[...mod.hidden.first]));
    const sumOffsets=side=>{
      const offsets=new Map();
      for (const mod of applied) for (const [index,delta] of mod.offsets[side]) {
        const total=rigAdd(offsets.get(index) ?? [0,0,0],delta);
        if (total.some(Boolean)) offsets.set(index,total);
        else offsets.delete(index);
      }
      return offsets;
    };
    const thirdOffsets=sumOffsets('third'), firstOffsets=sumOffsets('first');
    const movedThird=positionedWeaponScene(third,thirdOffsets);
    const movedParts=thirdParts.map(part=>({...part,placement:{...part.placement,p:rigAdd(part.placement.p,
      rigSub(movedThird.nodes[part.node].world.p,third.nodes[part.node].world.p))}}));
    const collision=fitDroppedCollision(visibleWeaponScene(movedThird,thirdHidden),assets.collisionMode,movedParts);
    const thirdBytes=attachRigMeshes(third,thirdParts,collision,thirdHidden,thirdOffsets);
    nifEntry(world,thirdBytes);
    const same=first===third && applied.every(mod=>!mod.hasFirstPose)
      && firstHidden.size===thirdHidden.size && [...firstHidden].every(id=>thirdHidden.has(id))
      && firstOffsets.size===thirdOffsets.size && [...firstOffsets].every(([index,delta])=>
        delta.every((value,axis)=>value===thirdOffsets.get(index)?.[axis]));
    if (!same) nifEntry(firstModel,attachRigMeshes(first,firstParts,null,firstHidden,firstOffsets));
    variants.push({mask,world,first:same?world:firstModel});
  }
  return {slots,variants,entries,scope:scopeRecord};
}

initializeWeaponSounds();
renderGunMods();
