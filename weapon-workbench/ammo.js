'use strict';

const customAmmoStart=0x1000, customAmmoListId=0x2000;
const customEffectStart=customAmmoListId+1, customEffectLimit=0xffffff;
const customEffectMode=-2;
const ammoEffectTypes=['Damage','Damage resistance (DR)','Damage threshold (DT)','Spread','Weapon wear','Fatigue'];
const ammoEffectOperations=['Add','Multiply','Subtract'];
const isCustomAmmoId=id=>Number.isInteger(id) && id>=customAmmoStart && id<customAmmoListId;
const emptyCustomAmmo=()=>({next:customAmmoStart,nextEffect:customEffectStart,keepVanilla:false,rounds:[]});
const ammoUi={choice:'',custom:emptyCustomAmmo(),selected:null};

function loadCustomAmmo(raw=emptyCustomAmmo()) {
  const isMasterId=id=>Number.isInteger(id) && id>0 && id<=0xffffff;
  const isText=(text,max)=>typeof text==='string' && text.length<=max;
  requireValue(raw && Array.isArray(raw.rounds) && raw.rounds.length<=customAmmoListId-customAmmoStart
    && typeof raw.keepVanilla==='boolean' && Number.isInteger(raw.next)
    && raw.next>=customAmmoStart && raw.next<=customAmmoListId,'Invalid custom ammo settings.');
  const nextEffect=raw.nextEffect===undefined ? customEffectStart : raw.nextEffect;
  requireValue(Number.isInteger(nextEffect) && nextEffect>=customEffectStart && nextEffect<=customEffectLimit,'Invalid custom ammo effect IDs.');
  const ids=new Set(), effectIds=new Set();
  for (const round of raw.rounds) {
    requireValue(round && isCustomAmmoId(round.id) && round.id<raw.next && !ids.has(round.id)
      && isMasterId(round.source) && ([0,-1,customEffectMode].includes(round.effects) || isMasterId(round.effects))
      && isText(round.name,80) && isText(round.shortName,40) && isText(round.abbreviation,12)
      && isText(round.weight,32) && isText(round.value,32),'Invalid custom ammo round.');
    ids.add(round.id);
    requireValue(round.customEffects===undefined || Array.isArray(round.customEffects),'Invalid custom ammo effects.');
    for (const effect of round.customEffects ?? []) {
      requireValue(effect && Number.isInteger(effect.id) && effect.id>=customEffectStart
        && effect.id<nextEffect && !effectIds.has(effect.id)
        && Number.isInteger(effect.type) && Object.hasOwn(ammoEffectTypes,effect.type)
        && Number.isInteger(effect.operation) && Object.hasOwn(ammoEffectOperations,effect.operation)
        && isText(effect.value,32),'Invalid custom ammo effect.');
      effectIds.add(effect.id);
    }
  }
  return {...raw,nextEffect};
}

function vanillaAmmoMembers(master,id) {
  return master?.ammoLists.get(id)?.members ?? (master?.ammunition.has(id) ? [id] : []);
}

function ammoTemplateUsable(record) {
  return recordField(record?.fields ?? [],'DATA')?.length>=12
    && recordField(record.fields,'DAT2')?.length>=12;
}

function ammoEffectSource(master,round,source) {
  if (round.effects===0) return source;
  return round.effects>0 ? master?.ammunition.get(round.effects) : null;
}

function prepareCustomAmmo(raw,master,template,vanilla) {
  const state=loadCustomAmmo(raw);
  if (!state.rounds.length) return null;
  const effectRecords=[];
  const records=state.rounds.map(round=>{
    const source=master.ammunition.get(round.source);
    const effects=ammoEffectSource(master,round,source);
    requireValue(ammoTemplateUsable(source),'Choose a valid FalloutNV.esm template for each custom round.');
    requireValue(round.effects<=0 || effects,'Choose a valid FalloutNV.esm ammo effects preset.');
    const name=round.name.trim();
    requireValue(name && !/[\x00-\x1f\x7f]/.test(name+round.shortName+round.abbreviation),'Name each custom round and avoid control characters.');
    for (const text of [name,round.shortName,round.abbreviation]) if (text) zstring(text);
    const value=round.value==='' ? null : Number(round.value);
    const weight=round.weight==='' ? null : Number(round.weight);
    requireValue(value===null || (Number.isInteger(value) && value>=0 && value<=0x7fffffff),`${name} needs a whole caps value from 0 to 2147483647.`);
    requireValue(weight===null || (Number.isFinite(weight) && weight>=0 && weight<=10000),`${name} needs a weight from 0 to 10000.`);
    let refs=effects?.fields.filter(field=>field.tag==='RCIL') ?? [];
    if (round.effects===customEffectMode) {
      requireValue(round.customEffects?.length,`Add a custom effect for ${name} or select No ammo effects.`);
      refs=round.customEffects.map((effect,index)=>{
        const amount=Math.fround(Number(effect.value));
        requireValue(effect.value.trim() && Number.isFinite(amount),`Enter a valid number for effect ${index+1} on ${name}.`);
        effectRecords.push({...effect,value:amount});
        return {tag:'RCIL',bytes:formBytes(ownForm(effect.id))};
      });
    }
    return {...round,name,source,effects:refs,value,weight};
  });
  const stock=state.keepVanilla ? vanillaAmmoMembers(master,vanilla ?? recordForm(master.weapons.get(template).fields,'NAM0')) : [];
  return {records,effectRecords,members:[...records.map(round=>ownForm(round.id)),...new Set(stock)]};
}

function writeAmmoEffect(editor,effect,version) {
  const bytes=new Uint8Array(12), data=view(bytes);
  data.setUint32(0,effect.type,true);
  data.setUint32(4,effect.operation,true);
  data.setFloat32(8,effect.value,true);
  return record('AMEF',ownForm(effect.id),[
    {tag:'EDID',bytes:zstring(`${editor.slice(0,48)}AmmoEffect${hex(effect.id,6)}`)},
    {tag:'DATA',bytes},
  ],version);
}

function writeAmmoRecord(editor,round,projectileOverride) {
  const fields=round.source.fields.filter(({tag})=>tag!=='SCRI' && tag!=='RCIL');
  for (const [tag,bytes,before] of [
    ['EDID',zstring(`${editor.slice(0,48)}Ammo${hex(round.id,4)}`),'OBND'],
    ['FULL',zstring(round.name),'MODL'],
    ['ONAM',round.shortName ? zstring(round.shortName.trim()) : null,'QNAM'],
    ['QNAM',round.abbreviation ? zstring(round.abbreviation.trim()) : null,'RCIL'],
  ]) {
    if (!bytes) continue;
    const index=fields.findIndex(field=>field.tag===tag);
    if (index>=0) fields[index]={tag,bytes};
    else {
      const anchor=fields.findIndex(field=>field.tag===before);
      fields.splice(anchor<0 ? fields.length : anchor,0,{tag,bytes});
    }
  }
  for (const tag of ['DATA','DAT2']) {
    const index=fields.findIndex(field=>field.tag===tag);
    const bytes=fields[index].bytes.slice(), data=view(bytes);
    if (tag==='DATA') {
      bytes[4]&=~2; // The new round must be playable.
      if (round.value!==null) data.setInt32(8,round.value,true);
    } else {
      if (projectileOverride) data.setUint32(4,projectileOverride,true);
      if (round.weight!==null) data.setFloat32(8,round.weight,true);
    }
    fields[index]={tag,bytes};
  }
  return record('AMMO',ownForm(round.id),[...fields,...round.effects],round.source.version);
}

const ammoName=record=>record?.name || record?.editor || (record ? hex(record.id) : '');
const ammoLabel=record=>`${ammoName(record)} · ${hex(record.id)}`;
const ammoSort=(a,b)=>ammoName(a).localeCompare(ammoName(b)) || a.id-b.id;
const ammoRoundLabel=(round,index)=>round.name.trim() || (index ? `Ammo variant ${index}` : 'Custom ammo');

function ammoOptions(select,options,selected,missingLabel='Unavailable') {
  const wanted=String(selected);
  if (wanted && !options.some(option=>option.value===wanted)) options.push(new Option(`${missingLabel} · ${wanted}`,wanted));
  select.replaceChildren(...options);
  select.value=wanted;
}

function renderAmmoSettings() {
  const full=mode()==='esp', master=ui.master, list=$('ammo'), manual=$('ammo-manual');
  const vanilla=[...(master?.ammunition.values() ?? [])].sort(ammoSort);
  const selected=Number.parseInt(ammoUi.choice,16);
  const choice=selected ? hex(selected) : '';
  const template=master?.weapons.get(Number.parseInt(ui.template,16));
  const templateId=full && template ? recordForm(template.fields,'NAM0') : 0;
  const inherited=master && (master.ammunition.get(templateId) ?? master.ammoLists.get(templateId));
  const choices=[localizedOption(inherited ? message("ui.inherit-value1-2",{value1:ammoLabel(inherited)}) : message("ui.inherit-from-weapon-template"),'')];
  const rounds=vanilla.map(ammo=>new Option(ammoLabel(ammo),hex(ammo.id)));
  list.replaceChildren(...choices,...rounds);
  if (full && master?.ammoLists.size) {
    const group=document.createElement('optgroup');
    group.label='Vanilla ammo lists';
    for (const entry of [...master.ammoLists.values()].sort(ammoSort)) group.append(new Option(ammoLabel(entry),hex(entry.id)));
    list.append(group);
  }
  if (choice && ![...list.options].some(option=>option.value===choice)) list.add(localizedOption(message("ui.unavailable-choice",{choice}),choice));
  list.value=choice;
  list.disabled=!master;
  $('ammo-picker-label').hidden=!full && !master;
  $('ammo-manual-label').hidden=full || !!master;
  manual.value=ammoUi.choice;

  $('custom-ammo').hidden=!full;
  const state=ammoUi.custom, sources=vanilla.filter(ammoTemplateUsable);
  const existing=state.rounds.find(round=>round.id===ammoUi.selected) ?? state.rounds[0];
  ammoUi.selected=existing?.id ?? null;
  $('ammo-add').disabled=!sources.length || state.next>=customAmmoListId;
  setLocalizedText($('ammo-add'),state.rounds.length ? message("ui.add-ammo-variant") : message("ui.add-custom-ammo"));
  $('ammo-edit').hidden=!existing;
  if (!existing) {
    renderDps();
    return;
  }
  $('ammo-current').replaceChildren(...state.rounds.map((round,index)=>new Option(ammoRoundLabel(round,index),round.id)));
  $('ammo-current').value=String(existing.id);
  $('ammo-keep-vanilla').checked=state.keepVanilla;
  ammoOptions($('ammo-source'),sources.map(ammo=>new Option(ammoLabel(ammo),ammo.id)),existing.source);
  ammoOptions($('ammo-effects'),[
    localizedOption(message("ui.inherit-from-ammo-template"),'0'),localizedOption(message("ui.no-ammo-effects"),'-1'),
    localizedOption(message("ui.custom-effects"),customEffectMode),
    ...vanilla.filter(ammo=>recordField(ammo.fields,'RCIL')).map(ammo=>new Option(ammoLabel(ammo),ammo.id)),
  ],existing.effects);
  renderAmmoEffects(existing);
  for (const [key,field] of ammoEditable) $(field).value=existing[key];
  const source=master?.ammunition.get(existing.source);
  setLocalizedContent($('ammo-value'),"placeholder",source && ammoTemplateUsable(source) ? String(view(recordField(source.fields,'DATA')).getInt32(8,true)) : message("ui.inherit"));
  setLocalizedContent($('ammo-weight'),"placeholder",source && ammoTemplateUsable(source) ? String(+view(recordField(source.fields,'DAT2')).getFloat32(8,true).toPrecision(5)) : message("ui.inherit"));
  renderDps();
}

const ammoEditable=[['name','ammo-name'],['shortName','ammo-short'],['abbreviation','ammo-abbreviation'],['value','ammo-value'],['weight','ammo-weight']];

function renderAmmoEffects(round) {
  const panel=$('ammo-custom-effects'), list=$('ammo-effect-rows'), add=$('ammo-effect-add');
  panel.hidden=round.effects!==customEffectMode;
  const effects=panel.hidden ? [] : round.customEffects ?? [];
  add.disabled=ammoUi.custom.nextEffect>=customEffectLimit;
  list.replaceChildren(...effects.map((effect,index)=>{
    const row=document.createElement('div');
    row.className='ammo-effect-row';
    const select=(label,key,options)=>{
      const input=document.createElement('select'), field=document.createElement('label');
      input.append(...options.map((_,i)=>localizedOption(message(`ammo.${key}.${i}`),i)));
      input.value=String(effect[key]);
      input.onchange=()=>{
        effect[key]=Number(input.value);
        renderDps();
      };
      const caption=document.createElement('span');
      setLocalizedText(caption,message(label));
      field.append(caption,input);
      return field;
    };
    const input=document.createElement('input'), valueLabel=document.createElement('label');
    input.type='number';
    input.step='any';
    input.value=effect.value;
    input.oninput=()=>{
      effect.value=input.value;
      renderDps();
    };
    setLocalizedText(valueLabel,message('ammo.effect-value'));
    valueLabel.append(input);
    const remove=document.createElement('button');
    remove.className='quiet';
    remove.type='button';
    setLocalizedText(remove,message("ui.remove"));
    setLocalizedContent(remove,"aria-label",message("ui.remove-effect-value1",{value1:index+1}));
    remove.onclick=()=>{
      effects.splice(index,1);
      renderAmmoEffects(round);
      renderDps();
      const next=list.children[Math.min(index,effects.length-1)];
      (next?.querySelector('select') ?? add).focus();
    };
    row.append(select('ammo.effect-type','type',ammoEffectTypes),select('ammo.operation','operation',ammoEffectOperations),valueLabel,remove);
    return row;
  }));
}

function initializeAmmoControls() {
  const current=()=>ammoUi.custom.rounds.find(round=>round.id===ammoUi.selected);
  $('ammo').onchange=()=>{
    ammoUi.choice=value('ammo');
    renderAmmoSettings();
    updateSummary();
  };
  $('ammo-manual').oninput=()=>{
    ammoUi.choice=value('ammo-manual');
    updateSummary();
  };
  $('ammo-add').onclick=()=>{
    const state=ammoUi.custom, master=ui.master;
    const template=master.weapons.get(Number.parseInt(ui.template,16));
    const stock=Number.parseInt(ammoUi.choice,16) || (template && recordForm(template.fields,'NAM0'));
    const preferred=vanillaAmmoMembers(master,stock).map(id=>master.ammunition.get(id)).find(ammoTemplateUsable);
    const source=current()?.source ?? preferred?.id ?? [...master.ammunition.values()].sort(ammoSort).find(ammoTemplateUsable).id;
    const suffix=state.rounds.length ? ` Variant ${state.rounds.length}` : ' Ammo';
    const name=`${value('name').slice(0,80-suffix.length) || 'Custom'}${suffix}`;
    const round={id:state.next++,source,effects:0,name,shortName:'',abbreviation:'',value:'',weight:''};
    state.rounds.push(round);
    ammoUi.selected=round.id;
    renderAmmoSettings();
    updateSummary();
    $('ammo-name').focus();
    $('ammo-name').select();
  };
  $('ammo-current').onchange=()=>{
    ammoUi.selected=Number(value('ammo-current'));
    renderAmmoSettings();
  };
  $('ammo-remove').onclick=()=>{
    const id=ammoUi.selected;
    ammoUi.custom.rounds=ammoUi.custom.rounds.filter(round=>round.id!==id);
    for (const row of worldSpawning.rows) row.items=row.items.filter(item=>item!==id);
    renderAmmoSettings();
    updateSummary();
    $(ammoUi.selected ? 'ammo-current' : 'ammo-add').focus();
  };
  $('ammo-keep-vanilla').onchange=()=>{ ammoUi.custom.keepVanilla=$('ammo-keep-vanilla').checked; };
  $('ammo-source').onchange=()=>{
    current().source=Number(value('ammo-source'));
    renderAmmoSettings();
  };
  $('ammo-effects').onchange=()=>{
    const round=current();
    round.effects=Number(value('ammo-effects'));
    renderAmmoEffects(round);
    renderDps();
  };
  $('ammo-effect-add').onclick=()=>{
    const round=current();
    (round.customEffects ??=[]).push({id:ammoUi.custom.nextEffect++,type:0,operation:1,value:'1'});
    renderAmmoEffects(round);
    renderDps();
    $('ammo-effect-rows').lastElementChild.querySelector('select').focus();
  };
  for (const [key,field] of ammoEditable) $(field).oninput=()=>{
    current()[key]=$(field).value;
    if (key==='name') setLocalizedText($('ammo-current').selectedOptions[0],ammoRoundLabel(current(),$('ammo-current').selectedIndex));
  };
}
