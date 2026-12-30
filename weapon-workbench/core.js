'use strict';

// Fallout New Vegas plugin structures and fields are pinned in the authoring guide.
const utf8 = new TextEncoder();
const legacy = new TextDecoder('windows-1252');
const headerSize = 24;
const weaponId = 0x800;
const firstPersonId = 0x801;
const attachmentFormId = (index) => 0x820 + index;
const maximumAssetBytes = 128 * 1024 * 1024;
const encode = (value) => utf8.encode(value);
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const signature = (bytes, offset) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
const displayText = (bytes) => bytes ? legacy.decode(bytes.subarray(0, bytes.indexOf(0) < 0 ? bytes.length : bytes.indexOf(0))) : '';
const hex = (id, width = 8) => id.toString(16).toUpperCase().padStart(width, '0');
const luaHex = (id) => `0x${hex(id)}`;
const ownForm = (id) => 0x01000000 + id;
const ignoresNormalResistance = 1 << 0; // WEAP DNAM Flags 1.
const weaponIgnoresArmor = (dnam, override) => override ? override==='yes' : Boolean(dnam[12]&ignoresNormalResistance);
// WEAP DNAM Flags 1 (u8 at 12) and Flags 2 (u32 at 56).
const weaponFlagSpecs=[
  {id:'no-jam-after-reload',label:'No Jam After Reload',offset:56,mask:1<<2,
    help:'The first shot after a reload cannot jam.'},
  {id:'player-only',label:'Player Only',offset:56,mask:1<<0,
    help:'NPCs will pass over this weapon when choosing what to equip.'},
  {id:'cant-drop',label:"Can't Drop",offset:12,mask:1<<3,
    help:'The weapon stays with its wielder on death or disarm.'},
  {id:'range-fixed',label:'Range – Fixed',offset:56,mask:1<<5,
    help:'NPC combat styles do not scale the weapon’s range.'},
];

function validateWeaponFlags(flags={}) {
  requireValue(flags && typeof flags==='object' && !Array.isArray(flags)
    && Object.entries(flags).every(([id,setting])=>weaponFlagSpecs.some(spec=>spec.id===id)
      && ['','yes','no'].includes(setting)),'Invalid weapon flag settings.');
  return flags;
}

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function concat(parts) {
  const combined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    combined.set(part, offset);
    offset += part.length;
  }
  return combined;
}

function formBytes(id) {
  const result = new Uint8Array(4);
  view(result).setUint32(0, id, true);
  return result;
}

function zstring(text) {
  const chars = new Map(Array.from({ length: 256 }, (_, i) => [legacy.decode(Uint8Array.of(i)), i]));
  const bytes = new Uint8Array(Array.from(text).length + 1);
  let index = 0;
  for (const character of text) {
    requireValue(chars.has(character) && character !== '\0', 'ESP names and descriptions must use Windows-1252 characters.');
    bytes[index++] = chars.get(character);
  }
  return bytes;
}

function readSubrecords(bytes) {
  const result = [];
  const data = view(bytes);
  let offset = 0;
  while (offset < bytes.length) {
    requireValue(offset + 6 <= bytes.length, 'Truncated plugin subrecord.');
    let tag = signature(bytes, offset);
    let size = data.getUint16(offset + 4, true);
    offset += 6;
    if (tag === 'XXXX') {
      requireValue(size === 4 && offset + 10 <= bytes.length, 'Invalid extended subrecord.');
      size = data.getUint32(offset, true);
      tag = signature(bytes, offset + 4);
      offset += 10;
    }
    requireValue(offset + size <= bytes.length, `Truncated ${tag} subrecord.`);
    result.push({ tag, bytes: bytes.subarray(offset, offset + size) });
    offset += size;
  }
  return result;
}

function readRecord(bytes, offset, limit) {
  requireValue(offset + headerSize <= limit, 'Truncated plugin record header.');
  const data = view(bytes);
  const tag = signature(bytes, offset);
  const length = data.getUint32(offset + 4, true);
  const start = offset + headerSize;
  const end = tag === 'GRUP' ? offset + length : start + length;
  requireValue(end >= start && end <= limit, `Invalid ${tag} record length.`);
  return { tag, start, end, flags: data.getUint32(offset + 8, true), id: data.getUint32(offset + 12, true), version: data.getUint16(offset + 20, true) };
}

async function inflateExact(blob, expected, limit, label) {
  requireValue(expected <= limit, `${label} exceeds the decompression limit.`);
  const reader = blob.stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const payload = new Uint8Array(expected);
  let written = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      requireValue(written + value.length <= expected, `Invalid decompressed length for ${label}.`);
      payload.set(value, written);
      written += value.length;
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  requireValue(written === expected, `Invalid decompressed length for ${label}.`);
  return payload;
}

async function subrecordsOf(bytes, entry) {
  let payload = bytes.subarray(entry.start, entry.end);
  if (entry.flags & 0x00040000) {
    requireValue(payload.length >= 4, 'Truncated compressed record.');
    const expected = view(payload).getUint32(0, true);
    payload = await inflateExact(new Blob([payload.subarray(4)]), expected, 8 * 1024 * 1024, 'the plugin record');
  }
  return readSubrecords(payload);
}

async function readMaster(file) {
  requireValue(file.name.toLowerCase() === 'falloutnv.esm', 'Choose FalloutNV.esm from your New Vegas Data folder.');
  requireValue(file.size <= 512 * 1024 * 1024, 'The master exceeds the editor’s 512 MiB limit.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const header = readRecord(bytes, 0, bytes.length);
  requireValue(header.tag === 'TES4' && (header.flags & 1) && !(header.flags & 0x80), 'Expected the non-localized New Vegas master.');
  const fields = await subrecordsOf(bytes, header);
  const version = fields.find((entry) => entry.tag === 'HEDR');
  requireValue(version?.bytes.length === 12 && Math.abs(view(version.bytes).getFloat32(0, true) - 1.34) < 0.021 && !fields.some((entry) => entry.tag === 'MAST'), 'Choose an unmodified base-game master with no parent masters.');
  const weapons = new Map();
  const scopeOverlays = new Set();
  const ammunition = new Map(), ammoLists = new Map();
  const ammoEffects = new Map(), dpsSettings = new Map(), sounds = new Map();
  const vfx=new Map([...vfxFormTypes].map(type=>[type,new Map()]));
  const staticGroups = [];
  for (let offset = header.end; offset < bytes.length;) {
    const group = readRecord(bytes, offset, bytes.length);
    const label = signature(bytes, offset + 8);
    offset = group.end;
    if (group.tag !== 'GRUP') continue;
    if (label === 'STAT') staticGroups.push(group);
    if (!['WEAP','AMMO','FLST','AMEF','GMST','SOUN'].includes(label) && !vfx.has(label)) continue;
    for (let child = group.start; child < group.end;) {
      const entry = readRecord(bytes, child, group.end);
      child = entry.end;
      if (entry.tag !== label || (entry.flags & 0x20) || entry.id <= 0 || entry.id > 0xffffff) continue;
      const fields = await subrecordsOf(bytes, entry);
      const editor = displayText(recordField(fields,'EDID'));
      const name = displayText(recordField(fields,'FULL')) || editor;
      if (vfx.has(label)) {
        vfx.get(label).set(entry.id,{...entry,fields,editor,name:name || hex(entry.id)});
        continue;
      }
      if (label==='SOUN') {
        sounds.set(entry.id,{id:entry.id,name:name || hex(entry.id),path:displayText(recordField(fields,'FNAM'))});
        continue;
      }
      if (label==='AMEF') {
        const data=recordField(fields,'DATA');
        if (data?.length===12) {
          const decoded=view(data);
          ammoEffects.set(entry.id,{type:decoded.getUint32(0,true),operation:decoded.getUint32(4,true),value:decoded.getFloat32(8,true)});
        }
        continue;
      }
      if (label==='GMST') {
        const key=editor.toLowerCase(), data=recordField(fields,'DATA');
        if (Object.hasOwn(defaultDpsSettings,key) && data?.length===4) {
          const number=view(data).getFloat32(0,true);
          if (Number.isFinite(number)) dpsSettings.set(key,number);
        }
        continue;
      }
      if (label !== 'WEAP') {
        const record={...entry,fields,editor,name};
        if (label==='AMMO') ammunition.set(entry.id,record);
        else ammoLists.set(entry.id,{...record,members:fields.filter(field=>field.tag==='LNAM' && field.bytes.length===4)
          .map(field=>view(field.bytes).getUint32(0,true))});
        continue;
      }
      const scope = scopeOverlayPath(displayText(fields.find(field=>field.tag==='MOD3')?.bytes));
      if (scope) scopeOverlays.add(scope);
      const dnam = fields.find((field) => field.tag === 'DNAM')?.bytes;
      const data = fields.find((field) => field.tag === 'DATA')?.bytes;
      if (!dnam || dnam.length < 68 || !data || data.length !== 15 || (dnam[12] & 0xa0)) continue;
      if (editor) weapons.set(entry.id, { ...entry, fields, editor, name });
    }
  }
  requireValue(weapons.size > 0, 'No compatible playable WEAP templates were found in this master.');
  const viewmodels = new Map();
  const wanted = new Set([...weapons.values()].map(weaponViewmodelId).filter(Boolean));
  for (const group of staticGroups) {
    for (let child = group.start; child < group.end && wanted.size;) {
      const entry = readRecord(bytes, child, group.end);
      child = entry.end;
      if (entry.tag !== 'STAT' || (entry.flags & 0x20) || !wanted.has(entry.id)) continue;
      wanted.delete(entry.id);
      const fields = await subrecordsOf(bytes, entry);
      const path = displayText(fields.find(field => field.tag === 'MODL')?.bytes);
      if (path) viewmodels.set(entry.id, path);
    }
  }
  let distribution;
  for (const [id,list] of ammoLists) {
    if (!list.members.length || !list.members.every(member=>ammunition.has(member))) ammoLists.delete(id);
  }
  return { weapons, ammunition, ammoLists, ammoEffects, dpsSettings, sounds, vfx, viewmodels, scopeOverlays, version: header.version,
    distribution:()=>distribution ??= readWorldDistribution(bytes,header.end) };
}

function weaponViewmodelId(weapon) {
  const bytes = weapon.fields.find(field => field.tag === 'WNAM')?.bytes;
  return bytes?.length === 4 ? view(bytes).getUint32(0, true) : 0;
}

function writeSubrecords(fields) {
  return concat(fields.flatMap(({ tag, bytes }) => {
    const header = new Uint8Array(bytes.length > 0xffff ? 16 : 6);
    const data = view(header);
    if (header.length === 16) {
      header.set(encode('XXXX'));
      data.setUint16(4, 4, true);
      data.setUint32(6, bytes.length, true);
      header.set(encode(tag), 10);
    } else {
      header.set(encode(tag));
      data.setUint16(4, bytes.length, true);
    }
    return [header, bytes];
  }));
}

function record(tag, id, fields, version, flags = 0) {
  const payload = writeSubrecords(fields);
  const header = new Uint8Array(headerSize);
  const data = view(header);
  header.set(encode(tag));
  data.setUint32(4, payload.length, true);
  data.setUint32(8, flags, true);
  data.setUint32(12, id, true);
  data.setUint16(20, version, true);
  return concat([header, payload]);
}

function group(label, child) {
  const header = new Uint8Array(headerSize);
  header.set(encode('GRUP'));
  view(header).setUint32(4, headerSize + child.length, true);
  header.set(encode(label), 8);
  return concat([header, child]);
}

const stats = {
  damage:    { label: 'Base damage',          max: 32767,  tag: 'DATA', offset: 12, type: 'Int16' },
  fire_rate: { label: 'Fire rate',            max: 120,    tag: 'DNAM', offset: 64, type: 'Float32', positive: true,
    hint: 'Shots per second while holding the trigger in automatic mode.' },
  attack_rate: { label: 'Attack shots per second', max: 120, tag: 'DNAM', offset: 88, type: 'Float32', plugin: true,
    hint: 'Used for weapon-card DPS and as the firing-rate fallback when no attack clip timing is available.' },
  attack_anim_mult: { label: 'Attack animation multiplier', max: 100, tag: 'DNAM', offset: 60, type: 'Float32', plugin: true, positive: true,
    hint: 'Speeds up the attack clip and actual semi-auto firing. Doubling the inherited value halves the clip’s time between shots.' },
  spread:    { label: 'Minimum spread',       max: 90,     tag: 'DNAM', offset: 16, type: 'Float32' },
  clip_size: { label: 'Magazine capacity',    max: 255,    tag: 'DATA', offset: 14, type: 'Uint8' },
  value:     { label: 'Value in caps',        max: 2147483647, tag: 'DATA', offset: 0, type: 'Int32' },
  weight:    { label: 'Weight',               max: 10000,  tag: 'DATA', offset: 8,  type: 'Float32' },
  health:    { label: 'Condition capacity',   max: 2147483647, tag: 'DATA', offset: 4, type: 'Int32', plugin: true },
  reach:     { label: 'Reach',                max: 1000,   tag: 'DNAM', offset: 8, type: 'Float32', plugin: true },
  anim_mult: { label: 'Animation multiplier', max: 100,   tag: 'DNAM', offset: 4, type: 'Float32', plugin: true, positive: true,
    hint: 'The game multiplies this by the attack animation multiplier to get attack clip speed.' },
  ammo_use:  { label: 'Ammo used per attack',  max: 255,    tag: 'DNAM', offset: 14, type: 'Uint8', plugin: true },
  sight_fov: { label: 'Aim field of view (degrees)', max: 179, tag: 'DNAM', offset: 28, type: 'Float32', plugin: true, positive: true },
  regen_rate: { label: 'Ammo recharge time (seconds)', max: 10000, tag: 'DNAM', offset: 176, type: 'Float32', plugin: true },
};

function inheritedStat(template, name) {
  const { tag, type, offset } = stats[name];
  const bytes = template?.fields.find((field) => field.tag === tag)?.bytes;
  const width = type.endsWith('32') ? 4 : type.endsWith('16') ? 2 : 1;
  if (!bytes || offset + width > bytes.length) return undefined;
  const result = view(bytes)[`get${type}`](offset, true);
  return Number.isFinite(result) ? Number(result.toFixed(5)) : undefined;
}

function writePlugin(project, master, assets, upgrades, distribution=[]) {
  const source = master.weapons.get(project.template);
  let fields = source.fields.filter((field) => field.tag !== 'SCRI');
  const set = (tag, bytes, before) => {
    const i = fields.findIndex((item) => item.tag === tag);
    if (i >= 0) {
      fields[i] = { tag, bytes };
    } else {
      const target = fields.findIndex((item) => Array.isArray(before) ? before.includes(item.tag) : item.tag === before);
      fields.splice(target < 0 ? fields.length : target, 0, { tag, bytes });
    }
  };
  set('EDID', zstring(project.editor), 'FULL');
  set('FULL', zstring(project.name), 'MODL');
  for (const tag of ['DATA', 'DNAM']) {
    const original = fields.find((field) => field.tag === tag).bytes;
    let size=original.length;
    if (tag==='DNAM') {
      if (upgrades || 'regen_rate' in project.stats) size=Math.max(size,196);
      // Keep the whole required portion of DNAM when adding a field to a short record.
      else if ('attack_rate' in project.stats && size<92) size=120;
    }
    const patched = new Uint8Array(size);
    patched.set(original);
    const data = view(patched);
    if (tag==='DNAM' && assets.vfx?.weaponProjectile) data.setUint32(36,assets.vfx.weaponProjectile,true);
    for (const [key, value] of Object.entries(project.stats)) {
      const spec = stats[key];
      if (spec.tag === tag) data[`set${spec.type}`](spec.offset, value, true);
    }
    if (tag === 'DNAM' && project.automatic !== '') {
      patched[12] = project.automatic === 'yes' ? patched[12] | 2 : patched[12] & ~2;
    }
    if (tag==='DNAM' && project.ignoreResistance) {
      patched[12]=weaponIgnoresArmor(original,project.ignoreResistance)
        ? patched[12]|ignoresNormalResistance : patched[12]&~ignoresNormalResistance;
    }
    if (tag==='DNAM' && project.weaponFlags) {
      for (const {id,offset,mask} of weaponFlagSpecs) {
        const setting=project.weaponFlags[id];
        if (!setting) continue;
        const current=offset===12 ? data.getUint8(offset) : data.getUint32(offset,true);
        const updated=setting==='yes' ? current|mask : current&~mask;
        if (offset===12) data.setUint8(offset,updated);
        else data.setUint32(offset,updated,true);
      }
    }
    if (tag==='DNAM' && upgrades) {
      for (let i=0;i<3;i++) {
        const mod=upgrades.slots.find(slot=>slot.index===i);
        data.setUint32(140+4*i,mod?.effect ?? 0,true);
        data.setFloat32(152+4*i,mod?.amount ?? 0,true);
        data.setFloat32(184+4*i,mod?.second ?? 0,true);
      }
      // Use the base reload group for new magazine upgrades.
      patched[173]=patched[15];
      if (upgrades.slots.some(mod=>mod.effect===14) && !(data.getFloat32(28,true)>0)) {
        data.setFloat32(28,45,true);
      }
      const scopeFromMod=1<<13, nightVision=1<<12;
      const flags=data.getUint32(56,true);
      if (upgrades.scope) {
        patched[12] |= 1<<2;
        const scopedFlags=flags | scopeFromMod;
        data.setUint32(56,upgrades.scope.nightVision ? scopedFlags | nightVision : scopedFlags & ~nightVision,true);
      } else if (flags & scopeFromMod) {
        // The new upgrade set replaces the template's scope attachment.
        patched[12] &= ~(1<<2);
        data.setUint32(56,flags & ~(scopeFromMod | nightVision),true);
      }
    }
    set(tag, patched);
  }
  const customAmmo=project.customAmmo;
  if (customAmmo?.records.length) set('NAM0',formBytes(ownForm(customAmmoListId)),'DATA');
  else if (project.ammo) set('NAM0', formBytes(project.ammo), 'DATA');
  if (assets.third || assets.first || upgrades) {
    const useSoundOverrides=upgrades?.slots.some(mod=>mod.effect===11 || mod.effect===16);
    fields = fields.filter(({ tag }) => !/^(MWD[1-7]|WNM[1-7]|WMI[1-3])$/.test(tag)
      && (useSoundOverrides || !/^WMS[12]$/.test(tag)));
  }
  if (assets.sounds) fields=applyWeaponSounds(fields,assets.sounds.overrides,source.fields);
  if (assets.third) {
    fields = fields.filter(({ tag }) => !/^(MOD[45]|MO[45][TSD]|MOD[TSD]|WNAM)$/.test(tag));
    set('MODL', zstring(`weapons\\${project.id}\\weapon.nif`), 'DATA');
  }
  if (upgrades?.scope?.replaceOverlay) {
    fields=fields.filter(({tag})=>!/^MO3[TSD]$/.test(tag));
    set('MOD3',zstring(upgrades.scope.model),['MOD4','MOD5','ICON','MICO','EITM','EAMT','NAM0','DATA']);
  }
  if (assets.first) set('WNAM', formBytes(ownForm(firstPersonId)), 'DATA');
  if (assets.vfx?.casing!==undefined) {
    fields=fields.filter(({tag})=>!/^MO2[TSD]$/.test(tag));
    if (assets.vfx.casing) set('MOD2',zstring(assets.vfx.casing),['MOD3','MOD4','MOD5','ICON','MICO','EITM','EAMT','NAM0','DATA']);
    else fields=fields.filter(({tag})=>tag!=='MOD2');
  }
  if (assets.vfx?.impact!==undefined) set('INAM',formBytes(assets.vfx.impact),['WNAM','SNAM','XNAM','DATA']);

  const groups = [];
  const statics=[];
  const addStatic=(id,suffix,model)=>statics.push(record('STAT',ownForm(id),[
    {tag:'EDID',bytes:zstring(project.editor+suffix)},{tag:'MODL',bytes:zstring(model)},
  ],source.version));
  if (assets.first) addStatic(firstPersonId,'Viewmodel',`weapons\\${project.id}\\first-person.nif`);
  const itemMods=[];
  if (upgrades) {
    for (const {mask,world,first} of upgrades.variants) {
      set(`MWD${mask}`,zstring(world),['VANM','NNAM','INAM','WNAM','SNAM','XNAM','NAM7','TNAM','NAM6','UNAM','NAM9','NAM8','DATA']);
      addStatic(0x810+mask,`ViewmodelMod${mask}`,first);
    }
    const modEnd=['SNAM','XNAM','NAM7','TNAM','NAM6','UNAM','NAM9','NAM8','DATA'];
    for (const {mask} of upgrades.variants) set(`WNM${mask}`,formBytes(ownForm(0x810+mask)),modEnd);
    for (const mod of upgrades.slots) {
      const number=mod.index+1, local=attachmentFormId(mod.index);
      const data=new Uint8Array(8);
      view(data).setUint32(0,mod.value,true);
      set(`WMI${number}`,formBytes(ownForm(local)),modEnd);
      itemMods.push(record('IMOD',ownForm(local),[
        {tag:'EDID',bytes:zstring(`${project.editor}Mod${number}`)},
        {tag:'OBND',bytes:new Uint8Array(12)},
        {tag:'FULL',bytes:zstring(mod.name)},
        {tag:'MODL',bytes:zstring(mod.model)},
        {tag:'DESC',bytes:zstring(mod.description)},
        {tag:'DATA',bytes:data},
      ],source.version));
    }
  }
  if (statics.length) groups.push(group('STAT',concat(statics)));
  const weapon=record('WEAP',ownForm(weaponId),fields,source.version,source.flags & ~0x00040001);
  groups.push(group('WEAP', weapon));
  if (itemMods.length) groups.push(group('IMOD',concat(itemMods)));
  const soundRecords=assets.sounds?.records ?? [];
  if (soundRecords.length) groups.push(group('SOUN',concat(soundRecords)));
  const projectiles=assets.vfx?.projectiles ?? [], explosions=assets.vfx?.explosions ?? [];
  if (projectiles.length) groups.push(group('PROJ',concat(projectiles)));
  if (explosions.length) groups.push(group('EXPL',concat(explosions)));
  const ammoEffects=customAmmo?.effectRecords ?? [];
  if (ammoEffects.length) {
    groups.push(group('AMEF',concat(ammoEffects.map(effect=>writeAmmoEffect(project.editor,effect,source.version)))));
  }
  if (customAmmo?.records.length) {
    groups.push(group('AMMO',concat(customAmmo.records.map(ammo=>writeAmmoRecord(project.editor,ammo,assets.vfx?.ammoProjectiles.get(ammo.id))))));
    groups.push(group('FLST',record('FLST',ownForm(customAmmoListId),[
      {tag:'EDID',bytes:zstring(`${project.editor.slice(0,53)}AmmoList`)},
      ...customAmmo.members.map(member=>({tag:'LNAM',bytes:formBytes(member)})),
    ],source.version)));
  }
  const variants=distribution.filter(entry=>entry.chance<100);
  if (variants.length) groups.push(group('LVLI',concat(variants.map(entry=>record('LVLI',ownForm(entry.wrapper),[
    {tag:'EDID',bytes:zstring(`${project.editor.slice(0,52)}Spawn${hex(entry.wrapper,3)}`)},
    {tag:'LVLD',bytes:Uint8Array.of(100-entry.chance)},
    {tag:'LVLF',bytes:Uint8Array.of(0)},
    {tag:'LVLO',bytes:writeLeveledItem(ownForm(entry.item),1,entry.count)},
  ],source.version)))));
  const hedr = new Uint8Array(12);
  const header = view(hedr);
  header.setFloat32(0, 1.34, true);
  const ammoCount=customAmmo?.records.length ?? 0;
  header.setInt32(4,groups.length+statics.length+itemMods.length+variants.length+1+ammoEffects.length+soundRecords.length
    +projectiles.length+explosions.length+(ammoCount ? ammoCount+1 : 0),true);
  const next=upgrades ? 0x821+Math.max(...upgrades.slots.map(mod=>mod.index))
    : assets.first ? firstPersonId+1 : weaponId+1;
  const nextAfterAmmo=ammoEffects.reduce((nextId,effect)=>Math.max(nextId,effect.id+1),customAmmoListId+1);
  header.setUint32(8,Math.max(ammoCount ? nextAfterAmmo : next,assets.sounds?.nextId ?? 0,assets.vfx?.nextId ?? 0,
    variants.length ? variants.at(-1).wrapper+1 : 0),true);
  const pluginHeader = record('TES4', 0, [
    { tag: 'HEDR', bytes: hedr },
    { tag: 'CNAM', bytes: zstring(project.author) },
    { tag: 'SNAM', bytes: zstring(`Weapon mod for ${project.name}`) },
    { tag: 'MAST', bytes: zstring('FalloutNV.esm') },
    { tag: 'DATA', bytes: new Uint8Array(8) },
  ], master.version);
  return concat([pluginHeader, ...groups]);
}

const quote = (text) => JSON.stringify(text);
const validModId = (id) => /^[a-z0-9][a-z0-9-]{2,39}$/.test(id)
  && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9]|enabled|visualbudgetms)$/.test(id);
const spawnPrefix = (id) => `WW_${id.replaceAll('-', '_')}_`;

function spawnCommands(project, slots = [], rounds = project.customAmmo?.records ?? []) {
  const command = `${spawnPrefix(project.id)}Give`;
  return [
    {name:project.name || 'Weapon',command,item:weaponId,count:1},
    ...slots.map(({index,name})=>({
      name:name.trim() || `Attachment slot ${index+1}`,
      command:`${command}Mod${index+1}`,item:attachmentFormId(index),count:1,
    })),
    ...rounds.map((round,index)=>({
      name:ammoRoundLabel(round,index),
      command:`${command}Ammo${round.id-customAmmoStart+1}`,item:round.id,count:25,
    })),
  ];
}

const luaString = (text) => `"${text.replace(/["\\\u0000-\u001f\u007f]/g, (char) => {
  if (char === '"' || char === '\\') return `\\${char}`;
  return `\\${String(char.charCodeAt(0)).padStart(3, '0')}`;
})}"`;

function codeFiles(project,slots=[],distribution=[]) {
  const plugin = project.mode === 'esp';
  const world=plugin && distribution.length>0;
  const wasm=plugin && !world && !project.customAmmo?.records.length;
  const permissions = ['game.read', 'game.write', 'script.functions'];
  if (!plugin || world) permissions.push('content.define');
  if (world) permissions.push('events');
  const prefix = spawnPrefix(project.id);
  const [{command}] = spawnCommands(project);
  const manifest = [
    `id = ${quote(project.id)}`, `name = ${quote(project.name)}`, `version = ${quote(project.version)}`,
    ...(wasm ? ['api = "0.1"', 'component = "mod.wasm"'] : ['api = "0.2"', 'runtime = "luau"', 'scripts = ["main.luau"]']),
    `authors = [${quote(project.author)}]`, 'license = "UNLICENSED"',
    `description = ${quote(`GunKit export for ${project.name}`)}`, `function-prefix = ${quote(prefix)}`,
    `permissions = ${JSON.stringify(permissions)}`,
    ...(!wasm ? [`script-permissions = ${JSON.stringify(permissions)}`] : []),
    ...(plugin ? ['', '[load]', `plugins = ["FalloutNV.esm", ${quote(`${project.id}.esp`)}]`] : []),
  ].join('\n') + '\n';
  if (wasm) return { manifest, command };
  if (plugin) return {manifest,command,script:espSpawnScript(project,slots,distribution)};
  const args = Object.entries(project.stats).map(([key, value]) => `        ${key} = ${value},`);
  if (project.ammo) args.push(`        ammo = assert(forms.resolve("FalloutNV.esm", ${luaHex(project.ammo)})),`);
  const script = `-- Generated by GunKit.
local give_call
local weapon

function on_init()
    local result, issue = content.define_weapon({
        key = ${luaString(project.editor)},
        name = ${luaString(project.name)},
        clone_from = assert(forms.resolve("FalloutNV.esm", ${luaHex(project.template)})),
${args.join('\n')}
    })
    assert(result, tostring(issue))
    weapon = result.form_id
    give_call = assert(script.register_function(${luaString(command)}, {}, "int"))
    log.info(${luaString(`Weapon ready. Console command: ${command}`)})
end

function on_call(id, args, context)
    if id ~= give_call then error("Unknown function ID") end
    local item = assert(weapon, "Weapon registration did not complete")
    inventory.add(0x00000014, item, 1)
    return 1
end
`;
  return { manifest, script, command };
}

function formId(text, label) {
  requireValue(/^(?:0x)?[0-9a-f]{1,8}$/i.test(text), `${label} must be a nonzero base-game local FormID in hexadecimal.`);
  const parsed = Number.parseInt(text.replace(/^0x/i, ''), 16);
  requireValue(parsed > 0 && parsed <= 0xffffff, `${label} must be nonzero and contain no load-order index.`);
  return parsed;
}

function validatedProject(input, master) {
  const { id, editor, name, author, mode, automatic, modVersion } = input;
  const plugin = mode === 'esp';
  requireValue(plugin || mode === 'code', 'Choose an export mode.');
  requireValue(validModId(id), 'Mod ID needs 3–40 lowercase letters, digits or hyphens and an unreserved portable folder name.');
  const version = plugin ? modVersion : '1.0.0';
  const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(version);
  requireValue(version.length <= 48 && semver && semver.slice(1, 4).every((part) => BigInt(part) <= 18446744073709551615n)
    && !semver[4]?.split('.').some((part) => /^0\d+$/.test(part)), 'Use a SemVer mod version such as 1.0.0 or 1.1.0-beta.1.');
  requireValue(/^[a-z][a-z0-9_]{1,63}$/i.test(editor), 'Editor ID needs 2–64 letters, digits or underscores and must start with a letter.');
  for (const [label, text] of [['Weapon name', name], ['Author', author]]) {
    requireValue(encode(text).length >= 1 && encode(text).length <= 128 && !/[\u0000-\u001f\u007f]/.test(text), `${label} needs 1–128 UTF-8 bytes and no control characters.`);
    if (plugin) zstring(text);
  }
  requireValue(['', 'yes', 'no'].includes(automatic) && (plugin || !automatic), 'Automatic mode is only available with an ESP.');
  const ignoreResistance=input.ignoreResistance ?? '';
  requireValue(['','yes','no'].includes(ignoreResistance) && (plugin || !ignoreResistance),
    'Ignoring normal weapon resistance requires Full weapon mod mode.');
  const weaponFlags=validateWeaponFlags(input.weaponFlags);
  requireValue(plugin || !Object.values(weaponFlags).some(Boolean),'Weapon flag overrides require Full weapon mod mode.');
  const template = formId(input.template, 'Template FormID');
  const ammo = input.ammo ? formId(input.ammo, 'Ammo FormID') : null;
  if (plugin) {
    requireValue(master, 'Load FalloutNV.esm to build the full weapon mod.');
    requireValue(master.weapons.has(template), 'Select a playable template from the loaded master.');
    requireValue(!ammo || master.ammunition.has(ammo) || master.ammoLists.has(ammo), 'Choose ammunition or an ammo list from FalloutNV.esm.');
  }
  const values = {};
  for (const [key, raw] of Object.entries(input.stats)) {
    const spec = stats[key];
    if (raw === '') continue;
    requireValue(spec && (plugin || !spec.plugin), 'Remove fields that are unavailable in the selected export mode.');
    const value = Number(raw);
    const max = plugin ? spec.max : ({ damage: 100000, clip_size: 65535 }[key] ?? spec.max);
    const integer = spec.type !== 'Float32' && (plugin || key !== 'damage');
    requireValue(Number.isFinite(value) && value >= 0 && value <= max && (!spec.positive || Math.fround(value) > 0) && (!integer || Number.isInteger(value)), `${spec.label} must be ${spec.positive ? 'greater than 0' : 'at least 0'} and at most ${max}${integer ? ' (whole number)' : ''}.`);
    values[key] = value;
  }
  const customAmmo=plugin ? prepareCustomAmmo(input.customAmmo,master,template,ammo) : null;
  return { id, editor, name, author, mode, version, template, ammo, customAmmo, automatic, ignoreResistance, weaponFlags, stats: values };
}

function portableFilename(name, extension) {
  return /^[a-z0-9][a-z0-9_. -]{0,119}$/i.test(name) && !name.includes('..') && name.toLowerCase().endsWith(extension) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name);
}

async function validateNetImmerse(file, extension) {
  requireValue(file.size > 48 && file.size <= maximumAssetBytes && file.name.toLowerCase().endsWith(extension), `Choose a ${extension.toUpperCase()} file under 128 MiB.`);
  const header = new Uint8Array(await file.slice(0, 80).arrayBuffer());
  const lineEnd = header.indexOf(10);
  const label = 'Gamebryo File Format, Version 20.2.0.7';
  requireValue(lineEnd === label.length && legacy.decode(header.subarray(0, lineEnd)) === label && view(header).getUint32(lineEnd + 1, true) === 0x14020007 && header[lineEnd + 5] === 1 && view(header).getUint32(lineEnd + 6, true) === 11, `${file.name} is not a little-endian New Vegas Gamebryo file (20.2.0.7, user version 11).`);
}
