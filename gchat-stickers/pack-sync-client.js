// Only an explicitly approved snapshot is staged. No background scan of local folders.
globalThis.GcsSyncClient = (() => {
  const C=GcsPackCore;
  let pageLifecycle=null;
  function bindLifecycle(lifecycle){pageLifecycle=lifecycle;}
  async function call(op,value={}){
    if(pageLifecycle&&!pageLifecycle.check())throw new Error('extension_disabled');
    const res=await chrome.runtime.sendMessage({type:'gcs-pack-sync',op,...value});
    if(!res?.ok){
      const error=new Error(res?.error||'network_unavailable');
      if(error.message==='consent_required')pageLifecycle?.failure(error);
      throw error;
    }
    if(pageLifecycle&&!pageLifecycle.check())throw new Error('extension_disabled');
    return res.data;
  }
  async function enqueue({items,title,author='',license,rightsConfirmed,progress=()=>{}}){
    if(rightsConfirmed!==true)throw new Error('rights_required');
    const stickers=[];let total=0;
    if(!items.length||items.length>C.MAX_COUNT)throw new Error('pack_count_limit');
    for(const it of items){
      if(!C.validName(it.name))throw new Error('unsupported_filename: '+it.name);
      const file=await it.handle.getFile();
      if(!file.size||file.size>C.MAX_FILE)throw new Error('file_size_limit: '+it.name);
      total+=file.size;if(total>C.MAX_PACK)throw new Error('pack_too_large');
      stickers.push({name:it.name,mime:C.mime(it.name),bytes:file.size,sha256:await C.sha(await file.arrayBuffer())});
      progress(stickers.length,items.length,'hash');
    }
    const pack={title,author,license,rightsConfirmed:true,stickers};
    const job=await call('begin',{pack});
    if(job.status==='staging'){
      const missing=new Set(job.missing);
      for(let i=0;i<items.length;i++){
        const s=stickers[i];if(missing.has(s.sha256)){
          const bytes=new Uint8Array(await (await items[i].handle.getFile()).arrayBuffer());
          if(bytes.length!==s.bytes||await C.sha(bytes)!==s.sha256)throw new Error('file_changed: '+s.name);
          await call('stage',{id:job.id,hash:s.sha256,data:C.encode(bytes)});missing.delete(s.sha256);
        }
        progress(i+1,items.length,'stage');
      }
    }
    const result=await call('seal',{id:job.id});
    return {id:job.id,status:result.status,stickers};
  }
  async function writeMarker(handle,job){
    if(typeof handle.writePackMarker==='function')return handle.writePackMarker(job);
    const name='.imagehero-pack-'+job.id+'.json';
    const fh=await handle.getFileHandle(name,{create:true}), writer=await fh.createWritable();
    try{await writer.write(JSON.stringify({id:job.id,origin:GcsPackOrigin,status:job.status==='published'?'complete':'pending',createdAt:Date.now(),files:Object.fromEntries(job.stickers.map(s=>[s.name,s.sha256]))}));await writer.close();}
    catch(e){try{await writer.abort();}catch{}throw e;}
  }
  return {bindLifecycle,call,enqueue,writeMarker};
})();
