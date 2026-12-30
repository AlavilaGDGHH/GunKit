'use strict';

const englishMessages = /* ENGLISH MESSAGES */;
const languageStorageKey = 'gunkit.languages.v1';
const languageSizeLimit = 1024 * 1024;
const languagePacks = new Map();
const localizedNodes = new WeakMap();
const richCodeNodes = new WeakMap();
const localizedAttributes = new Map([
  ['data-l10n-aria-label','aria-label'], ['data-l10n-title','title'], ['data-l10n-placeholder','placeholder'],
]);
const placeholderPattern = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;
let interfaceLocale = 'en';

class LocalizedMessage {
  constructor(id, values) {
    this.id=id;
    this.values=values;
  }
  toString() {
    return translate(this.id,this.values);
  }
}

const message = (id, values) => new LocalizedMessage(id,values);

function translate(id, values={}) {
  const template=languagePacks.get(interfaceLocale)?.messages[id] ?? englishMessages[id] ?? id;
  return template.replace(placeholderPattern,(token,key)=>Object.hasOwn(values,key) ? String(values[key]) : token);
}

function setLocalizedContent(node, target, content) {
  const bindings=localizedNodes.get(node) ?? new Map();
  let textNode;
  if (target==='textContent') {
    node.removeAttribute('data-l10n');
    textNode=document.createTextNode(content ?? '');
    node.replaceChildren(textNode);
  } else {
    node.removeAttribute(`data-l10n-${target}`);
    node.setAttribute(target,content);
  }
  if (content instanceof LocalizedMessage) bindings.set(target,{content,textNode});
  else bindings.delete(target);
  if (bindings.size) localizedNodes.set(node,bindings);
  else localizedNodes.delete(node);
  node.toggleAttribute('data-l10n-bound',bindings.size>0);
}

const setLocalizedText = (node, content) => setLocalizedContent(node,'textContent',content);

function localizedOption(content, value) {
  const option=new Option('',value);
  setLocalizedText(option,content);
  return option;
}

function applyInterfaceLanguage() {
  const pack=languagePacks.get(interfaceLocale);
  document.documentElement.lang=interfaceLocale;
  document.documentElement.dir=pack?.direction ?? 'ltr';
  for (const node of document.querySelectorAll('[data-l10n]')) node.textContent=translate(node.dataset.l10n);
  for (const [marker,target] of localizedAttributes) {
    for (const node of document.querySelectorAll(`[${marker}]`)) node.setAttribute(target,translate(node.getAttribute(marker)));
  }
  for (const node of document.querySelectorAll('[data-l10n-rich]')) {
    if (!richCodeNodes.has(node)) richCodeNodes.set(node,[...node.querySelectorAll(':scope > code')]);
    const code=richCodeNodes.get(node);
    const parts=translate(node.dataset.l10nRich).split(/\{code(\d+)\}/);
    node.replaceChildren(...parts.map((part,i)=>i%2 ? code[Number(part)-1].cloneNode(true) : part));
  }
  for (const node of document.querySelectorAll('[data-l10n-bound]')) {
    for (const [target,{content,textNode}] of localizedNodes.get(node) ?? []) {
      if (textNode) textNode.nodeValue=content;
      else node.setAttribute(target,content);
    }
  }
}

const messagePlaceholders = text => [...new Set(Array.from(text.matchAll(placeholderPattern), match=>match[1]))].sort().join(' ');

function readLanguagePack(pack) {
  const invalid=()=>new Error(translate('language.invalid-pack'));
  if (pack?.version!==1 || typeof pack.locale!=='string' || typeof pack.name!=='string'
    || !pack.name.trim() || pack.name.length>80 || !pack.messages
    || typeof pack.messages!=='object' || Array.isArray(pack.messages)
    || (pack.direction!==undefined && !['ltr','rtl'].includes(pack.direction))) throw invalid();
  let locale;
  try { [locale]=Intl.getCanonicalLocales(pack.locale.trim()); } catch { throw invalid(); }
  if (!locale || locale==='en') throw invalid();
  const messages=Object.create(null);
  for (const [id,text] of Object.entries(pack.messages)) {
    const original=englishMessages[id];
    if (!Object.hasOwn(englishMessages,id) || typeof text!=='string' || !text.trim() || text.length>4000
      || messagePlaceholders(original)!==messagePlaceholders(text)) continue;
    if (original.includes('{code1}') && Array.from(text.matchAll(/\{code\d+\}/g)).length!==Array.from(original.matchAll(/\{code\d+\}/g)).length) continue;
    messages[id]=text;
  }
  if (!Object.keys(messages).length) throw invalid();
  return {version:1,locale,name:pack.name.trim(),direction:pack.direction ?? 'ltr',messages};
}

function initializeLocalization() {
  const dialog=document.getElementById('language-dialog');
  const picker=document.getElementById('language-select');
  const importer=document.getElementById('language-import');
  const template=document.getElementById('language-template');
  const feedback=document.getElementById('language-status');
  const desktopLanguage=window.gunKitDesktop;
  const report=(id,values)=>setLocalizedText(feedback,message(id,values));

  function update() {
    applyInterfaceLanguage();
    picker.replaceChildren(new Option('English','en'),
      ...[...languagePacks.values()].map(pack=>new Option(pack.name,pack.locale)));
    picker.value=interfaceLocale;
  }

  async function save() {
    const content=JSON.stringify({selected:interfaceLocale,packs:[...languagePacks.values()]});
    if (new Blob([content]).size>languageSizeLimit) throw new Error(translate('language.storage-limit'));
    if (desktopLanguage?.saveLanguages) await desktopLanguage.saveLanguages(content);
    else localStorage.setItem(languageStorageKey,content);
  }

  function busy(active) {
    picker.disabled=active;
    importer.disabled=active;
  }

  async function restore() {
    busy(true);
    try {
      const saved=desktopLanguage?.loadLanguages ? await desktopLanguage.loadLanguages() : localStorage.getItem(languageStorageKey);
      if (saved) {
        const parsed=JSON.parse(saved);
        for (const pack of Array.isArray(parsed?.packs) ? parsed.packs : []) {
          try {
            const accepted=readLanguagePack(pack);
            languagePacks.set(accepted.locale,accepted);
          } catch { /* A saved pack can become incompatible with a later version. */ }
        }
        if (languagePacks.has(parsed.selected)) interfaceLocale=parsed.selected;
      }
    } catch {
      report('language.restore-failed');
    } finally {
      busy(false);
    }
    update();
  }

  document.getElementById('language-open').onclick=()=>dialog.showModal();
  picker.onchange=async()=>{
    interfaceLocale=picker.value;
    update();
    setLocalizedText(feedback,'');
    busy(true);
    try { await save(); } catch { report('language.save-failed'); }
    finally { busy(false); }
  };
  importer.onchange=async()=>{
    const [file]=importer.files;
    importer.value='';
    if (!file) return;
    busy(true);
    let pack;
    try {
      if (file.size>languageSizeLimit) throw new Error();
      pack=readLanguagePack(JSON.parse(await file.text()));
    } catch {
      report('language.invalid-pack');
      busy(false);
      return;
    }
    languagePacks.set(pack.locale,pack);
    interfaceLocale=pack.locale;
    update();
    report('language.imported',{language:pack.name});
    try { await save(); } catch { report('language.save-failed'); }
    finally { busy(false); }
  };
  template.onclick=()=>{
    const data={version:1,locale:'en',name:'English',direction:'ltr',messages:englishMessages};
    const file=new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'});
    presentDownload('language-template-file',file,'GunKit-English-template.json',content=>setLocalizedText(feedback,content));
  };

  update();
  restore();
}
