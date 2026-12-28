'use strict';

const $ = (id) => document.getElementById(id);
$('credits-open').onclick = () => $('credits-dialog').showModal();
const ui = { stats: {}, template: '434F', master: null, gameData: null, gameSource: null, third: null, first: null, textures: [], materials: new Map(), textureRevision: 0, textureConverting: false, exportInProgress: false, rigExports: {}, rigSnapshots: {}, fp: [], tp: [] };
const templateStatFields=['damage','clip_size','weight','fire_rate','attack_anim_mult','spread','value','health','ammo_use'];
const value = (id) => $(id).value.trim();
const mode = () => document.querySelector('input[name=mode]:checked').value;
const fileOptions = ['game-data-folder', 'master-file', 'third-file', 'first-file', 'texture-files', 'fp-clips', 'tp-clips', 'gun-mod-model', 'gun-mod-overlay', 'weapon-sound-import', 'gun-mod-sound-import'];

function status(message, failed = false) {
  $('status').textContent = message;
  $('status').dataset.error = String(failed);
}

function readWeaponFlags() {
  return Object.fromEntries(weaponFlagSpecs.map(({id})=>[id,value(`flag-${id}`)]).filter(([,setting])=>setting));
}

function inputProject() {
  return {
    mode: mode(), id: value('mod-id'), editor: value('editor-id'), name: value('name'), author: value('author'),
    modVersion: value('mod-version'),
    template: mode() === 'esp' ? ui.template : value('template-id'),
    ammo: ammoUi.choice, customAmmo:ammoUi.custom,
    automatic: mode() === 'esp' ? value('automatic') : '',
    ignoreResistance: mode() === 'esp' ? value('ignore-resistance') : '',
    weaponFlags: mode() === 'esp' ? readWeaponFlags() : {},
    stats: Object.fromEntries(Object.entries(ui.stats).filter(([key]) => mode() === 'esp' || !stats[key].plugin)),
  };
}

function updateSummary() {
  const project = inputProject();
  const plugin = project.mode === 'esp';
  $('summary-name').textContent = project.name || 'Unnamed weapon';
  $('summary-id').textContent = project.id || 'No mod ID';
  $('summary-mode').textContent = plugin ? 'ESP + Code Mod' : 'Luau prototype';
  $('summary-stats').textContent = Object.values(project.stats).filter(Boolean).length + Number(Boolean(project.ammo) || (plugin && project.customAmmo.rounds.length>0)) + [project.automatic,project.ignoreResistance].filter(Boolean).length + Object.keys(project.weaponFlags).length;
  $('summary-meshes').textContent = plugin ? Number(Boolean(ui.third)) + Number(Boolean(ui.first)) : '0';
  $('summary-clips').textContent = plugin ? ui.fp.length + ui.tp.length : '0';
  $('readiness').textContent = plugin ? (ui.master ? 'Exports separate mod and Code Mod folders' : 'Requires the base game master') : 'Exports a Luau package with a test command';
  if (!$('spawn-commands').hidden) renderSpawnCommands();
}

function selectTemplate() {
  const picker = $('template-select');
  picker.replaceChildren(new Option('Load the master to choose a weapon', ''));
  picker.disabled = !ui.master;
  if (!ui.master) { refreshTemplateUnpack(); return; }
  const sorted = [...ui.master.weapons.values()].sort((a, b) => a.name.localeCompare(b.name) || a.editor.localeCompare(b.editor));
  picker.replaceChildren(new Option('Select a weapon', ''), ...sorted.map((weapon) => new Option(`${weapon.name} · ${weapon.editor} · ${hex(weapon.id)}`, hex(weapon.id, 1))));
  const selected = Number.parseInt(ui.template, 16);
  picker.value = ui.master.weapons.has(selected) ? hex(selected, 1) : '';
  refreshTemplateUnpack();
}

function updateStats() {
  const plugin = mode() === 'esp';
  const template = ui.master?.weapons.get(Number.parseInt(ui.template, 16));
  const fields = $('stat-fields');
  fields.replaceChildren();
  const defaults=template ? templateStatFields : ['damage','clip_size','weight'];
  const visible=new Set([...defaults,...Object.keys(ui.stats)]);
  for (const key of visible) {
    const current=ui.stats[key] ?? '';
    const spec = stats[key];
    if (!plugin && spec.plugin) continue;
    const wrapper = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'stat-top';
    const label = document.createElement('label');
    label.textContent = spec.label;
    label.htmlFor = `stat-${key}`;
    const remove = document.createElement('button');
    remove.className = 'remove-stat';
    remove.textContent = defaults.includes(key) ? 'Reset' : 'Remove';
    remove.hidden=defaults.includes(key) && !current;
    remove.setAttribute('aria-label', `${remove.textContent} ${spec.label}`);
    remove.onclick = () => {
      delete ui.stats[key];
      updateStats();
      updateSummary();
      ($(`stat-${key}`) ?? $('stat-picker')).focus();
    };
    title.append(label, remove);
    const input = document.createElement('input');
    input.id = label.htmlFor;
    input.type = 'number';
    input.step = spec.type === 'Float32' || (!plugin && key === 'damage') ? 'any' : '1';
    const inherited = plugin ? inheritedStat(template, key) : undefined;
    input.placeholder = inherited === undefined || !plugin ? 'Inherit' : `Inherit (${inherited})`;
    input.value = current || (inherited ?? '');
    input.dataset.inherited=String(!current && inherited!==undefined);
    input.oninput = () => {
      ui.stats[key] = input.value;
      input.dataset.inherited='false';
      if (defaults.includes(key)) remove.hidden=!input.value;
      updateSummary();
      renderDps();
    };
    input.onblur=()=>{
      if (!input.value && inherited!==undefined) {
        input.value=String(inherited);
        input.dataset.inherited='true';
      }
    };
    wrapper.append(title, input);
    if (spec.hint) {
      const hint=document.createElement('small');
      hint.id=`${input.id}-hint`;
      hint.textContent=spec.hint;
      input.setAttribute('aria-describedby',hint.id);
      wrapper.append(hint);
    }
    fields.append(wrapper);
  }
  const options = Object.entries(stats).filter(([key, spec]) => !visible.has(key) && (plugin || !spec.plugin));
  const select = $('stat-picker');
  select.replaceChildren(...options.map(([key, spec]) => new Option(spec.label, key)));
  if (!options.length) select.add(new Option('All available fields are shown', ''));
  select.disabled = $('add-stat').disabled = !options.length;
  renderAmmoSettings();
  const dnam=template && recordField(template.fields,'DNAM');
  $('automatic').options[0].textContent=dnam ? `Inherit (${dnam[12]&2 ? 'automatic' : 'non-automatic'})` : 'Inherit';
  $('ignore-resistance').options[0].textContent=dnam ? `Inherit (${weaponIgnoresArmor(dnam) ? 'on' : 'off'})` : 'Inherit';
  for (const {id,offset,mask} of weaponFlagSpecs) {
    const flags=dnam && (offset===12 ? dnam[offset] : view(dnam).getUint32(offset,true));
    $(`flag-${id}`).options[0].textContent=dnam ? `Inherit (${flags&mask ? 'on' : 'off'})` : 'Inherit';
  }
}

function updateMeshes() {
  $('third-name').textContent = ui.third?.name || 'Inherit template mesh';
  $('first-name').textContent = ui.first?.name || (ui.third ? 'Use the world mesh' : 'Inherit template mesh');
  $('texture-name').textContent = ui.textures.length ? `${ui.textures.length} DDS file${ui.textures.length === 1 ? '' : 's'} selected` : 'Use the paths referenced by your NIF.';
  $('clear-third').hidden = !ui.third;
  $('clear-first').hidden = !ui.first;
  $('clear-textures').hidden = !ui.textures.length;
  updateCollisionControls();
}

function updateCollisionControls() {
  $('collision-generate').disabled=!ui.third || value('collision-mode')==='original';
  $('collision-status').hidden=true;
}

$('collision-mode').onchange=updateCollisionControls;
$('collision-generate').onclick=async()=>{
  const selected=ui.third, setting=value('collision-mode');
  const feedback=$('collision-status');
  feedback.dataset.error='false';
  feedback.textContent='Generating collision…';
  feedback.hidden=false;
  try {
    const file=ui.rigExports.third?.() ?? selected;
    const result=await addDroppedCollision(file,setting);
    if (ui.third!==selected || value('collision-mode')!==setting) return;
    feedback.textContent={
      hull:'Fitted convex hull ready for export.',
      box:setting==='hull'?'The mesh could not form a 3D hull. A padded box is ready for export.':'Bounding box ready for export.',
      original:'The world NIF already has collision. GunKit will preserve it.',
    }[result.kind];
  } catch (error) {
    if (ui.third!==selected || value('collision-mode')!==setting) return;
    feedback.dataset.error='true';
    feedback.textContent=error.message;
  }
};

function updateClips(pov) {
  const list = $(`${pov}-list`);
  list.replaceChildren();
  ui[pov].forEach((clip, i) => {
    const item = document.createElement('li');
    const label = document.createElement('label');
    label.textContent = clip.file.name;
    const input = document.createElement('input');
    input.setAttribute('aria-label', `Output name for ${clip.file.name}`);
    input.value = clip.name;
    input.maxLength = 120;
    input.spellcheck = false;
    input.oninput = () => { clip.name = input.value; renderDps(); };
    label.append(input);
    const remove = document.createElement('button');
    remove.className = 'quiet';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${clip.file.name}`);
    remove.onclick = () => { ui[pov].splice(i, 1); updateClips(pov); updateSummary(); $(`${pov}-clips`).focus(); };
    item.append(label, remove);
    list.append(item);
  });
  renderDps();
}

function updateMode() {
  const full = mode() === 'esp';
  $('master-block').hidden = !full;
  $('code-template').hidden = full;
  $('automatic-label').hidden = !full;
  $('ignore-resistance-label').hidden = !full;
  $('weapon-flags').hidden = !full;
  $('mod-version-label').hidden = !full;
  for (const key of ['mesh-inputs', 'animation-inputs', 'gun-mod-inputs']) $(key).disabled = !full;
  for (const message of document.querySelectorAll('[data-availability]')) {
    if (!message.dataset.full) message.dataset.full = message.textContent;
    message.textContent = full ? message.dataset.full : 'Select Full weapon mod in Setup to export these assets.';
  }
  updateStats();
  updateSummary();
  if (!$('world-spawning').hidden) refreshWorldSpawning();
  if (!$('weapon-sounds').hidden) renderWeaponSounds();
}

function chooseTab(tab, focus = false) {
  for (const item of tabs) {
    const active = item === tab;
    item.setAttribute('aria-selected', active);
    item.tabIndex = active ? 0 : -1;
    $(item.getAttribute('aria-controls')).hidden = !active;
  }
  if (tab.id === 'tab-textures') initializeTexturePath();
  if (tab.id === 'tab-spawn-commands') renderSpawnCommands();
  if (tab.id === 'tab-world-spawning') refreshWorldSpawning();
  if (tab.id === 'tab-weapon-sounds' || tab.id==='tab-gun-mods') renderWeaponSounds();
  if (focus) tab.focus();
}

function renderSpawnCommands() {
  const project=inputProject();
  const list=$('spawn-command-list'), feedback=$('spawn-command-status');
  feedback.textContent='';
  if (!validModId(project.id)) {
    list.replaceChildren();
    feedback.textContent='Enter a valid Mod ID in Setup to generate the commands.';
    return;
  }
  const slots=project.mode==='esp' ? enabledGunMods() : [];
  const rounds=project.mode==='esp' ? project.customAmmo.rounds : [];
  list.replaceChildren(...spawnCommands(project,slots,rounds).map(({name,command,count})=>{
    const row=document.createElement('li'), label=document.createElement('label');
    const input=document.createElement('input'), copy=document.createElement('button');
    input.value=command;
    input.readOnly=true;
    label.append(count>1 ? `${name} · ${count} rounds` : name,input);
    copy.type='button';
    copy.className='quiet';
    copy.textContent='Copy';
    copy.setAttribute('aria-label',`Copy command for ${name}`);
    copy.onclick=async()=>{
      try {
        await navigator.clipboard.writeText(command);
      } catch {
        input.focus();
        input.select();
        if (!document.execCommand('copy')) {
          feedback.textContent='Press Ctrl+C to copy the selected command.';
          return;
        }
        copy.focus();
      }
      feedback.textContent=`Copied ${command}.`;
    };
    row.append(label,copy);
    return row;
  }));
}

const tabs = [...document.querySelectorAll('[role=tab]')];
for (const tab of tabs) {
  tab.onclick = () => chooseTab(tab);
  tab.onkeydown = (event) => {
    const current = tabs.indexOf(tab);
    const moves = { ArrowRight: (current + 1) % tabs.length, ArrowLeft: (current + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 };
    if (!(event.key in moves)) return;
    event.preventDefault();
    chooseTab(tabs[moves[event.key]], true);
  };
}

function refreshModExportButton() {
  $('export').disabled = ui.exportInProgress || ui.textureConverting || fileOptions.some((input) => $(input).disabled);
}

function onFiles(id, callback) {
  $(id).onchange = async (event) => {
    const files = Array.from(event.target.files);
    event.target.value = '';
    if (!files.length) return;
    event.target.disabled = true;
    refreshModExportButton();
    try {
      await callback(files);
    } catch (error) {
      status(error.message, true);
    } finally {
      event.target.disabled = false;
      refreshModExportButton();
    }
  };
}

async function loadWeaponMaster(file, gameData = null) {
  $('master-status').textContent = 'Reading the master…';
  $('master-file').disabled = $('game-data-folder').disabled = true;
  try {
    const master = await readMaster(file);
    ui.master = master;
    ui.gameData = gameData;
    ui.gameSource = window.gunKitDesktop?.filePath && file instanceof File
      ? { master: window.gunKitDesktop.filePath(file), folder: Boolean(gameData) } : null;
    if (ui.gameSource?.master) await window.gunKitDesktop.rememberGame?.(ui.gameSource).catch(()=>{});
    $('master-status').textContent = `${master.weapons.size} playable weapon templates found${gameData ? ' · Data folder selected' : ''}`;
    selectTemplate();
    updateStats();
    updateSummary();
    status('');
  } catch (error) {
    $('master-status').textContent = ui.master ? 'Previous master still loaded' : 'No master loaded';
    throw error;
  } finally {
    $('master-file').disabled = $('game-data-folder').disabled = false;
  }
}

onFiles('master-file', async ([file]) => loadWeaponMaster(file));
onFiles('game-data-folder', async (files) => {
  const gameData = scanGameData(files);
  await loadWeaponMaster(gameData.master, gameData);
});
$('template-select').onchange = (event) => { ui.template = event.target.value; updateStats(); refreshTemplateUnpack(); };
for (const id of ['dps-skill','dps-condition','dps-crit','dps-view','template-id','automatic','ignore-resistance']) {
  $(id).addEventListener('input',renderDps);
}
$('add-stat').onclick = () => {
  const key = value('stat-picker');
  if (!key) return;
  ui.stats[key] = '';
  updateStats();
  $(`stat-${key}`).focus();
};
for (const id of ['name', 'mod-id', 'automatic', 'ignore-resistance']) $(id).addEventListener('input', updateSummary);
for (const {id,label,help} of weaponFlagSpecs) {
  const wrapper=document.createElement('div'), field=document.createElement('label');
  const select=document.createElement('select'), hint=document.createElement('small');
  select.id=`flag-${id}`;
  hint.id=`${select.id}-help`;
  hint.textContent=help;
  select.setAttribute('aria-describedby',hint.id);
  select.append(new Option('Inherit',''),new Option('On','yes'),new Option('Off','no'));
  select.addEventListener('input',updateSummary);
  field.append(label,select);
  wrapper.append(field,hint);
  $('weapon-flag-controls').append(wrapper);
}
initializeAmmoControls();
for (const radio of document.querySelectorAll('input[name=mode]')) radio.onchange = updateMode;

for (const side of ['third', 'first']) {
  onFiles(`${side}-file`, async ([file]) => {
    await validateNetImmerse(file, '.nif');
    ui[side] = file;
    delete ui.rigExports[side];
    delete ui.rigSnapshots[side];
    updateMeshes();
    updateSummary();
    status('');
  });
  $(`clear-${side}`).onclick = () => { ui[side] = null; delete ui.rigExports[side]; delete ui.rigSnapshots[side]; updateMeshes(); updateSummary(); $(`${side}-file`).focus(); };
}

onFiles('texture-files', async (files) => {
  const textures = [];
  for (const file of files) {
    if (!file.name.toLowerCase().endsWith('.dds')) continue;
    const [root, ...segments] = file.webkitRelativePath.split('/');
    requireValue(root.toLowerCase() === 'textures' && segments.length && segments.every((segment, i) => portableFilename(segment, i === segments.length - 1 ? '.dds' : '')), 'Select a folder named textures with portable, game-relative DDS paths.');
    requireValue(file.size >= 128 && file.size <= maximumAssetBytes && await file.slice(0, 4).text() === 'DDS ', `Invalid DDS file: ${file.name}`);
    textures.push({ path: `textures/${segments.join('/')}`, file });
  }
  requireValue(textures.length, 'The selected textures folder contains no DDS files.');
  ui.textures = textures;
  updateMeshes();
  status('');
});
$('clear-textures').onclick = () => { ui.textures = []; updateMeshes(); $('texture-files').focus(); };

for (const pov of ['fp', 'tp']) {
  onFiles(`${pov}-clips`, async (files) => {
    const added = [];
    for (const file of files) {
      await validateNetImmerse(file, '.kf');
      added.push({ file, name: file.name });
    }
    ui[pov].push(...added);
    updateClips(pov);
    updateSummary();
    status('');
  });
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
  return i >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

async function archive(entries) {
  requireValue(entries.length <= 4096, 'This package exceeds the file-count limit.');
  const checked = new Set();
  let total = 0;
  for (const [path, content] of entries) {
    requireValue(path.split('/').every(part=>part && part!=='.' && part!=='..' && !/[\\:<>|?*"\u0000-\u001f]/.test(part) && !/[ .]$/.test(part)),
      `Invalid package path: ${path}`);
    requireValue(!checked.has(path.toLowerCase()), `Duplicate package path: ${path}`);
    checked.add(path.toLowerCase());
    total += content instanceof Blob ? content.size : typeof content === 'string' ? encode(content).length : content.length;
  }
  requireValue(total <= 256 * 1024 * 1024, 'This package exceeds the 256 MiB editor limit.');
  const parts = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;
  for (const [path, content] of entries) {
    const name = encode(path);
    const bytes = typeof content === 'string' ? encode(content) : content instanceof Blob ? new Uint8Array(await content.arrayBuffer()) : content;
    const local = new Uint8Array(30);
    const l = view(local);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, 0x0800, true);
    l.setUint16(12, 0x21, true);
    l.setUint32(14, crc32(bytes), true);
    l.setUint32(18, bytes.length, true);
    l.setUint32(22, bytes.length, true);
    l.setUint16(26, name.length, true);
    parts.push(local, name, content instanceof Blob ? content : bytes);
    const central = new Uint8Array(46);
    const c = view(central);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    central.set(local.subarray(4, 30), 6);
    c.setUint32(42, offset, true);
    directory.push(central, name);
    directorySize += central.length + name.length;
    offset += local.length + name.length + bytes.length;
  }
  const end = new Uint8Array(22);
  const e = view(end);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true);
  e.setUint32(12, directorySize, true);
  e.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end], { type: 'application/zip' });
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function presentDownload(id, blob, filename, notify, auto = true) {
  const row = $(id);
  const link = row.querySelector('a');
  const save = row.querySelector('button');
  const previousUrl = row.hidden ? null : link.href;
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  row.querySelector('code').textContent = filename;
  row.hidden = false;
  // Keep the link available for the lifetime of this export, including when the
  // browser blocks a download that started outside the original click handler.
  if (previousUrl) URL.revokeObjectURL(previousUrl);
  if (window.gunKitDesktop) {
    save.hidden = true;
    let saving=false;
    const saveDesktop=async()=>{
      if (saving) return;
      saving=true;
      const host=window.gunKitDesktop;
      let started=false;
      try {
        started=await host.beginExport(filename,blob.size);
        if (!started) { notify('Save canceled. Use the download link to try again.'); return; }
        const chunk=16*1024*1024;
        for (let at=0;at<blob.size;at+=chunk) await host.writeExport(await blob.slice(at,at+chunk).arrayBuffer());
        const destination=await host.finishExport(true);
        notify(`Saved ${destination}.`);
      } catch (error) {
        if (started) await host.finishExport(false).catch(()=>{});
        notify(error.message,true);
      } finally { saving=false; }
    };
    link.onclick=event=>{ event.preventDefault(); saveDesktop(); };
    if (auto) saveDesktop();
    return;
  }
  save.hidden = window.top !== window || typeof window.showSaveFilePicker !== 'function';
  save.onclick = async () => {
    save.disabled = true;
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: filename });
      const output = await handle.createWritable();
      try {
        await output.write(blob);
        await output.close();
      } catch (error) {
        await output.abort().catch(() => {});
        throw error;
      }
      notify(`Saved ${handle.name || filename} to your chosen location.`);
    } catch (error) {
      if (error.name !== 'AbortError') notify('Could not open or write to the chosen location. Use the download link to try again.', true);
    } finally {
      save.disabled = false;
    }
  };
  if (auto) link.click();
}

function packageEntries(project, assets, upgrades, distribution=[]) {
  const slots = upgrades?.slots ?? [];
  const commands=spawnCommands(project,slots);
  const { manifest, script, command } = codeFiles(project,slots,distribution);
  const full = project.mode === 'esp';
  const modFolder = `mods/${project.id}`;
  const codemod = full ? `codemods/${project.id}` : `NVForever/CodeMods/${project.id}`;
  const entries = [[`${codemod}/codemod.toml`, manifest]];
  const modEntries = [];
  if (script) entries.push([`${codemod}/main.luau`, script]);
  if (full) {
    const mask=slots.reduce((mask,mod)=>mask | (1<<mod.index),0);
    if (!script) entries.push([`${codemod}/mod.wasm`, Uint8Array.from(atob(weaponWasm[mask]), (byte) => byte.charCodeAt(0))]);
    const plugin = `${project.id}.esp`;
    modEntries.push([plugin, writePlugin(project, assets.master, assets, upgrades,distribution)]);
    if (upgrades) modEntries.push(...upgrades.entries);
    if (assets.sounds) modEntries.push(...assets.sounds.entries);
    if (assets.third) modEntries.push([`meshes/weapons/${project.id}/weapon.nif`, assets.third]);
    if (assets.first) modEntries.push([`meshes/weapons/${project.id}/first-person.nif`, assets.first]);
    for (const { path, file } of assets.textures) modEntries.push([path, file]);
    modEntries.push(...exportTextureMaterials(assets.materials));
    for (const [clips, folder] of [[assets.fp, '_1stPerson'], [assets.tp, '_male']]) {
      for (const clip of clips) {
        const name = clip.name.trim();
        requireValue(portableFilename(name, '.kf'), `Use a portable .kf output name for ${clip.file.name}.`);
        modEntries.push([`meshes/AnimGroupOverride/${plugin}/800/${folder}/${name}`, clip.file]);
      }
    }
  }
  const install = full
    ? `Extract the ZIP.
Copy ${modFolder}/ into <NVForever home>/mods/.
Copy ${codemod}/ into <NVForever home>/codemods/.
The launcher's Settings page shows the active Home folder.
In the launcher’s Mods page, enable the installed mod and ${project.id}.esp, then press Apply.`
    : `Extract the archive. Copy the ${project.id} folder from NVForever/CodeMods into <NVForever home>/codemods/.
The resulting manifest path is <NVForever home>/codemods/${project.id}/codemod.toml.
The launcher's Settings page shows the active Home folder.`;
  entries.unshift([full ? `${modFolder}/INSTALL.txt` : 'INSTALL.txt', `${project.name} for NVForever

${install}

Open Code Mods > Installed, enable ${project.id}, and approve its permissions.
Load a save, open the console, and enter ${command} to receive one weapon.
${full ? `You can also use player.additem XX000800 1, with XX set to the ESP’s hex load index.\n` : 'This code-only build is a runtime registration and stat prototype. Use the full ESP export for a rendered weapon.\n'}${slots.length ? `To test Gun Mods, enter a command below, then install the item through the weapon mod menu.\n${commands.slice(1,slots.length+1).map(({name,command})=>`${name}: ${command}`).join('\n')}\n` : ''}${project.customAmmo?.records.length ? `\nCustom ammo spawn commands\n${commands.slice(1+slots.length).map(({name,command,count})=>`${name} (${count} rounds): ${command}`).join('\n')}\n` : ''}${distribution.length ? `\nWorld Spawning applies when the Code Mod is active. Existing stock updates on its next eligible reroll.\n${distribution.map(row=>`- ${row.label} (${hex(row.list)}) — ${row.itemName}, level ${row.level}, quantity ${row.count}, ${row.chance}% chance if selected`).join('\n')}\n\n` : ''}Validate the Code Mod with fnvtool codemod check ${codemod} from the extracted archive.
${full ? 'Restart after installing changed clips; check both views, equip, attack, reload, and dropping the weapon.\n' : ''}`]);
  return entries.concat(modEntries.map(([path, file]) => [`${modFolder}/${path}`, file]));
}

$('export').onclick = async () => {
  ui.exportInProgress = true;
  refreshModExportButton();
  try {
    const project = validatedProject(inputProject(), ui.master);
    const assets=project.mode==='esp' ? {
      master:ui.master, gameData:ui.gameData, third:ui.rigExports.third?.() ?? ui.third,
      first:ui.rigExports.first?.() ?? ui.first, textures:ui.textures.slice(), materials:new Map(ui.materials),
      fp:ui.fp.map(clip=>({...clip})),tp:ui.tp.map(clip=>({...clip})),
      collisionMode:value('collision-mode'),
    } : null;
    status('Preparing mod package…');
    if (assets) assets.sounds=await prepareWeaponSoundExport(project,assets.master);
    const upgrades=await prepareGunModExport(project,assets);
    if (assets?.third) {
      assets.third=(await addDroppedCollision(assets.third,assets.collisionMode)).file;
    }
    const distribution=await prepareWorldSpawning(project,assets?.master,upgrades?.slots ?? []);
    const entries=packageEntries(project,assets,upgrades,distribution);
    const filename = `${project.id}-nvforever.zip`;
    presentDownload('mod-file', await archive(entries), filename, status);
    status(window.gunKitDesktop ? `ZIP ready to save. Test command: ${codeFiles(project).command}`
      : `ZIP ready. Check your browser’s downloads or use Download ZIP above. Test command: ${codeFiles(project).command}`);
  } catch (error) {
    status(error.message, true);
  } finally {
    ui.exportInProgress = false;
    refreshModExportButton();
  }
};

updateMode();
