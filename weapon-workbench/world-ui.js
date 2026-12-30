'use strict';

const worldSpawning={rows:[],master:null,index:null,traderId:null,traderSelection:new Set()};

function worldStatus(message,failed=false) {
  const status=$('world-status');
  setLocalizedText(status,message);
  status.dataset.error=String(failed);
}

function matchesWorldSearch(record,query) {
  const normalize=text=>text.toLowerCase().replace(/[\s_-]+/g,'');
  return normalize(record.name).includes(normalize(query))
    || (/^(?:0x)?[\da-f]+$/i.test(query) && hex(record.id).toLowerCase().includes(query.toLowerCase().replace(/^0x/,'')));
}

function renderWorldOptions() {
  const index=worldSpawning.index, source=value('world-source');
  const isTrader=source==='trader';
  $('world-trader-search-label').hidden=!isTrader;
  $('world-trader-label').hidden=!isTrader;
  $('world-list-label').hidden=isTrader;
  $('world-trader-lists').hidden=!isTrader;
  if (isTrader) {
    renderTraderPicker(index);
    renderTraderLists(index.traders.get(Number(value('world-trader'))));
  } else {
    const query=value('world-list-search');
    const lists=[...index.lists.values()]
      .filter(list=>(source==='all' || list.loot) && matchesWorldSearch(list,query)).sort(compareWorldLists);
    const picker=$('world-list'), prior=picker.value;
    picker.replaceChildren(...(lists.length ? lists.map(list=>new Option(`${list.name} · ${hex(list.id)}`,list.id))
      : [localizedOption(query ? message("ui.no-matching-lists") : message("ui.no-lists-available"),'')]));
    if (lists.some(list=>String(list.id)===prior)) picker.value=prior;
    picker.disabled=!lists.length;
  }
  updateWorldAddButton();
  $('world-use-template').disabled=!ui.master?.weapons.has(Number.parseInt(ui.template,16));
  updateWorldAttachmentShortcut();
}

const compareWorldLists=(a,b)=>a.name.localeCompare(b.name) || a.id-b.id;

function renderTraderPicker(index) {
  const picker=$('world-trader'), query=value('world-trader-search');
  const traders=[...index.traders.values()].sort(compareWorldLists);
  const duplicateNames=new Set(traders.filter((vendor,i)=>vendor.name===traders[i-1]?.name).map(vendor=>vendor.name));
  const matches=traders.filter(vendor=>matchesWorldSearch(vendor,query));
  const selected=Number(picker.value) || worldSpawning.traderId;
  const options=matches.map(vendor=>new Option(
    duplicateNames.has(vendor.name) ? `${vendor.name} · ${hex(vendor.id)}` : vendor.name,vendor.id));
  if (!matches.length) options.push(localizedOption(query ? message("ui.no-matching-traders") : message("ui.no-traders-available"),''));
  else if (query && !matches.some(vendor=>vendor.id===selected)) options.unshift(localizedOption(message("ui.choose-a-matching-trader"),''));
  picker.replaceChildren(...options);
  if (matches.some(vendor=>vendor.id===selected)) picker.value=String(selected);
  picker.disabled=!matches.length;
}

function worldListUses(list,index,excludeTrader) {
  if (!list) return [];
  const traders=[...list.traders].filter(id=>id!==excludeTrader).map(id=>index.traders.get(id).name);
  return [list.loot && 'World loot',list.actors && 'NPC inventory',...traders].filter(Boolean);
}

function renderTraderLists(vendor) {
  const index=worldSpawning.index, selected=worldSpawning.traderSelection;
  if (vendor && worldSpawning.traderId!==vendor.id) {
    selected.clear();
    worldSpawning.traderId=vendor.id;
  }
  const added=new Set(worldSpawning.rows.map(row=>row.list));
  const lists=vendor ? [...vendor.lists].map(id=>index.lists.get(id)).sort((a,b)=>
    Number(vendor.directLists.has(b.id))-Number(vendor.directLists.has(a.id)) || compareWorldLists(a,b)) : [];
  const query=value('world-list-search');
  const visible=lists.filter(list=>matchesWorldSearch(list,query));
  const count=query ? `${visible.length} of ${lists.length}` : String(lists.length);
  setLocalizedText($('world-trader-lists-heading'),vendor ? message("ui.trader-leveled-lists-count",{count}) : message("ui.trader-leveled-lists"));
  $('world-trader-empty').hidden=!!visible.length;
  setLocalizedText($('world-trader-empty'),!vendor ? message("ui.choose-a-trader-to-see-their-stock")
    : query ? message("ui.no-stock-lists-match-this-search") : message("ui.no-leveled-stock-lists-found-for-this"));
  for (const id of added) selected.delete(id);
  $('world-trader-choices').replaceChildren(...visible.map(list=>{
    const item=document.createElement('li'), label=document.createElement('label');
    const input=document.createElement('input'), title=document.createElement('span'), note=document.createElement('small');
    input.type='checkbox';
    input.value=String(list.id);
    input.disabled=added.has(list.id);
    input.checked=selected.has(list.id);
    setLocalizedText(title,`${list.name} · ${hex(list.id)}`);
    const uses=worldListUses(list,index,vendor.id);
    setLocalizedText(note,[
      vendor.directLists.has(list.id) ? 'Direct stock' : 'Nested stock',
      uses.length ? `Also used by ${uses.join(', ')}` : '',
      input.disabled ? 'Already in preview' : '',
    ].filter(Boolean).join(' · '));
    input.onchange=()=>{
      if (input.checked) selected.add(list.id);
      else selected.delete(list.id);
      updateWorldAddButton();
    };
    label.className='check-row';
    const detail=document.createElement('div');
    detail.append(title,note);
    label.append(input,detail);
    item.append(label);
    return item;
  }));
}

function updateWorldAddButton() {
  const trader=value('world-source')==='trader', count=worldSpawning.traderSelection.size;
  const button=$('world-add');
  setLocalizedText(button,trader ? (count===1 ? message("ui.add-1-list") : count ? message("ui.add-count-lists",{count}) : message("ui.add-selected-lists")) : message("ui.add-list"));
  button.disabled=worldSpawning.rows.length>=distributionLimit
    || (trader ? !count || !value('world-trader') : !$('world-list').value);
  const checkedVisible=$('world-trader-choices').querySelectorAll('input:checked').length;
  const hiddenSelection=$('world-trader-filter-selection');
  const hiddenCount=count-checkedVisible;
  hiddenSelection.hidden=!trader || !value('world-trader') || hiddenCount<=0;
  setLocalizedText(hiddenSelection,hiddenSelection.hidden ? '' : message("ui.hiddencount-selected-value2-outside-this-search",{hiddenCount,value2:(hiddenCount===1 ? message("ui.list-is") : message("ui.lists-are"))}));
}

function updateWorldAttachmentShortcut() {
  $('world-use-attachments').disabled=!enabledGunMods().length
    || !worldSpawning.rows.some(row=>row.items.includes(0));
}

function worldItemCheckboxes(row,listName,attachments) {
  const choices=document.createElement('fieldset'), legend=document.createElement('legend');
  choices.className='world-items';
  legend.className='sr-only';
  setLocalizedText(legend,message("ui.items-for-listname",{listName}));
  choices.append(legend);
  function checkbox(text,id,disabled=false) {
    const label=document.createElement('label'), input=document.createElement('input');
    input.type='checkbox';
    input.disabled=disabled;
    input.dataset.item=String(id);
    label.className='check-row';
    const caption=document.createElement('span');
    setLocalizedText(caption,text);
    label.append(input,caption);
    choices.append(label);
    return input;
  }
  const all=checkbox(message('world.all'),'all');
  const inputs=new Map([[0,checkbox(message('world.main-weapon'),0)]]);
  for (let i=1;i<=3;i++) {
    const mod=attachments.get(i);
    inputs.set(i,checkbox(message('world.attachment',{number:i,name:mod?.name ? message('world.named-attachment',{name:mod.name}) : ''}),i,!mod));
  }
  for (const [index,round] of ammoUi.custom.rounds.entries()) {
    inputs.set(round.id,checkbox(message('world.ammo',{name:ammoRoundLabel(round,index)}),round.id));
  }
  const update=()=>{
    for (const [id,input] of inputs) input.checked=!input.disabled && row.items.includes(id);
    all.checked=[...inputs.values()].every(input=>input.disabled || input.checked);
    updateWorldAttachmentShortcut();
  };
  all.onchange=()=>{
    row.items=all.checked ? [...inputs].flatMap(([id,input])=>input.disabled ? [] : [id]) : [];
    update();
  };
  for (const [id,input] of inputs) input.onchange=()=>{
    row.items=input.checked ? [...row.items,id] : row.items.filter(item=>item!==id);
    update();
  };
  update();
  return choices;
}

function renderWorldRows() {
  const index=worldSpawning.index;
  const attachments=new Map(enabledGunMods().map(mod=>[mod.index+1,mod]));
  const rows=worldSpawning.rows.map((row,i)=>{
    const list=index?.lists.get(row.list);
    const item=document.createElement('li'), title=document.createElement('strong'), note=document.createElement('p');
    setLocalizedText(title,list ? `${list.name} · ${hex(list.id)}` : hex(row.list));
    note.className='hint';
    const uses=worldListUses(list,index);
    const rule=list && ((list.flags & 4) ? 'All eligible entries' : (list.flags & 1) ? 'Random eligible entry' : 'Highest eligible level');
    setLocalizedText(note,[uses.join(', '),rule].filter(Boolean).join(' · '));
    const fields=document.createElement('div');
    fields.className='world-row-fields';
    for (const [key,label,max] of [['level','Minimum level',65535],['count','Quantity',65535],['chance','Chance if selected (%)',100]]) {
      const field=document.createElement('label'), input=document.createElement('input');
      input.type='number';
      input.min='1';
      input.max=String(max);
      input.step='1';
      input.value=Number.isNaN(row[key]) ? '' : String(row[key]);
      input.oninput=()=>{row[key]=input.valueAsNumber;};
      field.append(label,input);
      fields.append(field);
    }
    const remove=document.createElement('button');
    remove.type='button';
    remove.className='quiet';
    setLocalizedText(remove,message("ui.remove"));
    setLocalizedContent(remove,"aria-label",message("ui.remove-entry-value1-for-textcontent",{value1:i+1,textContent:title.textContent}));
    remove.onclick=()=>{
      worldSpawning.rows.splice(i,1);
      renderWorldRows();
    };
    fields.append(remove);
    item.append(title,note,worldItemCheckboxes(row,title.textContent,attachments),fields);
    return item;
  });
  if (!rows.length) {
    const empty=document.createElement('li');
    empty.className='muted';
    setLocalizedText(empty,message("ui.no-distribution-entries-selected"));
    rows.push(empty);
  }
  $('world-rows').replaceChildren(...rows);
  if (index) renderWorldOptions();
}

async function refreshWorldSpawning() {
  const master=ui.master;
  if (mode()!=='esp' || !master) {
    $('world-inputs').disabled=true;
    worldStatus(mode()!=='esp' ? message("ui.choose-full-weapon-mod-to-export-distribution") : message("ui.load-falloutnv-esm-in-setup-to-find"));
    return;
  }
  if (worldSpawning.master===master && worldSpawning.index) {
    renderWorldRows();
    $('world-inputs').disabled=false;
    worldStatus('');
    return;
  }
  $('world-inputs').disabled=true;
  worldStatus(message("ui.finding-loot-lists-and-trader-stock"));
  try {
    const index=await master.distribution();
    if (master!==ui.master || mode()!=='esp') return;
    Object.assign(worldSpawning,{master,index,traderId:null,traderSelection:new Set()});
    renderWorldRows();
    $('world-inputs').disabled=false;
    worldStatus('');
  } catch (error) {
    if (master===ui.master) worldStatus(error.message,true);
  }
}

$('world-source').onchange=$('world-trader').onchange=renderWorldOptions;
$('world-trader-search').oninput=$('world-list-search').oninput=renderWorldOptions;
$('world-add').onclick=()=>{
  const trader=value('world-source')==='trader';
  const lists=trader ? [...worldSpawning.traderSelection] : [Number(value('world-list'))].filter(Boolean);
  if (!lists.length) return;
  if (worldSpawning.rows.length+lists.length>distributionLimit) {
    worldStatus(message("ui.the-preview-can-hold-distributionlimit-rows-select",{distributionLimit}),true);
    return;
  }
  for (const list of lists) worldSpawning.rows.push({list,level:1,count:1,chance:100,items:[0]});
  if (trader) worldSpawning.traderSelection.clear();
  renderWorldRows();
  worldStatus('');
};
$('world-use-template').onclick=()=>{
  const rows=templateDistribution(worldSpawning.index,Number.parseInt(ui.template,16));
  if (!rows.length) {
    worldStatus(message("ui.the-template-weapon-has-no-direct-entries"));
    return;
  }
  let added=0;
  for (const row of rows) {
    if (worldSpawning.rows.length>=distributionLimit) break;
    const existing=worldSpawning.rows.find(current=>current.list===row.list && current.level===row.level);
    if (existing) {
      if (!existing.items.includes(0)) {
        existing.items.push(0);
        added++;
      }
      continue;
    }
    worldSpawning.rows.push(row);
    added++;
  }
  renderWorldRows();
  worldStatus(added ? message("ui.added-added-template-distribution-value2",{added,value2:(added===1 ? message("ui.entry") : message("ui.entries"))}) : message("ui.matching-entries-are-already-selected-or-the"));
};
$('world-use-attachments').onclick=()=>{
  const attachments=enabledGunMods().map(mod=>mod.index+1);
  for (const row of worldSpawning.rows) {
    if (row.items.includes(0)) row.items=[...new Set([...row.items,...attachments])];
  }
  renderWorldRows();
  worldStatus(message("ui.enabled-attachments-selected-on-the-main-weapon"));
};
