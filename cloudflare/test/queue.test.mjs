import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import { webcrypto } from 'node:crypto';

// Small persistent IndexedDB/Chrome adapter. The worker realm is recreated in
// the test, but the object stores and Chrome storage survive as in a restart.
function environment(){
  const stores=new Map(), meta=new Map(), local={}, events={};
  function event(name){return events[name]??={addListener(fn){this.fn=fn;}};}
  const match=(key,range)=>range?.bound?key[0]===range.lower[0]&&key[1]>=range.lower[1]&&key[1]<=range.upper[1]:JSON.stringify(key)===JSON.stringify(range);
  const db={
    createObjectStore(name,opts){stores.set(name,new Map());meta.set(name,opts?.keyPath);},
    transaction(){
      let completed=false, pending=0;
      const t={abort(){completed=true;t.onabort?.();},objectStore(name){
        const rows=stores.get(name), path=meta.get(name);
        function req(fn){
          const r={};pending++;
          setImmediate(()=>{try{r.result=structuredClone(fn());r.onsuccess?.();}catch(e){r.error=e;r.onerror?.();}finally{pending--;setImmediate(()=>{if(!pending&&!completed){completed=true;t.oncomplete?.();}});}});
          return r;
        }
        return {
          get:key=>req(()=>rows.get(JSON.stringify(key))?.value),
          getAll:()=>req(()=>Array.from(rows.values(),r=>r.value)),
          getAllKeys:(range)=>req(()=>Array.from(rows.values(),r=>r.key).filter(k=>!range||match(k,range))),
          put:(value,key)=>req(()=>{key??=Array.isArray(path)?path.map(p=>value[p]):value[path];rows.set(JSON.stringify(key),{key:structuredClone(key),value:structuredClone(value)});return key;}),
          delete:key=>req(()=>{for(const [k,row] of rows)if(match(row.key,key))rows.delete(k);})
        };
      }};
      return t;
    }
  };
  const indexedDB={open(){const r={result:db};setImmediate(()=>{if(!stores.size)r.onupgradeneeded?.();r.onsuccess?.();});return r;}};
  const chrome={alarms:{create:async()=>{},clear:async()=>{},onAlarm:event('alarm')},runtime:{onStartup:event('startup'),onInstalled:event('installed')},
    storage:{local:{get:async key=>({[key]:local[key]}),set:async value=>Object.assign(local,structuredClone(value))},onChanged:event('change')}};
  return {stores,local,indexedDB,chrome};
}
const read=name=>fs.readFileSync(new URL('../../gchat-stickers/'+name,import.meta.url),'utf8');
test('background queue recovers a lost upload response after worker restart and cloud collection saves only metadata',async()=>{
  const env=environment(), origin='https://stickers.example';
  const uploaded=new Set(), puts=[], packs=new Map();
  let lose=true, loseEnrollment=true;const enrollTokens=[];
  const fetch=async(url,opts)=>{
    const path=new URL(url).pathname;
    const json=(value,status=200)=>new Response(JSON.stringify(value),{status});
    if(path==='/api/sync/device/auto') {
      assert.equal(opts.headers.Authorization,undefined);
      enrollTokens.push(JSON.parse(opts.body).deviceToken);
      if(loseEnrollment){loseEnrollment=false;throw new Error('lost enrollment response');}
      return json({ok:true});
    }
    if(path==='/api/sync/prepare'){
      const b=JSON.parse(opts.body);packs.set(b.id,b.pack);
      return json({id:b.id,missing:[...new Set(b.pack.stickers.map(s=>s.sha256))].filter(h=>!uploaded.has(h))});
    }
    const parts=path.split('/'), id=parts[4], pack=packs.get(id);
    if(parts[5]==='objects'){
      puts.push(parts[6]);uploaded.add(parts[6]);
      if(lose){lose=false;throw new Error('lost response');}
      return json({ok:true});
    }
    function manifest(p,id){return {...p,id,totalBytes:p.stickers.reduce((n,s)=>n+s.bytes,0),stickers:p.stickers.map((s,position)=>({...s,position}))};}
    if(parts[5]==='finalize')return json(manifest(pack,id));
    if(path.startsWith('/api/packs/'))return json(manifest(packs.get(parts[3]),parts[3]));
    throw new Error('unexpected path '+path);
  };
  const start=()=>{
    const ctx=vm.createContext({chrome:env.chrome,indexedDB:env.indexedDB,IDBKeyRange:{bound:(lower,upper)=>({bound:true,lower,upper})},crypto:webcrypto,fetch,Blob,Uint8Array,TextEncoder,AbortSignal,URL,btoa,atob,console,GcsPackOrigin:origin,GcsTerms:{hasConsent:async()=>true}});
    for(const f of ['pack-core.js','pack-sync-bg.js'])vm.runInContext(read(f),ctx,{filename:f});
    return ctx;
  };
  let ctx=start(), sync=ctx.GcsSync;
  const bytes=[new Uint8Array([1,2,3]),new Uint8Array([4,5,6])];
  const stickers=await Promise.all(bytes.map(async(b,i)=>({name:i+'.png',mime:'image/png',bytes:b.length,sha256:await ctx.GcsPackCore.sha(b)})));
  const pack={title:'Test',author:'Test',license:'Test permission',rightsConfirmed:true,stickers};
  const job=await sync.handle({op:'begin',pack});
  for(let i=0;i<bytes.length;i++)await sync.handle({op:'stage',id:job.id,hash:stickers[i].sha256,data:ctx.GcsPackCore.encode(bytes[i])});
  assert.equal(enrollTokens.length,0); // Nothing sent before explicit seal.
  await sync.handle({op:'seal',id:job.id});
  await sync.kick();
  assert.equal((await sync.handle({op:'jobs'}))[0].status,'retry');
  assert.equal(puts.length,0);
  assert.equal(enrollTokens.length,1);
  ctx=start();sync=ctx.GcsSync;
  await sync.handle({op:'retry',id:job.id});
  await sync.kick();
  assert.equal(enrollTokens.length,2);
  assert.equal(enrollTokens[0],enrollTokens[1]);
  assert.equal((await sync.handle({op:'jobs'}))[0].status,'retry');
  assert.equal(env.stores.get('files').size,2);
  assert.equal(puts.length,1);
  // New service worker instance, same durable state. Retry must ask server
  // which objects are missing instead of blindly replaying the first PUT.
  ctx=start();sync=ctx.GcsSync;
  await sync.handle({op:'retry',id:job.id});
  await sync.kick();
  assert.equal((await sync.handle({op:'jobs'}))[0].status,'published');
  assert.equal(puts.length,2);
  assert.equal(new Set(puts).size,2);
  assert.equal(env.stores.get('files').size,0);
  const duplicate=await sync.handle({op:'begin',pack});
  assert.equal(duplicate.id,job.id);
  assert.equal(duplicate.status,'published');
  await sync.handle({op:'collection-add',id:job.id});
  ctx=start();sync=ctx.GcsSync;
  const list=await sync.handle({op:'collection-list'});
  assert.equal(list.length,1);
  assert.equal(list[0].id,job.id);
  assert.equal(env.stores.get('files').size,0);
  assert.equal(puts.length,2);
  assert.equal(enrollTokens.length,2);
});
