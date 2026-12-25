import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const read = name => readFileSync(new URL('../../gchat-stickers/'+name+'.js',import.meta.url),'utf8');
const origin = 'https://packs.example.com';
const owner = 'gcsPackOwner_'+'a'.repeat(32);
const record = {origin,title:'cats',token:'b'.repeat(64)};
const password = 'test passphrase';
const elements = new Map();
const element = id => {
  if (!elements.has(id)) elements.set(id,{checked:true,value:'',textContent:''});
  return elements.get(id);
};
let values = {[owner]:record,telegramToken:'do-not-export',pins:['f1/a.gif'],heroProgress:{xp:50}};
let archive, merges = 0;
const cloud = {id:'d'.repeat(32),title:'dogs'};
let collection = [cloud];
const requests = [];
const context = vm.createContext({
  crypto,URLSearchParams,Blob,TextDecoder,TextEncoder,atob,btoa,location:{search:'?tab=1'},
  chrome:{
    i18n:{getUILanguage:()=>'en',getMessage:()=>''},
    storage:{local:{
      get:async keys=>keys?Object.fromEntries(keys.filter(k=>Object.hasOwn(values,k)).map(k=>[k,values[k]])):values,
      set:async patch=>Object.assign(values,patch)
    }},
    tabs:{sendMessage:async(_,m)=>({data:m.op==='roots'?[{id:'f1',name:'cats'}]:
      m.op==='read'?'YWJj':{children:[],files:[{name:'a.gif',size:3}]}})},
    runtime:{sendMessage:async msg=>{
      if (msg.op==='collection-add') {
        requests.push(msg.id);
        collection.push(cloud);
      }
      return {ok:true,data:collection};
    }}
  },
  GcsTerms:{hasConsent:async()=>true},GcsPackOrigin:origin,
  GcsLocalStore:{
    handle:async()=>({entries:[]}),validName:name=>name==='a.gif',
    merge:async images=>{
      merges++;
      assert.equal(images.length,1);
      assert.equal(await images[0].blob.text(),'abc');
      return new Map([['f1/a.gif','a (2).gif']]);
    }
  },
  document:{querySelector:()=>({}),querySelectorAll:()=>[],getElementById:element,createElement:()=>({click(){}})},
  URL:{createObjectURL:blob=>{archive=blob;return 'blob:test'}},setTimeout:()=>{}
});
const evaluate = code => vm.runInContext(code,context);
for (const name of ['pack-core','backup-archive','backup']) evaluate(read(name));

test('encrypted ownership migrates to the management storage key, preserving conflicts on retries',async()=>{
  await evaluate('scan()');
  element('password').value=element('repeat').value=password;
  await evaluate('save()');
  const raw=await archive.text();
  assert.ok(!raw.includes(record.token) && !raw.includes('do-not-export'));
  values={};
  collection=[];
  element('file').files=[archive];
  await evaluate('inspect()');
  element('unlock').value='incorrect password';
  await assert.rejects(evaluate('restore()'),/password/);
  assert.equal(merges,0);
  const restore=async()=>{
    element('unlock').value=password;
    await evaluate('restore()');
  };
  await restore();
  assert.deepEqual({...values[owner]},record);
  assert.equal(values.heroProgress.xp,50);
  assert.match(values.pins[0],/^restored-[a-f0-9]{64}\/a \(2\).gif$/);
  values[owner]={...record,token:'c'.repeat(64)};
  await restore();
  assert.equal(values[owner].token,'c'.repeat(64));
  assert.equal(values.pins.length,1);
  delete values[owner];
  values['gcsPackRevoked_'+'a'.repeat(32)]=true;
  await restore();
  assert.ok(!values[owner]);
  assert.deepEqual(requests,[cloud.id]);
  const broken=new Uint8Array(await archive.arrayBuffer());
  broken[50]^=1;
  element('file').files=[new Blob([broken])];
  await assert.rejects(evaluate('inspect()'),/invalid_backup/);
  assert.equal(evaluate('preview'),null);
});
