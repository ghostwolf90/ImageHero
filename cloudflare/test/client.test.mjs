import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
globalThis.GcsPackOrigin='https://packs.example.com';
vm.runInThisContext(readFileSync(new URL('../../gchat-stickers/pack-core.js',import.meta.url),'utf8'));
const C=globalThis.GcsPackCore, id='a'.repeat(32);
test('pack links restricted to exact configured origin; marker carries ID',()=>{
  assert.equal(C.parseLink(C.packLink(id)),id);
  assert.equal(C.parseLink('https://evil.example.com/p/'+id),'');
  assert.equal(C.parseLink('https://packs.example.com.evil.test/p/'+id),'');
  assert.equal(C.parseLink(C.packLink(id)+'?secret=yes'),'');
  assert.equal(C.parseMarker(C.marker(id)+'hello.gif'),id);
});
test('safe filenames, manifest integrity, binary round trip',async()=>{
  assert.equal(C.validName('../a.png'),false);
  assert.equal(C.validName('a.svg'),false);
  assert.equal(C.validName('早安.gif'),true);
  assert.ok(!C.safeFolder('../a/b').includes('/'));
  const bytes=new Uint8Array([1,2,3,255]);
  assert.deepEqual(C.decode(C.encode(bytes)),bytes);
  const sha256=await C.sha(bytes);
  const pack={id,title:'pack',author:'',license:'own',totalBytes:4,stickers:[{position:0,name:'a.gif',mime:'image/gif',bytes:4,sha256}]};
  assert.equal(C.validManifest(pack),true);
  assert.equal(C.validManifest({...pack,totalBytes:5}),false);
  assert.equal(C.validManifest({...pack,stickers:[{...pack.stickers[0],name:'../a.gif'}]}),false);
});
test('network bridge uses only fixed service routes and rejects URL injection',async()=>{
  vm.runInThisContext(readFileSync(new URL('../../gchat-stickers/pack-network.js',import.meta.url),'utf8'));
  const original=globalThis.fetch;const calls=[];
  globalThis.fetch=async(url,init)=>{calls.push({url,init});return new Response(JSON.stringify({ok:true}));};
  try{
    await assert.rejects(GcsPackNetwork.run({op:'get',id:'https://evil.test/'}),/invalid_pack/);
    await assert.rejects(GcsPackNetwork.run({op:'create',token:'x'.repeat(64)}),/invalid_operation/);
    await assert.rejects(GcsPackNetwork.run({op:'get',id:id+'/../token'}),/invalid_pack/);
    await GcsPackNetwork.run({op:'get',id,url:'https://evil.test'});
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,'https://packs.example.com/api/packs/'+id);
    assert.equal(calls[0].init.credentials,'omit');
    assert.equal(calls[0].init.redirect,'error');
  }finally{globalThis.fetch=original;}
});
test('pack preview ownership distinguishes missing, cloud-collected, complete local and damaged local copies',async()=>{
  const data=new Uint8Array([1,2,3,4]), sha256=await C.sha(data);
  const pack={id,title:'Same title',stickers:[{name:'a.gif',bytes:4,sha256}]};
  const associated={id,status:'pending',files:{'a.gif':sha256}};
  const local={granted:true,packAssociations:[associated],handle:{getFileHandle:async()=>({getFile:async()=>new Blob([data])})}};
  const cloud={remote:true,packMeta:{id}};
  assert.equal(await C.packOwnership(pack,[]),'none');
  assert.equal(await C.packOwnership(pack,[{remote:true,packMeta:{id:'b'.repeat(32)},handle:{name:pack.title}}]),'none');
  assert.equal(await C.packOwnership(pack,[cloud]),'cloud');
  assert.equal(await C.packOwnership(pack,[local]),'local');
  assert.equal(await C.packOwnership(pack,[cloud,local]),'local');
  const damaged={...local,handle:{getFileHandle:async()=>({getFile:async()=>new Blob([new Uint8Array([1,2,3,5])])})}};
  assert.equal(await C.packOwnership(pack,[damaged]),'none');
  assert.equal(await C.packOwnership(pack,[damaged,cloud]),'cloud');
  assert.equal(await C.packOwnership(pack,[{...local,granted:false}]),'none');
  assert.equal(await C.packOwnership(pack,[{...local,handle:{getFileHandle:async()=>{throw new Error('missing');}}}]),'none');
});
