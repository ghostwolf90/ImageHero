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

function localContext(indexedDB,events){
  let observer,next=0;
  const ctx=vm.createContext({
    indexedDB,crypto:webcrypto,Blob,File,btoa,atob,GcsPackOrigin:origin,GcsI18n:{t:k=>k==='local_library'?'我的貼圖':k},
    fetch(){throw new Error('local library must not access network');},
    chrome:{storage:{local:{async set(value){events.revisions.push(value);}}},runtime:{
      sendMessage(msg,done){
        events.messages.push({type:msg.type,op:msg.op});
        assert.equal(msg.type,'gcs-local-library','private imports must not call cloud endpoints or queue');
        Promise.resolve().then(()=>ctx.GcsLocalStore.handle(msg)).then(data=>done({ok:true,data}),error=>done({ok:false,error:error.message}));
      }
    }},
    URL:{createObjectURL:()=> 'blob:'+ (++next),revokeObjectURL(){}},
    IntersectionObserver:class{
      constructor(fn){this.fn=fn;this.targets=new Set();observer=this;}
      observe(img){this.targets.add(img);}
      unobserve(img){this.targets.delete(img);}
      disconnect(){this.targets.clear();}
      show(){this.fn([...this.targets].map(target=>({target,isIntersecting:true})));}
    }
  });
  for(const name of ['pack-core.js','local-library-bg.js','local-library.js','pack-remote.js','pack-sync-client.js'])vm.runInContext(read(name),ctx);
  const lifecycle={check:()=>true,call:fn=>new Promise(fn),onStop(){}};
  return {ctx,library:ctx.GcsLocalLibrary.create(lifecycle),remote:()=>ctx.GcsRemote.create(lifecycle),show:()=>observer.show()};
}

test('private local library adds, reads, deletes and restores images without touching cloud sync',async()=>{
  const {indexedDB}=disk(),events={messages:[],revisions:[]};
  let {ctx,library}=localContext(indexedDB,events);
  const empty=await library.load();
  assert.equal(empty.id,'builtin-local');assert.equal(empty.handle.name,'我的貼圖');assert.equal(empty.items.length,0);
  const file=new File([new Uint8Array([1,2,3])],'cat.gif',{type:'image/gif',lastModified:1234});
  const a=await library.add(file.name,file),b=await library.add('CAT.gif',file);
  assert.notEqual(a.id,b.id);assert.equal(b.name,'CAT (2).gif');
  const snapshot=await ctx.GcsLocalStore.handle({op:'list'});
  assert.equal(snapshot.entries.length,2);assert.equal(snapshot.associations.length,0);
  assert.ok(snapshot.entries.every(e=>e.data===undefined));
  const original=await file.arrayBuffer();
  // Recreate the service-worker context over the same persistent database.
  ({ctx,library}=localContext(indexedDB,events));
  const loaded=await library.load(),first=loaded.items.find(it=>it.name===a.name);
  assert.equal(first.builtin.id,a.id);
  const restored=await first.handle.getFile();
  assert.equal(restored.type,'image/gif');assert.equal(restored.lastModified,1234);
  assert.deepEqual(await restored.arrayBuffer(),original);
  await loaded.handle.removeEntry(a.name);
  await assert.rejects(first.handle.getFile(),/local_image_missing/);
  assert.equal((await library.load()).items.length,1);
  const undone=await library.add(a.name,restored);
  assert.notEqual(undone.id,a.id);
  assert.equal((await library.load()).items.length,2);
  assert.equal(events.revisions.length,4);
  assert.ok(events.messages.every(m=>m.type==='gcs-local-library'));
  // Deliberate publish markers can be written, but the marker alone does not upload.
  const current=await library.load(),hash=await ctx.GcsPackCore.sha(original);
  await ctx.GcsSyncClient.writeMarker(current.handle,{id,status:'published',stickers:[{name:undone.name,sha256:hash}]});
  const marked=await library.load();
  assert.equal(marked.packMeta.id,id);
  assert.equal(marked.items.find(it=>it.name===undone.name).packMeta.files[undone.name],hash);
});

test('private library rejects unsafe names, stale identifiers and oversized files',async()=>{
  const {indexedDB,stores}=disk(),events={messages:[],revisions:[]};
  const {ctx,library}=localContext(indexedDB,events);
  for(const name of ['../cat.gif','.hidden.gif','cat.exe','gif','cat\\dog.gif']){
    await assert.rejects(ctx.GcsLocalStore.handle({op:'add',name,data:'AQID'}),/local_invalid_image/);
  }
  await assert.rejects(ctx.GcsLocalStore.handle({op:'add',name:'cat.png',data:'!'}),/local_invalid_image/);
  await assert.rejects(library.add('big.png',{size:20*1024*1024+1}),/local_file_too_large/);
  const saved=await library.add('cat.png',new File(['x'],'cat.png'));
  await assert.rejects(ctx.GcsLocalStore.handle({op:'remove',id,name:saved.name}),/local_image_missing/);
  // Simulate a full local quota, without allocating large test images.
  stores.get('entries').set('full.png',{bytes:512*1024*1024,name:'full.png'});
  await assert.rejects(library.add('extra.png',new File(['x'],'extra.png')),/local_library_full/);
  assert.equal(stores.get('files').size,1);
});

test('private local stickers reuse loaded image URLs after category navigation',async()=>{
  const {indexedDB}=disk(),events={messages:[],revisions:[]};
  const {library,remote,show}=localContext(indexedDB,events);
  await library.add('cat.gif',new File(['x'],'cat.gif',{type:'image/gif'}));
  const cache=remote(),item=(await library.load()).items[0];
  const img=()=>({isConnected:true,removeAttribute(key){delete this[key];}});
  const first=img();cache.attach(first,item);show();
  await until(()=>first.src);
  first.isConnected=false;cache.prune();
  const second=img();cache.attach(second,(await library.load()).items[0]);
  assert.equal(second.src,first.src);
  assert.equal(events.messages.filter(m=>m.op==='get').length,1);
});

test('local upload opens the file picker during the click and routes selected files to private storage',()=>{
  const source=read('content.js'),manifest=JSON.parse(read('manifest.json'));
  assert.match(source,/if\s*\(act === 'upload'\)\s*\{\s*fileUp\.click\(\);\s*return;\s*\}/);
  assert.match(source,/addFiles\(fileUp\.files,undefined,true\)/);
  assert.match(source,/privateOnly\|\|!current/);
  assert.equal(manifest.version,'1.3.4');
});

test('built-in local category is visible only with stickers and falls back to other categories when empty',()=>{
  const source=read('content.js');
  const from=source.indexOf('  const visibleFolders =');
  const to=source.indexOf('  function showMsg(',from);
  assert.ok(from>=0&&to>from);
  const ctx=vm.createContext({folders:[],settings:{activeTab:'builtin-local'},telegramCategoryName:''});
  vm.runInContext(source.slice(from,to)+'\nthis.visible=visibleFolders;this.selectedFolder=activeFolder;',ctx);
  const local={id:'builtin-local',builtin:true,granted:true,items:[]};
  const cloud={id:'cloud-a',remote:true,granted:true,items:[{name:'cloud.png'}]};
  const external={id:'external',granted:false,items:[]};
  ctx.folders=[local,cloud,external];
  assert.equal(ctx.visible().includes(local),false);
  assert.equal(ctx.selectedFolder(),cloud);
  local.items.push({name:'mine.png'});
  assert.equal(ctx.visible()[0],local);
  assert.equal(ctx.selectedFolder(),local);
  local.items.length=0;
  assert.equal(ctx.visible().includes(local),false);
  assert.equal(ctx.selectedFolder(),cloud);
  assert.equal(ctx.visible().includes(external),true);
  ctx.folders=[local];
  assert.equal(ctx.visible().length,0);
  assert.equal(ctx.selectedFolder(),null);
  local.items.push({name:'restored.png'});
  assert.equal(ctx.selectedFolder(),local);
});

test('backup merge preserves conflicting files and reuses renamed entries on retry', async()=>{
  const {indexedDB}=disk();
  const {ctx,library}=localContext(indexedDB,{messages:[],revisions:[]});
  await library.add('cat.gif',new File(['old'],'cat.gif'));
  const blob=new Blob(['new']);
  const hash=await ctx.GcsPackCore.sha(await blob.arrayBuffer());
  const image={key:'f1/cat.gif',name:'cat.gif',blob,hash,group:{id:'restored-'+hash,name:'cats'}};
  for(let retry=0;retry<2;retry++){
    const names=await ctx.GcsLocalStore.merge([image]);
    assert.equal(names.get(image.key),'cat (2).gif');
    const folder=await library.load();
    assert.equal(folder.items.length,2);
    assert.equal(await (await folder.handle.getFileHandle('cat.gif')).getFile().then(f=>f.text()),'old');
    const imported=folder.items.find(it=>it.builtin.group);
    assert.equal(imported.builtin.group.name,'cats');
    assert.equal(await (await imported.handle.getFile()).text(),'new');
  }
});
