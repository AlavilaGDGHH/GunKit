'use strict';

const distributionLimit=256;
const distributionWrapperBase=0x900;

const recordField=(fields,tag)=>fields.find(field=>field.tag===tag)?.bytes;
function recordForm(fields,tag) {
  const bytes=recordField(fields,tag);
  return bytes?.length===4 ? view(bytes).getUint32(0,true) : 0;
}

function writeLeveledItem(item,level,count) {
  const bytes=new Uint8Array(12), data=view(bytes);
  data.setUint16(0,level,true);
  data.setUint32(4,item,true);
  data.setUint16(8,count,true);
  return bytes;
}

function* worldRecords(bytes,start,end,groupTypes,nested=false) {
  for (let offset=start;offset<end;) {
    const entry=readRecord(bytes,offset,end);
    if (entry.tag==='GRUP') {
      if (nested || groupTypes.has(signature(bytes,offset+8))) {
        yield* worldRecords(bytes,entry.start,entry.end,groupTypes,true);
      }
    } else if (!(entry.flags&0x20) && entry.id>0 && entry.id<=0xffffff) {
      yield entry;
    }
    offset=entry.end;
  }
}

function reachableLists(lists,roots) {
  const pending=[...roots], found=new Set();
  for (const id of pending) {
    const list=lists.get(id);
    if (!list || found.has(id)) continue;
    found.add(id);
    for (const {item} of list.entries) if (lists.has(item)) pending.push(item);
  }
  return found;
}

async function readWorldDistribution(bytes,start) {
  const lists=new Map(), holders=new Map(), merchants=[], merchantRefs=new Map();
  const name=(fields,tag)=>displayText(recordField(fields,tag));
  const groups=new Set(['LVLI','CONT','NPC_','CREA','CELL','WRLD']);
  const topTypes=new Set(['LVLI','CONT','NPC_','CREA','ACHR','ACRE']);
  for (const entry of worldRecords(bytes,start,bytes.length,groups)) {
    if (!topTypes.has(entry.tag)) continue;
    const fields=await subrecordsOf(bytes,entry);
    if (entry.tag==='LVLI') {
      const entries=fields.filter(field=>field.tag==='LVLO' && field.bytes.length>=8).map(({bytes})=>{
        const data=view(bytes);
        return {level:data.getUint16(0,true),item:data.getUint32(4,true),count:bytes.length>=10 ? data.getUint16(8,true) : 1};
      });
      lists.set(entry.id,{id:entry.id,name:name(fields,'EDID') || hex(entry.id),entries,
        flags:recordField(fields,'LVLF')?.[0] ?? 0, traders:new Set(), loot:false, actors:false});
    } else if (entry.tag==='ACHR' || entry.tag==='ACRE') {
      const stock=recordForm(fields,'XMRC');
      if (stock) merchants.push({id:entry.id,base:recordForm(fields,'NAME'),stock,name:name(fields,'EDID')});
    } else {
      const items=fields.filter(field=>field.tag==='CNTO' && field.bytes.length===8 && view(field.bytes).getInt32(4,true)>0)
        .map(field=>view(field.bytes).getUint32(0,true));
      holders.set(entry.id,{type:entry.tag,name:name(fields,'FULL') || name(fields,'EDID'),items});
    }
  }
  const wanted=new Set(merchants.map(vendor=>vendor.stock));
  if (wanted.size) {
    for (const entry of worldRecords(bytes,start,bytes.length,new Set(['CELL','WRLD']))) {
      if (entry.tag!=='REFR' || !wanted.has(entry.id)) continue;
      merchantRefs.set(entry.id,recordForm(await subrecordsOf(bytes,entry),'NAME'));
    }
  }
  const traders=new Map();
  for (const merchant of merchants) {
    const stock=holders.get(merchantRefs.get(merchant.stock));
    const directLists=new Set((stock?.items ?? []).filter(id=>lists.has(id)));
    const stockLists=reachableLists(lists,directLists);
    if (!stockLists.size) continue;
    const name=holders.get(merchant.base)?.name || merchant.name || `Trader ${hex(merchant.id)}`;
    traders.set(merchant.id,{id:merchant.id,name,lists:stockLists,directLists});
    for (const id of stockLists) lists.get(id).traders.add(merchant.id);
  }
  const merchantBases=new Set(merchantRefs.values());
  const loot=[], actors=[];
  for (const [id,holder] of holders) {
    if (holder.type!=='CONT') actors.push(...holder.items);
    else if (!merchantBases.has(id)) loot.push(...holder.items);
  }
  for (const id of reachableLists(lists,loot)) lists.get(id).loot=true;
  for (const id of reachableLists(lists,actors)) lists.get(id).actors=true;
  return {lists,traders};
}

function templateDistribution(index,template) {
  const rows=[];
  for (const list of index.lists.values()) {
    if (!(list.loot || list.traders.size)) continue;
    for (const entry of list.entries) {
      if (entry.item===template && entry.count>0 && !rows.some(row=>row.list===list.id && row.level===Math.max(1,entry.level) && row.count===entry.count)) {
        rows.push({list:list.id,level:Math.max(1,entry.level),count:entry.count,chance:100,items:[0]});
      }
    }
  }
  return rows;
}

function validateWorldRows(rows) {
  const bounded=(n,min,max)=>Number.isInteger(n) && n>=min && n<=max;
  requireValue(Array.isArray(rows) && rows.length<=distributionLimit && rows.every(row=>row
    && bounded(row.list,1,0xffffff) && bounded(row.level,1,65535) && bounded(row.count,1,65535)
    && bounded(row.chance,1,100)), 'World Spawning needs whole numbers for level, quantity, and chance.');
  return rows.map(row=>{
    const items=row.items===undefined ? [0] : row.items;
    requireValue(Array.isArray(items) && items.every(item=>bounded(item,0,3) || isCustomAmmoId(item))
      && new Set(items).size===items.length,'Invalid World Spawning item selection.');
    return {...row,items:[...items]};
  });
}

async function prepareWorldSpawning(project,master,slots) {
  if (project.mode!=='esp' || !worldSpawning.rows.length) return [];
  const itemTypes=new Map([[0,{item:weaponId,itemName:project.name}],
    ...slots.map(({index,name})=>[index+1,{item:attachmentFormId(index),itemName:name}]),
    ...(project.customAmmo?.records ?? []).map(({id,name})=>[id,{item:id,itemName:name}])]);
  const rows=validateWorldRows(worldSpawning.rows).flatMap(({items,...row})=>items
    .filter(item=>itemTypes.has(item)).map(item=>({...row,...itemTypes.get(item)})));
  requireValue(rows.length<=distributionLimit,`World Spawning supports up to ${distributionLimit} list entries per export. Each selected item counts as one entry.`);
  if (!rows.length) return [];
  const index=await master.distribution();
  return rows.map((row,i)=>{
    requireValue(index.lists.has(row.list),`World Spawning list ${hex(row.list)} was not found in FalloutNV.esm.`);
    return {...row,wrapper:distributionWrapperBase+i,label:index.lists.get(row.list).name};
  });
}

function espSpawnScript(project,slots,entries) {
  const commands=spawnCommands(project,slots);
  const distribution=entries.length ? `local installed = false
local entries = {
${entries.map(row=>`    {${luaHex(row.list)}, ${luaHex(row.chance<100 ? row.wrapper : row.item)}, ${row.level}, ${row.chance<100 ? 1 : row.count}},`).join('\n')}
}

local function apply_distribution()
    if installed or not forms.resolve(plugin, ${luaHex(weaponId)}) then return end
    local added = 0
    for _, entry in ipairs(entries) do
        local list = forms.resolve("FalloutNV.esm", entry[1])
        local item = forms.resolve(plugin, entry[2])
        if list and item then
            local handle, issue = content.inject_leveled_item(list, item, entry[3], entry[4])
            if handle then added += 1 else log.warn("World Spawning: " .. tostring(issue)) end
        else
            log.warn("World Spawning could not resolve list " .. tostring(entry[1]))
        end
    end
    installed = true
    log.info("World Spawning added " .. tostring(added) .. " leveled-list entries")
end
` : '';

  return `-- Generated by GunKit.
local plugin = ${luaString(`${project.id}.esp`)}
local give = {}
${distribution}
function on_init()
${commands.map(({command,item,count})=>`    give[assert(script.register_function(${luaString(command)}, {}, "int"))] = {${luaHex(item)}, ${count}}`).join('\n')}${entries.length ? '\n    events.subscribe("game-loaded")\n    apply_distribution()' : ''}
end
${entries.length ? `
function on_event(kind)
    if kind == "game-loaded" then apply_distribution() end
end
` : ''}
function on_call(id)
    local entry = assert(give[id], "Unknown spawn command")
    local item = assert(forms.resolve(plugin, entry[1]), "Spawn item could not be resolved. Check that the matching ESP is loaded.")
    local _, issue = inventory.add(0x00000014, item, entry[2])
    if issue then error(tostring(issue)) end
    return entry[2]
end
`;
}
