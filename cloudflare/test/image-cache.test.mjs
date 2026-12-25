import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';

const read=name=>readFileSync(new URL('../../gchat-stickers/'+name,import.meta.url),'utf8');
const origin='https://packs.example.com',id='a'.repeat(32);
const delay=()=>new Promise(resolve=>setImmediate(resolve));
async function until(check){
  for(let i=0;i<1000&&!check();i++)await delay();
  assert.ok(check(),'timed out waiting for images');
}

test('55 loaded cloud stickers survive switching categories and reuse their URLs',async()=>{
  const requests=[],revoked=[],stop=[];
  let next=0,observer;
  const data=new Uint8Array([1,2,3]);
  const ctx=vm.createContext({
    crypto:webcrypto,File,btoa,atob,
    URL:{createObjectURL:()=> 'blob:'+ (++next),revokeObjectURL:url=>revoked.push(url)},
    IntersectionObserver:class{
      constructor(fn){this.fn=fn;this.targets=new Set();observer=this;}
      observe(img){this.targets.add(img);}
      unobserve(img){this.targets.delete(img);}
      disconnect(){this.targets.clear();}
      show(){this.fn([...this.targets].map(target=>({target,isIntersecting:true}))); }
    },
    chrome:{runtime:{sendMessage(msg,done){requests.push(msg);done({ok:true,data:{data:btoa(String.fromCharCode(...data))}});}}}
  });
  for(const name of ['pack-core.js','pack-remote.js'])vm.runInContext(read(name),ctx);
  const lifecycle={call:fn=>new Promise(fn),onStop:fn=>stop.push(fn)};
  const library=ctx.GcsRemote.create(lifecycle);
  const sha256=await ctx.GcsPackCore.sha(data);
  const pack={id,title:'TGS5',stickers:Array.from({length:55},(_,position)=>({position,name:position+'.gif',mime:'image/gif',bytes:3,sha256}))};
  const items=library.folder(pack).items;
  const render=items=>items.map(it=>{
    const img={isConnected:true,removeAttribute(key){delete this[key];}};
    library.attach(img,it);return img;
  });
  const first=render(items);observer.show();
  await until(()=>first.every(img=>img.src));
  assert.equal(requests.length,55);
  const urls=first.map(img=>img.src);
  first.forEach(img=>img.isConnected=false);library.prune();
  const other=render(library.folder({...pack,id:'b'.repeat(32),stickers:pack.stickers.slice(0,5)}).items);
  observer.show();await until(()=>other.every(img=>img.src));
  other.forEach(img=>img.isConnected=false);library.prune();
  const second=render(items);
  assert.deepEqual(second.map(img=>img.src),urls);
  assert.equal(requests.length,60);
  assert.equal(revoked.length,0);
  stop.forEach(fn=>fn());
  assert.equal(new Set(revoked).size,60);
});

// Persistent IndexedDB adapter, retained between background worker VM instances.
// Requests complete asynchronously, matching the lifetime of IDB transactions.
function disk(){
  const stores=new Map(),paths=new Map();
  const db={
    createObjectStore(name,opts){stores.set(name,new Map());paths.set(name,opts?.keyPath);},
    transaction(){
      let pending=0,complete=false;
      const tx={abort(){complete=true;tx.onabort?.();},objectStore(name){
        const rows=stores.get(name);
        const req=fn=>{
          const r={};pending++;
          setImmediate(()=>{
            try{r.result=structuredClone(fn());r.onsuccess?.();}
            catch(error){r.error=error;r.onerror?.();}
            finally{pending--;setImmediate(()=>{if(!pending&&!complete){complete=true;tx.oncomplete?.();}});}
          });
          return r;
        };
        return {
          get:key=>req(()=>rows.get(key)),getAll:()=>req(()=>[...rows.values()]),
          put:(value,key)=>req(()=>{rows.set(key??value[paths.get(name)],structuredClone(value));}),
          delete:key=>req(()=>rows.delete(key))
        };
      }};
      return tx;
    }
  };
  return {stores,indexedDB:{open(){const r={result:db};setImmediate(()=>{if(!stores.size)r.onupgradeneeded?.();r.onsuccess?.();});return r;}}};
}
function worker(indexedDB,fetch){
  const ctx=vm.createContext({indexedDB,fetch,crypto:webcrypto,Blob,AbortSignal,btoa,atob,GcsPackOrigin:origin});
  for(const name of ['pack-core.js','pack-image-cache.js','pack-network.js'])vm.runInContext(read(name),ctx);
  return ctx;
}
test('disk cache deduplicates downloads, survives worker restart, and rejects corrupt data',async()=>{
  const {indexedDB,stores}=disk(), data=new Uint8Array([1,2,3]);
  let downloads=0;
  const fetch=async()=>{
    downloads++;
    return new Response(data,{headers:{'Content-Length':String(data.length)}});
  };
  let ctx=worker(indexedDB,fetch);
  const sha256=await ctx.GcsPackCore.sha(data);
  const msg={op:'image',id,position:0,bytes:data.length,sha256};
  const [a,b]=await Promise.all([ctx.GcsPackNetwork.run(msg),ctx.GcsPackNetwork.run(msg)]);
  assert.equal(a.data,b.data);assert.equal(downloads,1);
  assert.equal(stores.get('images').size,1);
  ctx=worker(indexedDB,fetch);
  assert.equal((await ctx.GcsPackNetwork.run(msg)).data,a.data);
  assert.equal(downloads,1);
  const images=stores.get('images'),key=[...images.keys()][0];
  images.set(key,new Blob([new Uint8Array([9,9,9])]));
  assert.equal((await ctx.GcsPackNetwork.run(msg)).data,a.data);
  assert.equal(downloads,2);
  await assert.rejects(ctx.GcsPackNetwork.run({...msg,sha256:'f'.repeat(64)}),/image_integrity_failed/);
  assert.equal(images.size,1);
});

test('disk unavailable falls back to verified network image',async()=>{
  const data=new Uint8Array([1,2,3]);
  const indexedDB={open(){throw new Error('storage unavailable');}};
  const ctx=worker(indexedDB,async()=>new Response(data,{headers:{'Content-Length':'3'}}));
  const result=await ctx.GcsPackNetwork.run({op:'image',id,position:0,bytes:3,sha256:await ctx.GcsPackCore.sha(data)});
  assert.equal(result.data,'AQID');
});

test('disk cache evicts the least recently used entry at its 1,500-item limit',async()=>{
  const {indexedDB,stores}=disk();
  const ctx=worker(indexedDB,async()=>{throw new Error('unexpected network');});
  const cache=ctx.GcsPackImageCache,data=new Uint8Array([1]);
  await cache.put('first',data);
  const entries=stores.get('entries'),images=stores.get('images');
  entries.set('first',{key:'first',bytes:1,accessed:0});
  for(let i=1;i<1500;i++){
    const key='item-'+i;entries.set(key,{key,bytes:1,accessed:i});images.set(key,new Blob([data]));
  }
  await cache.get('first'); // Recently touched; item-1 is now the oldest.
  await cache.put('new',data);
  assert.equal(entries.size,1500);
  assert.equal(images.size,1500);
  assert.equal(entries.has('item-1'),false);
  assert.equal(images.has('item-1'),false);
  assert.equal(entries.has('first'),true);
  assert.equal(entries.has('new'),true);
});
