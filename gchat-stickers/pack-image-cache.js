// Optional, extension-origin disk cache. Keep metadata separate from image blobs
// so eviction never needs to read every image into memory.
globalThis.GcsPackImageCache = (() => {
  const MAX_BYTES = 256 * 1024 * 1024, MAX_ENTRIES = 1500;
  let opened;
  const request = r => new Promise((resolve,reject) => {
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
  function database(){
    if(!opened){
      opened=new Promise((resolve,reject)=>{
        const r=indexedDB.open('imagehero-image-cache-v1',1);
        r.onupgradeneeded=()=>{
          r.result.createObjectStore('images');
          r.result.createObjectStore('entries',{keyPath:'key'});
        };
        r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
      }).catch(error=>{opened=null;throw error;});
    }
    return opened;
  }
  async function transact(fn){
    const db=await database(),tx=db.transaction(['images','entries'],'readwrite');
    const done=new Promise((resolve,reject)=>{
      tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||new Error('cache_aborted'));
    });
    try{
      const result=await fn(tx.objectStore('images'),tx.objectStore('entries'));
      await done;return result;
    }catch(error){
      try{tx.abort();}catch{}
      await done.catch(()=>{});throw error;
    }
  }
  async function get(key){
    const blob=await transact(async(images,entries)=>{
      const entry=await request(entries.get(key));
      if(!entry)return null;
      const blob=await request(images.get(key));
      if(!blob||blob.size!==entry.bytes){
        await request(images.delete(key));await request(entries.delete(key));return null;
      }
      await request(entries.put({...entry,accessed:Date.now()}));
      return blob;
    });
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  }
  async function put(key,data){
    if(data.byteLength>MAX_BYTES)return;
    await transact(async(images,entries)=>{
      const rows=(await request(entries.getAll())).filter(row=>row.key!==key)
        .sort((a,b)=>a.accessed-b.accessed);
      let bytes=rows.reduce((sum,row)=>sum+row.bytes,0)+data.byteLength, count=rows.length+1;
      for(const row of rows){
        if(bytes<=MAX_BYTES&&count<=MAX_ENTRIES)break;
        await request(images.delete(row.key));await request(entries.delete(row.key));
        bytes-=row.bytes;count--;
      }
      await request(images.put(new Blob([data]),key));
      await request(entries.put({key,bytes:data.byteLength,accessed:Date.now()}));
    });
  }
  return {get,put};
})();
