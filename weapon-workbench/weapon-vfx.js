'use strict';

const weaponVfxSlots={
  flash:{type:'PROJ',tag:'NAM1',model:true},
  light:{type:'LIGH'},
  projectile:{type:'PROJ',tag:'MODL',model:true},
  casing:{type:'WEAP',tag:'MOD2',model:true},
  impact:{type:'IPDS'},
  explosion:{type:'EXPL',tag:'MODL',model:true},
};
const vfxScalars={duration:{offset:44,max:Infinity},tracer:{offset:24,max:1}};
const weaponVfxUi={slots:{}};
const vfxFormTypes=new Set(Object.values(weaponVfxSlots).map(slot=>slot.type).filter(type=>type!=='WEAP'));
const vfxField=(entry,tag)=>recordField(entry?.fields ?? [],tag);
const vfxPath=(entry,tag)=>displayText(vfxField(entry,tag)).trim();
const vfxData=(entry,tag,offset,type='Uint32')=>{
  const bytes=vfxField(entry,tag), size=type==='Uint16' ? 2 : 4;
  return bytes?.length>=offset+size ? view(bytes)[`get${type}`](offset,true) : 0;
};
const vfxWeaponProjectile=weapon=>vfxData(weapon,'DNAM',36);
const vfxAmmoProjectile=ammo=>vfxData(ammo,'DAT2',4);
const vfxProjectileKind=projectile=>vfxData(projectile,'DATA',2,'Uint16');
const vfxFlashEnabled=projectile=>Boolean(vfxData(projectile,'DATA',0,'Uint16') & 8);
const vfxExplosionId=projectile=>vfxData(projectile,'DATA',0,'Uint16') & 2 ? vfxData(projectile,'DATA',36) : 0;
const vfxRecord=(master,type,id)=>master?.vfx?.get(type)?.get(id);
const vfxLabel=(entry)=>entry ? `${entry.name || entry.editor || hex(entry.id)} · ${hex(entry.id)}` : message('ui.none');

function loadWeaponVfxSettings(slots={}) {
  requireValue(slots && typeof slots==='object' && !Array.isArray(slots)
    && Object.entries(slots).every(([key,choice])=>Object.hasOwn(vfxScalars,key)
      ? typeof choice==='number' && Number.isFinite(Math.fround(choice)) && choice>=0 && choice<=vfxScalars[key].max
      : Object.hasOwn(weaponVfxSlots,key) && (weaponVfxSlots[key].model && choice instanceof File
        || Number.isInteger(choice) && choice>=0 && choice<=0xffffff)),
  message('vfx.invalid-settings'));
  return slots;
}

function weaponVfxDefaults(master,weapon) {
  const ammoIds=vanillaAmmoMembers(master,recordForm(weapon?.fields ?? [],'NAM0'));
  const ammoProjectile=vfxAmmoProjectile(master?.ammunition.get(ammoIds[0]));
  const weaponProjectile=vfxWeaponProjectile(weapon);
  const projectile=vfxRecord(master,'PROJ',ammoProjectile || weaponProjectile);
  return {
    projectile,
    explosion:vfxRecord(master,'EXPL',vfxExplosionId(projectile)),
    light:vfxRecord(master,'LIGH',vfxData(projectile,'DATA',20)),
    impact:vfxRecord(master,'IPDS',recordForm(weapon?.fields ?? [],'INAM')),
    flash:vfxFlashEnabled(projectile) ? vfxPath(projectile,'NAM1') : '',
    casing:vfxPath(weapon,'MOD2'),
  };
}

function weaponVfxChoices(master,key,base) {
  const {type,tag}=weaponVfxSlots[key];
  const candidates=type==='WEAP' ? master?.weapons : master?.vfx?.get(type);
  return [...(candidates?.values() ?? [])].filter(candidate=>
    (!tag || vfxPath(candidate,tag)) && (key!=='flash' || vfxFlashEnabled(candidate))
    && (key!=='projectile' || !base || vfxProjectileKind(base)===vfxProjectileKind(candidate)))
    .sort((a,b)=>a.name.localeCompare(b.name) || a.id-b.id);
}

function renderWeaponVfx() {
  const master=ui.master, weapon=master?.weapons.get(Number.parseInt(ui.template,16)), supported=mode()==='esp' && weapon;
  $('vfx-controls').disabled=!supported;
  setLocalizedText($('vfx-availability'),supported ? '' : message(mode()==='esp' ? 'vfx.choose-template' : 'vfx.use-full'));
  if ($('weapon-vfx').hidden) return;
  const defaults=weaponVfxDefaults(master,weapon);
  const stockId=Number.parseInt(ammoUi.choice,16) || recordForm(weapon?.fields ?? [],'NAM0');
  const custom=ammoUi.custom;
  const stockInUse=!custom.rounds.length || custom.keepVanilla;
  const stockOverrides=stockInUse && vanillaAmmoMembers(master,stockId).some(id=>vfxAmmoProjectile(master?.ammunition.get(id)));
  $('vfx-ammo-note').hidden=!supported || !stockOverrides;

  for (const [key,slot] of Object.entries(weaponVfxSlots)) {
    const select=$(`vfx-${key}`), choice=weaponVfxUi.slots[key];
    const source=slot.model ? (key==='projectile' || key==='explosion' ? vfxPath(defaults[key],slot.tag) : defaults[key])
      : defaults[key] && vfxLabel(defaults[key]);
    const options=[localizedOption(message('vfx.inherit',{source:source || message('ui.none')}),'')];
    options.push(localizedOption(message('ui.none'),'0'));
    const search=value(`vfx-${key}-search`).toLowerCase();
    for (const candidate of weaponVfxChoices(master,key,defaults.projectile)) {
      const path=vfxPath(candidate,slot.tag);
      const label=`${vfxLabel(candidate)}${path ? ` · ${path}` : ''}`;
      if (!search || label.toLowerCase().includes(search) || candidate.id===choice) options.push(new Option(label,candidate.id));
    }
    if (choice instanceof File) options.push(localizedOption(message('ui.custom-name',{name:choice.name}),'custom'));
    else if (choice>0 && !options.some(option=>option.value===String(choice))) {
      options.push(localizedOption(message('vfx.unavailable',{id:hex(choice)}),choice));
    }
    select.replaceChildren(...options);
    select.value=choice instanceof File ? 'custom' : String(choice ?? '');
  }
  for (const [key,{offset}] of Object.entries(vfxScalars)) {
    const input=$(`vfx-${key}`);
    const inherited=vfxData(defaults.projectile,'DATA',offset,'Float32');
    const fallback=Number.isFinite(inherited) ? Number(inherited.toPrecision(5)) : 0;
    input.value=weaponVfxUi.slots[key] ?? '';
    setLocalizedContent(input,'placeholder',message('ui.inherit-inherited',{inherited:fallback}));
  }
}

function initializeWeaponVfx() {
  for (const key of Object.keys(weaponVfxSlots)) {
    $(`vfx-${key}-search`).oninput=renderWeaponVfx;
    $(`vfx-${key}`).onchange=event=>{
      const choice=event.target.value;
      if (choice==='') delete weaponVfxUi.slots[key];
      else if (choice!=='custom') weaponVfxUi.slots[key]=Number(choice);
      setLocalizedText($('vfx-status'),'');
      renderWeaponVfx();
    };
    const input=$(`vfx-${key}-import`);
    if (!input) continue;
    input.onchange=async()=>{
      const file=input.files[0];
      input.value='';
      if (!file) return;
      input.disabled=true;
      refreshModExportButton();
      try {
        await readGamebryoBlocks(file,'.nif');
        weaponVfxUi.slots[key]=file;
        setLocalizedText($('vfx-status'),message('vfx.imported',{name:file.name}));
        renderWeaponVfx();
      } catch (error) {
        setLocalizedText($('vfx-status'),error.message);
      } finally {
        input.disabled=false;
        refreshModExportButton();
      }
    };
  }
  for (const key of Object.keys(vfxScalars)) {
    $(`vfx-${key}`).oninput=event=>{
      const input=event.target;
      if (input.value==='') delete weaponVfxUi.slots[key];
      else weaponVfxUi.slots[key]=input.valueAsNumber;
    };
  }
}

async function prepareWeaponVfxExport(project,master) {
  const slots=loadWeaponVfxSettings({...weaponVfxUi.slots});
  if (!Object.keys(slots).length) return null;
  const weapon=master.weapons.get(project.template);
  const defaults=weaponVfxDefaults(master,weapon);
  const result={entries:[],projectiles:[],explosions:[],ammoProjectiles:new Map(),weaponProjectile:0,impact:slots.impact};
  const models={}, selected={};
  for (const [key,{type,tag,model}] of Object.entries(weaponVfxSlots)) {
    const choice=slots[key];
    if (choice===undefined) continue;
    if (choice instanceof File) {
      await readGamebryoBlocks(choice,'.nif');
      const path=`weapons/${project.id}/vfx/${key}.nif`;
      result.entries.push([`meshes/${path}`,choice]);
      models[key]=path.replaceAll('/','\\');
    } else if (choice===0) {
      if (model) models[key]='';
    } else {
      selected[key]=type==='WEAP' ? master.weapons.get(choice) : vfxRecord(master,type,choice);
      requireValue(selected[key] && (!model || vfxPath(selected[key],tag)),message('vfx.missing-choice',{id:hex(choice)}));
      if (key==='flash') requireValue(vfxFlashEnabled(selected[key]),message('vfx.invalid-settings'));
      if (model) models[key]=vfxPath(selected[key],tag);
    }
  }
  result.casing=models.casing;

  const usesProjectile=Object.keys(slots).some(key=>key!=='casing' && key!=='impact');
  if (!usesProjectile) return result;
  let next=0xb00;
  const allocate=()=>{
    requireValue(next<0x1000,message('vfx.too-many-records'));
    return next++;
  };
  const patchModel=(fields,tag,path)=>{
    const related=tag==='MODL' ? /^(MODL|MOD[BSTD])$/ : /^(NAM1|NAM2)$/;
    const index=fields.findIndex(field=>related.test(field.tag));
    const output=fields.filter(field=>!related.test(field.tag));
    const before=output.findIndex(field=>field.tag===(tag==='NAM1' ? 'VNAM' : 'DATA'));
    if (path) output.splice(index>=0 ? index : before<0 ? output.length : before,0,{tag,bytes:zstring(path)});
    return output;
  };
  const clone=(source,id,suffix,fields)=>record(source.tag,ownForm(id),
    [{tag:'EDID',bytes:zstring(`${project.editor.slice(0,48)}${suffix}${hex(id,3)}`)},
      ...fields.filter(field=>field.tag!=='EDID' && field.tag!=='SCRI')],source.version);
  const explosionClones=new Map(), projectileClones=new Map();
  function cloneExplosion(id) {
    if (explosionClones.has(id)) return explosionClones.get(id);
    const source=vfxRecord(master,'EXPL',id);
    if (!source) return id;
    const local=allocate(), form=ownForm(local);
    result.explosions.push(clone(source,local,'VfxExpl',patchModel(source.fields,'MODL',models.explosion)));
    explosionClones.set(id,form);
    return form;
  }
  function cloneProjectile(source) {
    if (projectileClones.has(source.id)) return projectileClones.get(source.id);
    const bytes=vfxField(source,'DATA')?.slice();
    requireValue(bytes?.length>=48,message('vfx.no-projectile'));
    const data=view(bytes);
    let fields=source.fields;
    if (Object.hasOwn(models,'projectile')) {
      requireValue(!selected.projectile || vfxProjectileKind(source)===vfxProjectileKind(selected.projectile),
        message('vfx.projectile-kind'));
      fields=patchModel(fields,'MODL',models.projectile);
    }
    if (Object.hasOwn(models,'flash')) {
      fields=patchModel(fields,'NAM1',models.flash);
      const enabled=data.getUint16(0,true);
      data.setUint16(0,models.flash ? enabled|8 : enabled&~8,true);
      if (models.flash && !(enabled&8)) {
        const donor=selected.flash;
        data.setFloat32(44,vfxData(donor,'DATA',44,'Float32') || 0.04,true);
        data.setUint32(20,vfxData(donor,'DATA',20),true);
      }
    }
    if (slots.light!==undefined) data.setUint32(20,slots.light,true);
    for (const [key,{offset}] of Object.entries(vfxScalars)) {
      if (slots[key]!==undefined) data.setFloat32(offset,slots[key],true);
    }
    const explosion=vfxExplosionId(source);
    if (explosion && Object.hasOwn(models,'explosion')) data.setUint32(36,cloneExplosion(explosion),true);
    const local=allocate(), form=ownForm(local);
    result.projectiles.push(clone(source,local,'VfxProj',fields.map(field=>field.tag==='DATA' ? {tag:'DATA',bytes} : field)));
    projectileClones.set(source.id,form);
    return form;
  }

  // Stock ammo retains its own projectile override. A GunKit-owned AMMO record
  // can safely switch to a clone of its original projectile.
  const base=vfxRecord(master,'PROJ',vfxWeaponProjectile(weapon)) ?? defaults.projectile;
  if (base) result.weaponProjectile=cloneProjectile(base);
  for (const round of project.customAmmo?.records ?? []) {
    const source=vfxRecord(master,'PROJ',vfxAmmoProjectile(round.source));
    if (source) result.ammoProjectiles.set(round.id,cloneProjectile(source));
  }
  requireValue(result.projectiles.length,message('vfx.no-projectile'));
  if (Object.hasOwn(models,'explosion')) requireValue(explosionClones.size,message('vfx.no-explosion'));
  result.nextId=next;
  return result;
}
