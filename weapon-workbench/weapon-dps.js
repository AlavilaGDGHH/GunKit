'use strict';

// Uses NVForever's weapon-card damage, ranged hit rules, and semi-auto clip cadence.
const defaultDpsSettings={
  fdamageweaponmult:1,
  fdamageskillbase:0.5,
  fdamageskillmult:0.5,
  favdcritluckbase:0,
  favdcritluckmult:1,
  fmaxarmorrating:85,
};

function dpsWeapon(project,master) {
  const template=master?.weapons.get(Number.parseInt(project.template,16));
  if (!template) return null;
  const dnam=recordField(template.fields,'DNAM');
  const timing=view(dnam);
  const critical=recordField(template.fields,'CRDT');
  const stat=key=>{
    const {tag,offset,type}=stats[key], raw=project.stats[key];
    if (raw!==undefined && raw!=='') return type==='Float32' ? Math.fround(Number(raw)) : Math.round(Number(raw));
    const bytes=recordField(template.fields,tag);
    const size=type==='Float32' ? 4 : 2;
    return bytes?.length>=offset+size ? view(bytes)[`get${type}`](offset,true) : 0;
  };
  return {
    damage:stat('damage'),
    fireRate:stat('fire_rate'),
    attackRate:stat('attack_rate'),
    animation:timing.getUint32(0,true),
    attackGroup:dnam[41],
    attackSpeed:attackClipSpeed(stat('attack_anim_mult'),stat('anim_mult')),
    stockAttackSpeed:attackClipSpeed(timing.getFloat32(60,true),timing.getFloat32(4,true)),
    stockAttackRate:dnam.length>=92 ? timing.getFloat32(88,true) : 0,
    automatic:project.automatic ? project.automatic==='yes' : Boolean(dnam[12]&2),
    ignoresArmor:weaponIgnoresArmor(dnam,project.ignoreResistance),
    projectiles:dnam[42],
    critDamage:critical?.length>=2 ? view(critical).getUint16(0,true) : 0,
    critMult:critical?.length>=8 ? view(critical).getFloat32(4,true) : 0,
  };
}

function attackClipSpeed(attack,animation) {
  const min=Math.fround(0.01);
  return Math.fround(Math.max(min,attack)*Math.max(min,animation));
}

function usesSemiAutoClip(weapon) {
  return weapon && !weapon.automatic && weapon.animation>=3 && weapon.animation<=9;
}

function dpsCadence(weapon,project,pov) {
  if (weapon.automatic && weapon.fireRate>0) {
    return {rate:weapon.fireRate,source:'Automatic fire rate.'};
  }
  if (usesSemiAutoClip(weapon)) {
    const clip=semiAutoClip(weapon,project,pov);
    if (clip?.timing) {
      const {name,seconds,key}=clip.timing;
      const rate=Math.fround(1/Math.fround(seconds/weapon.attackSpeed));
      const perspective=pov==='fp' ? 'first-person' : 'third-person';
      return {rate,source:`Standing ${perspective} ${name} (${key ? 'a: key' : 'clip length'}).`};
    }
    if (weapon.stockAttackRate>0) {
      const rate=Math.fround(weapon.stockAttackRate*weapon.attackSpeed/weapon.stockAttackSpeed);
      return {rate,source:clip?.pending ? 'Checking the attack clip. Showing the scaled template estimate.'
        : 'Estimated from the template attack rate and animation speed.'};
    }
  }
  return {rate:weapon.attackRate>0 ? weapon.attackRate : 1,source:'Weapon record fallback.'};
}

function dpsSetting(master,key) {
  return master?.dpsSettings.get(key) ?? defaultDpsSettings[key];
}

function dpsPreviewNumber(id,fallback) {
  const input=$(id);
  return input.validity.valid ? (input.value==='' ? fallback : Math.fround(input.valueAsNumber)) : NaN;
}

function dpsCard(weapon,{skill,condition,critChance},master,previewRate) {
  const f=Math.fround;
  const automatic=weapon.automatic && weapon.fireRate>0;
  const rate=previewRate ?? (automatic ? weapon.fireRate : (weapon.attackRate>0 ? weapon.attackRate : 1));
  const base=f(Math.max(0,weapon.damage)*dpsSetting(master,'fdamageweaponmult'));
  const penalty=f(f(Math.max(0,f(0.75-condition)))*f(0.67));
  const conditionDamage=f(base*Math.max(0,f(1-penalty)));
  const skillBonus=f(dpsSetting(master,'fdamageskillbase')+f(dpsSetting(master,'fdamageskillmult')*f(skill/100)));
  const damage=Math.max(0,weapon.animation===0 ? conditionDamage : f(conditionDamage*skillBonus));
  const multiplier=automatic ? f(weapon.critMult/weapon.fireRate) : weapon.critMult;
  const critical=f(f(f(Math.max(0,critChance)/100)*weapon.critDamage)*multiplier);
  return {damage,rate,dps:f(f(damage+critical)*rate),critProbability:f(f(critChance*multiplier)/100)};
}

function applyDpsAmmoEffects(base,effects,type) {
  let result=base;
  for (const effect of effects) {
    if (effect.type!==type) continue;
    const amount=effect.value;
    if (effect.operation===0) result=Math.fround(result+amount);
    else if (effect.operation===1) result=Math.fround(result*amount);
    else if (effect.operation===2) result=Math.fround(result-amount);
  }
  return result;
}

function dpsAmmo(weapon,card,projectiles,effects,master) {
  if (weapon.animation<=2 || effects.some(effect=>!Number.isFinite(effect.value))) return NaN;
  if (card.damage<=0) return 0;
  const f=Math.fround, damage=f(card.damage/projectiles);
  const threshold=weapon.ignoresArmor ? 0 : Math.max(0,applyDpsAmmoEffects(0,effects,2));
  const resistance=weapon.ignoresArmor ? 0 : Math.min(dpsSetting(master,'fmaxarmorrating'),Math.max(0,applyDpsAmmoEffects(0,effects,1)));
  const hit=before=>Math.max(f(f(Math.max(0,applyDpsAmmoEffects(before,effects,0))-threshold)*f(1-f(resistance/100))),f(before*f(0.2)));
  const probability=weapon.critMult>0 ? Math.min(1,Math.max(0,card.critProbability)) : 0;
  const normal=hit(damage), critical=hit(f(damage+weapon.critDamage));
  return (normal*(1-probability)+critical*probability)*projectiles*card.rate;
}

function dpsAmmoEffects(master,round,source) {
  if (round.effects===customEffectMode) {
    return (round.customEffects ?? []).map(effect=>({
      ...effect,value:effect.value.trim() ? Math.fround(Number(effect.value)) : NaN,
    }));
  }
  return (ammoEffectSource(master,round,source)?.fields ?? [])
    .filter(field=>field.tag==='RCIL' && field.bytes.length===4)
    .map(field=>master.ammoEffects.get(view(field.bytes).getUint32(0,true)))
    .filter(Boolean);
}

function dpsText(value) {
  if (!Number.isFinite(value)) return '—';
  const integer=Math.floor(value);
  // Rust formats the card with zero decimals, rounding exact ties to even.
  return String(value-integer===0.5 && integer%2===0 ? integer : Math.round(value));
}

function renderDps() {
  const project=inputProject(), master=ui.master;
  const weapon=dpsWeapon(project,master);
  const critDefault=dpsSetting(master,'favdcritluckbase')+5*dpsSetting(master,'favdcritluckmult');
  $('dps-crit').placeholder=String(+critDefault.toPrecision(5));
  const preview={
    skill:dpsPreviewNumber('dps-skill',50),
    condition:Math.fround(dpsPreviewNumber('dps-condition',100)/100),
    critChance:dpsPreviewNumber('dps-crit',critDefault),
  };
  $('dps-view-label').hidden=!usesSemiAutoClip(weapon);
  const cadence=weapon && dpsCadence(weapon,project,value('dps-view'));
  const card=weapon && dpsCard(weapon,preview,master,cadence.rate);
  setLocalizedText($('weapon-dps'),dpsText(card?.dps));
  setLocalizedText($('weapon-dps-note'),cadence ? message("ui.source-no-perks-installed-attachments-or-reload",{source:cadence.source})
    : message("ui.load-falloutnv-esm-and-choose-a-weapon"));

  const round=project.mode==='esp' && project.customAmmo.rounds.find(round=>round.id===ammoUi.selected);
  const source=round && master?.ammunition.get(round.source);
  const effects=round ? dpsAmmoEffects(master,round,source) : [];
  const hasDamage=effects.some(effect=>effect.type===0);
  $('ammo-dps-panel').hidden=!hasDamage;
  if (hasDamage) {
    const data=recordField(source?.fields ?? [],'DAT2');
    const count=data?.length>=4 ? view(data).getUint32(0,true) : 0;
    const ammoDps=card && source ? dpsAmmo(weapon,card,Math.max(1,count || weapon.projectiles),effects,master) : NaN;
    setLocalizedText($('ammo-dps'),dpsText(ammoDps));
  }
}
