import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../../gchat-stickers/'+name,import.meta.url),'utf8');
const id = 'a'.repeat(32);
const origin = 'https://packs.example.com';

function createPackUI(storage = {}) {
  const document = {
    createElement: () => ({setAttribute(){},addEventListener(){}}),
    addEventListener(){}
  };
  const ctx = vm.createContext({
    document, GcsPackOrigin:origin, GcsI18n:{t:key=>key}, File, crypto,
    chrome:{storage:{local:{get:async key=>({[key]:storage[key]})}}}
  });
  for(const name of ['pack-core.js','pack-ui.js'])vm.runInContext(read(name),ctx);
  const ui = ctx.GcsPackUI.create({root:{append(){}},lifecycle:{check:()=>true,onStop(){}}});
  return {ui,core:ctx.GcsPackCore};
}

test('published sticker keeps pack identity in the attachment filename only', async()=>{
  const {ui,core} = createPackUI();
  const original = new File([new Uint8Array([1,2,3,4])],'hello.gif',{type:'image/gif'});
  const sticker = {name:original.name,handle:{getFile:async()=>original},packMeta:{id,status:'complete',files:{[original.name]:await core.sha(await original.arrayBuffer())}}};
  // Resizing can change the transmitted bytes; tagging must retain the original association.
  const resized = new File([new Uint8Array([5,6])],'hello.gif',{type:'image/gif'});
  const tagged = await ui.taggedFile(sticker,resized);
  assert.equal(core.parseMarker(tagged.file.name),id);
  assert.equal(tagged.file.type,resized.type);
  assert.deepEqual(new Uint8Array(await tagged.file.arrayBuffer()),new Uint8Array(await resized.arrayBuffer()));
  assert.equal(Object.hasOwn(tagged,'link'),false);
  const unassociated = await ui.taggedFile({...sticker,packMeta:null},original);
  assert.equal(unassociated.file,original);
  const pending = await ui.taggedFile({...sticker,packMeta:{...sticker.packMeta,status:'pending'}},original);
  assert.equal(pending.file,original);
  assert.equal(pending.pending,true);
  const revoked = createPackUI({['gcsPackRevoked_'+id]:true});
  assert.equal((await revoked.ui.taggedFile(sticker,original)).file,original);
});

// Exercise the actual composer insertion routine without starting the full Chat page.
const source = read('content.js');
const start = source.indexOf('  async function insertSticker(sticker) {');
const end = source.indexOf('  // ---------- 介面 ----------',start);
assert.ok(start>=0&&end>start);

for(const pasteHandled of [true,false])test(`sticker insertion preserves draft text (${pasteHandled?'paste':'drop fallback'})`,async()=>{
  const attachment = new File(['image'],'IH_'+id+'_hello.gif',{type:'image/gif'});
  const events = [], textWrites = [], toasts = [];
  const target = {
    textContent:'原本的聊天文字',focus(){},
    dispatchEvent(event){events.push(event);if(event.type==='paste')event.defaultPrevented=pasteHandled;}
  };
  class Transfer {constructor(){this.files=[];this.items={add:file=>this.files.push(file)};}}
  class Event {constructor(type,init){this.type=type;Object.assign(this,init);}}
  const ctx = vm.createContext({
    active:()=>true,findComposer:()=>target,isVisible:()=>true,getSendFile:async()=>attachment,
    // Even a legacy tagger returning a sharing URL must not affect the draft.
    packUI:{taggedFile:async()=>({file:attachment,link:origin+'/p/'+id})},
    document:{execCommand(...args){textWrites.push(args);}},
    DataTransfer:Transfer,ClipboardEvent:Event,DragEvent:Event,
    addRecent:async()=>{},lifecycle:{failure:assert.fail},keyOf:()=> 'sticker',updateHeroProgress(){},
    toast:message=>toasts.push(message),GcsI18n:{t:key=>key}
  });
  const insert = vm.runInContext(source.slice(start,end)+'\ninsertSticker',ctx);
  await insert({});
  assert.deepEqual(textWrites,[]);
  assert.equal(target.textContent,'原本的聊天文字');
  assert.deepEqual(events.map(e=>e.type),pasteHandled?['paste']:['paste','dragenter','dragover','drop']);
  for(const e of events)assert.deepEqual((e.clipboardData||e.dataTransfer).files,[attachment]);
  assert.deepEqual(toasts,[pasteHandled?'inserted':'insert_attempt']);
});
