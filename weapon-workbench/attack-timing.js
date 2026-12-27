'use strict';

const attackPrefixes=['h2h','1hm','2hm','1hp','1hp','2hr','2ha','2hr','2hh','2hl','1gt','1lm','1md','1gt'];
const attackGroups=new Map([
  [26,'attackleft'],[38,'attack3'],[44,'attack4'],[50,'attack5'],[56,'attack6'],[62,'attack7'],
  [68,'attack8'],[74,'attackloop'],[80,'attackspin'],[86,'attackspin2'],[102,'placemine'],
  [108,'placemine2'],[114,'attackthrow'],[120,'attackthrow2'],[126,'attackthrow3'],[132,'attackthrow4'],
  [138,'attackthrow5'],[144,'attack9'],[150,'attackthrow6'],[156,'attackthrow7'],[162,'attackthrow8'],
]);
const projectClipTimings=new WeakMap(), gameClipTimings=new WeakMap();

function standingAttackClips(animation,group) {
  const prefix=attackPrefixes[animation];
  if (!prefix) return [];
  const groups=new Set([attackGroups.get(group) ?? 'attackright','attackright']);
  return [...groups].flatMap(stem=>[`${prefix}${stem}.kf`,`${prefix}${stem}_a.kf`]);
}

async function readAttackInterval(file) {
  const {ids,strings,document:{types,blocks}}=await readGamebryoBlocks(file,'.kf');
  const sequence=ids.findIndex(type=>types[type]==='NiControllerSequence');
  if (sequence<0) return null;
  const reader=nifReader(blocks[sequence]);
  reader.i32();
  const controls=reader.u32();
  reader.u32();
  // A 20.2.0.7 ControlledBlock is two references, a priority byte and five string indices.
  reader.take(controls*29);
  reader.float(); // Sequence weight.
  const keysId=reader.i32();
  reader.u32(); // Cycle type.
  reader.float(); // Frequency; NVForever's firing interval uses clip times before playback scaling.
  const start=reader.float(), stop=reader.float();
  const length=Math.fround(stop-start);
  if (!(length>0) || !Number.isFinite(length)) return null;
  if (types[ids[keysId]]==='NiTextKeyExtraData') {
    const keys=nifReader(blocks[keysId]);
    keys.i32();
    const count=keys.u32();
    requireValue(count<=Math.floor((blocks[keysId].length-8)/8),'Truncated KF text keys.');
    for (let i=0;i<count;i++) {
      const time=keys.float(), value=strings[keys.i32()] ?? '';
      if (!Number.isFinite(time)) continue;
      const tag=value.split(/[\r\n]/).map(line=>line.trim().toLowerCase()).find(line=>line.startsWith('a:'));
      if (tag===undefined) continue;
      const next=tag.slice(2).trim();
      // Player firing uses the first a: key when it names a valid attack inside the clip.
      const valid=next==='' || next==='l' || next==='r' || (/^\+?\d+$/.test(next) && Number(next)<=255);
      if (valid && time>0 && time<length) return {seconds:time,key:true};
      break;
    }
  }
  return {seconds:length,key:false};
}

function cachedAttackTiming(cache,key,load) {
  if (!cache.has(key)) {
    const result={pending:true,timing:null};
    cache.set(key,result);
    load().then(timing=>{ result.timing=timing; }).catch(()=>{}).finally(()=>{
      result.pending=false;
      renderDps();
    });
  }
  return cache.get(key);
}

function semiAutoClip(weapon,project,pov) {
  const candidates=standingAttackClips(weapon.animation,weapon.attackGroup);
  if (!candidates.length) return null;
  if (project.mode==='esp') {
    // Match the exported filename and prioritize standing attack overrides,
    // as the engine does when choosing the clip for the player rig.
    for (const name of candidates) {
      const clip=ui[pov].findLast(clip=>lowerGamePath(clip.name.trim())===name);
      if (!clip) continue;
      const {pending,timing}=cachedAttackTiming(projectClipTimings,clip.file,()=>readAttackInterval(clip.file));
      return {pending,timing:timing && {...timing,name}};
    }
  }
  const data=ui.gameData;
  if (!data) return null;
  if (!gameClipTimings.has(data)) gameClipTimings.set(data,new Map());
  return cachedAttackTiming(gameClipTimings.get(data),[pov,...candidates].join('/'),async()=>{
    const folder=pov==='fp' ? '_1stperson' : '_male';
    for (const name of candidates) {
      const found=await findGameMeshFile(data,`meshes/characters/${folder}/${name}`);
      if (!found) continue;
      const timing=await readAttackInterval(found.file);
      return timing && {...timing,name};
    }
    return null;
  });
}
