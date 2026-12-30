'use strict';

// Repeated SNAM and WMS1 fields store the near and distant sounds, in that order.
const weaponSoundSlots=[
  ['fire-2d','Fire · first person','XNAM'],
  ['fire-3d','Fire · nearby','SNAM'],
  ['fire-dist','Fire · distant','SNAM',1],
  ['fire-loop','Fire · looping','NAM7'],
  ['empty','Empty trigger / melee swing','TNAM'],
  ['equip','Equip','NAM9'],['unequip','Unequip','NAM8'],
  ['block','Block','NAM6'],['idle','Idle','UNAM'],
  ['suppressed-2d','Suppressed fire · first person','WMS2'],
  ['suppressed-3d','Suppressed fire · nearby','WMS1'],
  ['suppressed-dist','Suppressed fire · distant','WMS1',1],
];
const weaponSoundUi={slots:{},clip:'fire-2d',audio:null,preview:null,revision:0};
const customSoundBase=0xa00;
const isSuppressor=effect=>effect===11 || effect===16;

function loadWeaponSoundSettings(slots={}) {
  requireValue(slots && typeof slots==='object' && !Array.isArray(slots)
    && Object.entries(slots).every(([key,value])=>weaponSoundSlots.some(slot=>slot[0]===key)
      && (value instanceof File || (Number.isInteger(value) && value>=0 && value<=0xffffff))),
    'Invalid weapon sound settings.');
  return slots;
}

function soundTemplateValue(template,slot) {
  const [,,tag,index=0]=slot;
  const bytes=template?.fields.filter(field=>field.tag===tag)[index]?.bytes;
  return bytes?.length===4 ? view(bytes).getUint32(0,true) : 0;
}

function effectiveWeaponSound(key,template=ui.master?.weapons.get(Number.parseInt(ui.template,16))) {
  const slot=weaponSoundSlots.find(slot=>slot[0]===key);
  return weaponSoundUi.slots[key] ?? soundTemplateValue(template,slot);
}

function applyWeaponSounds(fields,overrides,templateFields=fields) {
  const order=['SNAM','XNAM','NAM7','TNAM','NAM6','UNAM','NAM9','NAM8','WMS1','WMS2'];
  for (const [i,tag] of order.entries()) {
    const slots=weaponSoundSlots.filter(slot=>slot[2]===tag);
    if (!slots.some(([key])=>Object.hasOwn(overrides,key))) continue;
    const values=slots.map(slot=>overrides[slot[0]] ?? soundTemplateValue({fields:templateFields},slot));
    while (values.at(-1)===0) values.pop();
    const later=new Set([...order.slice(i+1),'DATA']);
    const existing=fields.findIndex(field=>field.tag===tag);
    const anchor=existing<0 ? fields.findIndex(field=>later.has(field.tag)) : existing;
    const result=fields.filter(field=>field.tag!==tag);
    result.splice(anchor<0 ? result.length : anchor,0,...values.map(id=>({tag,bytes:formBytes(id)})));
    fields=result;
  }
  return fields;
}

async function weaponSoundFormat(file) {
  const extension=file.name.toLowerCase().split('.').at(-1);
  requireValue(['wav','ogg'].includes(extension) && file.size<=32*1024*1024,'Choose a WAV or Ogg Vorbis file under 32 MiB.');
  const bytes=new Uint8Array(await file.slice(0,Math.min(65536,file.size)).arrayBuffer());
  if (extension==='ogg') {
    requireValue(signature(bytes,0)==='OggS' && bytes[26]>0
      && bytes[27+bytes[26]]===1 && legacy.decode(bytes.subarray(28+bytes[26],34+bytes[26]))==='vorbis',
    'Choose an Ogg Vorbis audio file.');
    return extension;
  }
  requireValue(signature(bytes,0)==='RIFF' && signature(bytes,8)==='WAVE','Choose a PCM WAV audio file.');
  const data=view(bytes);
  for (let i=12;i+8<=bytes.length;) {
    const size=data.getUint32(i+4,true);
    if (signature(bytes,i)==='fmt ' && size>=16 && i+24<=bytes.length) {
      const channels=data.getUint16(i+10,true);
      requireValue(data.getUint16(i+8,true)===1 && [1,2].includes(channels)
        && data.getUint16(i+22,true)===16,'Use a mono or stereo 16-bit PCM WAV.');
      return extension;
    }
    i+=8+size+(size%2);
  }
  throw new Error('The WAV file has no readable PCM format.');
}

async function prepareWeaponSoundExport(project,master) {
  const overrides={}, records=[], entries=[];
  const settings=loadWeaponSoundSettings({...weaponSoundUi.slots});
  let nextId=0;
  for (const [i,[key,label]] of weaponSoundSlots.entries()) {
    if (!Object.hasOwn(settings,key)) continue;
    const value=settings[key];
    if (!(value instanceof File)) {
      requireValue(value===0 || master.sounds.has(value),`${label} points to a sound missing from FalloutNV.esm.`);
      overrides[key]=value;
      continue;
    }
    const extension=await weaponSoundFormat(value);
    const id=customSoundBase+i;
    const localPath=`fx/gunkit/${project.id}/${key}.${extension}`;
    const bytes=new Uint8Array(36), data=view(bytes);
    bytes[0]=20; // 100 game units before attenuation.
    bytes[1]=key.endsWith('-dist') ? 60 : 30;
    const twoDimensional=key.endsWith('-2d'), loops=key==='fire-loop' || key==='idle';
    data.setUint32(4,(twoDimensional ? 1<<6 : 0)|(loops ? 1<<4 : 0),true);
    records.push(record('SOUN',ownForm(id),[
      {tag:'EDID',bytes:zstring(`${project.editor.slice(0,49)}Sound${hex(id,3)}`)},
      {tag:'OBND',bytes:new Uint8Array(12)},
      {tag:'FNAM',bytes:zstring(localPath.replaceAll('/','\\'))},
      {tag:'SNDD',bytes},
    ],master.weapons.get(project.template).version));
    entries.push([`sound/${localPath}`,value]);
    overrides[key]=ownForm(id);
    nextId=id+1;
  }
  return {overrides,records,entries,nextId};
}

function weaponSoundLabel(value) {
  if (value instanceof File) return value.name;
  return value ? ui.master?.sounds.get(value)?.name ?? hex(value) : message('ui.no-sound');
}

function normalizedWeaponSoundPath(raw) {
  const path=lowerGamePath(raw.trim()).replace(/^\/+|\/+$/g,'').replace(/^data\//,'').replace(/^sound\//,'');
  if (!path || /[:\u0000-\u001f]/.test(path) || path.split('/').some(part=>!part || part==='.' || part==='..')) return '';
  return `sound/${path}`;
}

async function findWeaponSoundFile(gameData,raw) {
  const path=normalizedWeaponSoundPath(raw);
  if (!path) return null;
  if (/\.(wav|ogg)$/.test(path)) {
    return (await findGameAsset(gameData,path,baseSoundArchives))?.file
      ?? (path.endsWith('.wav') ? (await findGameAsset(gameData,path.replace(/\.wav$/,'.ogg'),baseSoundArchives))?.file : null);
  }
  // The engine accepts a directory and picks a sound in it. Preview the first candidate.
  const prefix=`${path}/`;
  const candidates=new Set();
  const add=name=>{
    if (!name.includes('/') && /\.(wav|ogg)$/.test(name)) candidates.add(prefix+name);
  };
  for (const name of gameData.paths.keys()) if (name.startsWith(prefix)) add(name.slice(prefix.length));
  for (const archive of baseSoundArchives) {
    const index=await gameArchiveIndex(gameData,archive);
    if (!index?.fileNames) continue;
    for (const folder of index.folders.filter(folder=>folder.name===path)) {
      let offset=folder.fileNames;
      for (let i=0;i<folder.count;i++) {
        const end=index.bytes.indexOf(0,offset);
        add(lowerGamePath(displayText(index.bytes.subarray(offset,end))));
        offset=end+1;
      }
    }
  }
  for (const path of [...candidates].sort()) {
    const found=await findGameAsset(gameData,path,baseSoundArchives);
    if (found) return found.file;
  }
  return null;
}

function stopWeaponSound() {
  weaponSoundUi.revision++;
  weaponSoundUi.preview?.stop();
  weaponSoundUi.preview=null;
}

async function playWeaponSound(selected,statusId) {
  stopWeaponSound();
  const revision=weaponSoundUi.revision, status=$(statusId);
  setLocalizedText(status,message("ui.loading-sound"));
  try {
    // The desktop WebView hosts the page with NavigateToString. Decode bytes
    // directly so playback also works on that page's opaque origin.
    const audio=weaponSoundUi.audio ??= new AudioContext();
    await audio.resume();
    if (revision!==weaponSoundUi.revision) return;
    let file=selected;
    if (!(file instanceof File)) {
      const sound=ui.master?.sounds.get(selected);
      requireValue(sound?.path,'This slot has no playable sound.');
      requireValue(ui.gameData,'Choose the game Data folder to preview base-game sounds.');
      file=await findWeaponSoundFile(ui.gameData,sound.path);
      requireValue(file,'The sound could not be found in the selected game Data folder.');
    }
    if (revision!==weaponSoundUi.revision) return;
    const buffer=await audio.decodeAudioData(await file.arrayBuffer());
    if (revision!==weaponSoundUi.revision) return;
    const preview=audio.createBufferSource();
    preview.buffer=buffer;
    preview.connect(audio.destination);
    preview.onended=()=>{
      preview.disconnect();
      if (weaponSoundUi.preview===preview) weaponSoundUi.preview=null;
    };
    preview.start();
    weaponSoundUi.preview=preview;
    setLocalizedText(status,message("ui.playing-name",{name:file.name}));
  } catch (error) {
    if (revision!==weaponSoundUi.revision) return;
    stopWeaponSound();
    setLocalizedText(status,error.message);
  }
}

function renderSoundPicker(prefix,key,template) {
  const select=$(`${prefix}-select`), filter=value(`${prefix}-search`).toLowerCase();
  const selected=weaponSoundUi.slots[key], inherited=soundTemplateValue(template,weaponSoundSlots.find(slot=>slot[0]===key));
  const sounds=[...(ui.master?.sounds.values() ?? [])].filter(sound=>sound.id===selected
    || !filter || `${sound.name} ${hex(sound.id)} ${sound.path}`.toLowerCase().includes(filter));
  sounds.sort((a,b)=>a.name.localeCompare(b.name) || a.id-b.id);
  const options=[localizedOption(message("ui.inherit-value1-2",{value1:weaponSoundLabel(inherited)}),''),localizedOption(message("ui.no-sound"),'0'),
    ...sounds.map(sound=>new Option(`${sound.name} · ${hex(sound.id)}`,sound.id))];
  if (selected instanceof File) options.push(localizedOption(message("ui.custom-name",{name:selected.name}),'custom'));
  else if (selected && !ui.master?.sounds.has(selected)) options.push(localizedOption(message("ui.unavailable-value1",{value1:hex(selected)}),selected));
  select.replaceChildren(...options);
  select.value=selected instanceof File ? 'custom' : String(selected ?? '');
  $(`${prefix}-play`).disabled=!effectiveWeaponSound(key,template);
  $(`${prefix}-reset`).disabled=selected===undefined;
}

function renderWeaponSounds() {
  const template=ui.master?.weapons.get(Number.parseInt(ui.template,16));
  const active=mode()==='esp';
  $('weapon-sound-controls').disabled=!active;
  setLocalizedText($('weapon-sound-hint'),active ? message("ui.reload-sounds-are-triggered-by-the-animation")
    : message("ui.choose-full-weapon-mod-to-export-weapon"));
  if (!$('weapon-sounds').hidden) {
    const slotPicker=$('weapon-sound-slot');
    slotPicker.replaceChildren(...weaponSoundSlots.map(slot=>{
      const [key]=slot;
      return localizedOption(message('sound.slot-option',{slot:message(`sound.slot.${key}`),sound:weaponSoundLabel(effectiveWeaponSound(key,template))}),key);
    }));
    slotPicker.value=weaponSoundUi.clip;
    renderSoundPicker('weapon-sound',weaponSoundUi.clip,template);
  }
  const suppressor=isSuppressor(gunModCurrent().effect);
  $('gun-mod-sound').hidden=!suppressor;
  if (suppressor && !$('gun-mods').hidden) renderSoundPicker('gun-mod-sound','suppressed-2d',template);
  const own=effectiveWeaponSound('suppressed-2d',template), near=effectiveWeaponSound('suppressed-3d',template);
  const regular=effectiveWeaponSound('fire-2d',template) || effectiveWeaponSound('fire-3d',template);
  const fallback=own || near;
  const loop=effectiveWeaponSound('fire-loop',template);
  const summary=message(fallback ? 'sound.suppressed-active' : 'sound.suppressed-fallback',{
    sound:weaponSoundLabel(fallback || regular),
    loop:loop ? message('sound.loop-continues',{sound:weaponSoundLabel(loop)}) : '',
  });
  setLocalizedText($('weapon-sound-suppressed-summary'),summary);
  setLocalizedText($('gun-mod-sound-summary'),summary);
}

function initializeWeaponSounds() {
  setupWeaponSoundPicker('weapon-sound',()=>weaponSoundUi.clip);
  setupWeaponSoundPicker('gun-mod-sound',()=> 'suppressed-2d');
  $('weapon-sound-slot').onchange=event=>{
    stopWeaponSound();
    setLocalizedText($('weapon-sound-status'),'');
    $('weapon-sound-search').value='';
    weaponSoundUi.clip=event.target.value;
    renderWeaponSounds();
  };
  $('gun-mod-all-sounds').onclick=()=>{
    weaponSoundUi.clip='suppressed-2d';
    chooseTab($('tab-weapon-sounds'),true);
  };
}

function setupWeaponSoundPicker(prefix,currentKey) {
  const tell=message=>{ setLocalizedText($(`${prefix}-status`),message); };
  const refresh=()=>{
    stopWeaponSound();
    tell('');
    renderWeaponSounds();
  };
  $(`${prefix}-search`).oninput=()=>renderWeaponSounds();
  $(`${prefix}-select`).onchange=event=>{
    const key=currentKey(), raw=event.target.value;
    if (!raw) delete weaponSoundUi.slots[key];
    else if (raw!=='custom') weaponSoundUi.slots[key]=Number(raw);
    refresh();
  };
  $(`${prefix}-reset`).onclick=()=>{
    delete weaponSoundUi.slots[currentKey()];
    refresh();
  };
  $(`${prefix}-import`).onchange=async event=>{
    const key=currentKey(), input=event.target, [file]=input.files;
    input.value='';
    if (!file) return;
    input.disabled=true;
    try {
      await weaponSoundFormat(file);
      weaponSoundUi.slots[key]=file;
      refresh();
    } catch (error) {
      tell(error.message);
    } finally {
      input.disabled=false;
    }
  };
  $(`${prefix}-play`).onclick=()=>playWeaponSound(effectiveWeaponSound(currentKey()),`${prefix}-status`);
}
