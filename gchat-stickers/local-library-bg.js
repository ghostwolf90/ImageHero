// Private, durable sticker library. No cloud endpoint, device registration or
// publishing queue is involved in any local-library operation.
globalThis.GcsLocalStore = (() => {
  const C=GcsPackCore, MAX_FILE=20*1024*1024, MAX_BYTES=512*1024*1024, MAX_ITEMS=2000;
  const MIME={png:'image/png',apng:'image/apng',gif:'image/gif',jpg:'image/jpeg',jpeg:'image/jpeg',jfif:'image/jpeg',webp:'image/webp',avif:'image/avif',bmp:'image/bmp',ico:'image/x-icon',svg:'image/svg+xml'};
  const mime=name=>typeof name==='string'&&Object.hasOwn(MIME,name.split('.').at(-1).toLowerCase())?MIME[name.split('.').at(-1).toLowerCase()]:'';
  const validName=name=>typeof name==='string'&&name.length<=180&&name.lastIndexOf('.')>0&&!name.startsWith('.')&&!/[/\\:*?"<>|\u0000-\u001f\u007f]/.test(name)&&!!name.trim()&&!!mime(name);
  const id=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('');
  const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  let opened;
  function database(){
    if(!opened)opened=new Promise((resolve,reject)=>{
      const r=indexedDB.open('imagehero-local-library-v1',1);
      r.onupgradeneeded=()=>{r.result.createObjectStore('entries',{keyPath:'name'});r.result.createObjectStore('files');r.result.createObjectStore('associations',{keyPath:'id'});};
      r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    }).catch(e=>{opened=null;throw e;});
    return opened;
  }
  async function transact(names,mode,fn){
    const db=await database(),tx=db.transaction(names,mode);
    const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||new Error('local_storage_failed'));});
    try{const result=await fn(tx);await done;return result;}
    catch(e){try{tx.abort();}catch{}await done.catch(()=>{});throw e;}
  }
  const notify=()=>chrome.storage.local.set({gcsLocalLibraryRevision:id()}).catch(()=>{});
  async function list(){
    return transact(['entries','associations'],'readonly',async tx=>({entries:await req(tx.objectStore('entries').getAll()),associations:await req(tx.objectStore('associations').getAll())}));
  }
  async function add(msg){
    if(!validName(msg.name)||typeof msg.data!=='string'||!msg.data.length)throw new Error('local_invalid_image');
    if(msg.data.length>Math.ceil(MAX_FILE/3)*4)throw new Error('local_file_too_large');
    let bytes;try{bytes=C.decode(msg.data);}catch{throw new Error('local_invalid_image');}
    if(!bytes.length)throw new Error('local_invalid_image');
    if(bytes.length>MAX_FILE)throw new Error('local_file_too_large');
    const type=mime(msg.name),blob=new Blob([bytes],{type});
    const saved=await transact(['entries','files'],'readwrite',async tx=>{
      const entries=tx.objectStore('entries'),files=tx.objectStore('files'),rows=await req(entries.getAll());
      if(rows.length>=MAX_ITEMS||rows.reduce((n,row)=>n+row.bytes,0)+blob.size>MAX_BYTES)throw new Error('local_library_full');
      // Never overwrite an existing sticker, including a file re-imported under the same name.
      const used=new Set(rows.map(row=>row.name.toLowerCase()));
      const dot=msg.name.lastIndexOf('.'),base=msg.name.slice(0,dot),ext=msg.name.slice(dot);
      let name=msg.name,n=2;
      while(used.has(name.toLowerCase())){const suffix=' ('+(n++)+')';name=base.slice(0,180-ext.length-suffix.length)+suffix+ext;}
      const entry={id:id(),name,type,bytes:blob.size,lastModified:Number.isSafeInteger(msg.lastModified)&&msg.lastModified>=0?msg.lastModified:Date.now()};
      await req(files.put(blob,entry.id));await req(entries.put(entry));return entry;
    });
    await notify();return saved;
  }
  async function get(msg){
    if(!validName(msg.name)||!C.idPattern.test(msg.id||''))throw new Error('local_invalid_image');
    const result=await transact(['entries','files'],'readonly',async tx=>{
      const entry=await req(tx.objectStore('entries').get(msg.name));
      if(!entry||entry.id!==msg.id)throw new Error('local_image_missing');
      const blob=await req(tx.objectStore('files').get(entry.id));
      if(!blob||blob.size!==entry.bytes)throw new Error('local_image_missing');
      return {entry,blob};
    });
    return {...result.entry,data:C.encode(new Uint8Array(await result.blob.arrayBuffer()))};
  }
  async function remove(msg){
    if(!validName(msg.name)||!C.idPattern.test(msg.id||''))throw new Error('local_invalid_image');
    await transact(['entries','files'],'readwrite',async tx=>{
      const entries=tx.objectStore('entries'),entry=await req(entries.get(msg.name));
      if(!entry||entry.id!==msg.id)throw new Error('local_image_missing');
      await req(tx.objectStore('files').delete(entry.id));await req(entries.delete(msg.name));
    });
    await notify();return {ok:true};
  }
  async function associate(meta){
    // Only invoked by the explicit publish flow after the user confirms rights;
    // saving the linkage itself cannot trigger network activity.
    if(!meta||meta.origin!==GcsPackOrigin||!C.idPattern.test(meta.id||'')||!['pending','complete'].includes(meta.status)||!meta.files||typeof meta.files!=='object'||Array.isArray(meta.files))throw new Error('invalid_pack');
    const pairs=Object.entries(meta.files);
    if(!pairs.length||pairs.length>C.MAX_COUNT||pairs.some(([name,hash])=>!C.validName(name)||!C.hashPattern.test(hash)))throw new Error('invalid_pack');
    const value={id:meta.id,origin:meta.origin,status:meta.status,createdAt:Date.now(),files:Object.fromEntries(pairs)};
    await transact(['associations'],'readwrite',async tx=>req(tx.objectStore('associations').put(value)));await notify();return {ok:true};
  }
  function handle(msg){
    switch(msg.op){
      case 'list':return list();
      case 'add':return add(msg);
      case 'get':return get(msg);
      case 'remove':return remove(msg);
      case 'associate':return associate(msg.meta);
      default:throw new Error('invalid_operation');
    }
  }
  // Only called from the extension page. Hash before opening the write
  // transaction, then check identities again inside it to handle concurrent edits.
  async function merge(images){
    const snapshot = await list();
    const hashes = new Map();
    for (const entry of snapshot.entries) {
      const blob = await readBlob(entry);
      hashes.set(entry.id, await C.sha(await blob.arrayBuffer()));
    }
    const names = await transact(['entries','files'],'readwrite',async tx=>{
      const entries = tx.objectStore('entries'), files = tx.objectStore('files');
      const rows = await req(entries.getAll());
      if (rows.length !== hashes.size || rows.some(row=>!hashes.has(row.id))) throw new Error('library_changed');
      const used = new Map(rows.map(row=>[row.name.toLowerCase(),row]));
      let total = rows.reduce((n,row)=>n+row.bytes,0);
      const result = new Map();
      for (const image of images) {
        const {name,blob,hash,group,key} = image;
        if (!validName(name) || !blob.size || blob.size > MAX_FILE) throw new Error('local_invalid_image');
        const dot = name.lastIndexOf('.'), ext = name.slice(dot);
        let candidate = name, n = 2;
        while (used.has(candidate.toLowerCase())) {
          const row = used.get(candidate.toLowerCase());
          if (hashes.get(row.id) === hash && row.group?.id === group?.id) {
            result.set(key,row.name);
            break;
          }
          const suffix = ' (' + n++ + ')';
          candidate = name.slice(0,Math.min(dot,180-ext.length-suffix.length)) + suffix + ext;
        }
        if (result.has(key)) continue;
        total += blob.size;
        if (used.size >= MAX_ITEMS || total > MAX_BYTES) throw new Error('local_library_full');
        const type = mime(name);
        const row = {id:id(),name:candidate,type,bytes:blob.size,lastModified:Date.now()};
        if (group) row.group = group;
        await req(files.put(blob.slice(0,blob.size,type),row.id));
        await req(entries.put(row));
        used.set(candidate.toLowerCase(),row);
        hashes.set(row.id,hash);
        result.set(key,candidate);
      }
      return result;
    });
    await notify();
    return names;
  }
  function readBlob(entry){
    return transact(['files'],'readonly',tx=>req(tx.objectStore('files').get(entry.id)));
  }
  return {handle,merge,readBlob,validName};
})();
