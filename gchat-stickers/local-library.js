// Content-side adapter for the private extension-origin library. Metadata is
// indexed first; image bytes are read from local storage only on demand.
globalThis.GcsLocalLibrary = (() => {
  const ID='builtin-local', MAX_FILE=20*1024*1024, C=GcsPackCore;
  function create(lifecycle){
    async function call(op,params={}){
      if(!lifecycle.check())throw new Error('extension_disabled');
      const result=await lifecycle.call(done=>chrome.runtime.sendMessage({type:'gcs-local-library',op,...params},done));
      if(!result?.ok)throw new Error(result?.error||'local_storage_failed');
      return result.data;
    }
    async function getFile(entry){
      const stored=await call('get',{name:entry.name,id:entry.id});
      if(stored.id!==entry.id||typeof stored.data!=='string'||stored.data.length>Math.ceil(MAX_FILE/3)*4)throw new Error('local_image_missing');
      const bytes=C.decode(stored.data);
      if(bytes.length!==entry.bytes)throw new Error('local_image_missing');
      return new File([bytes],entry.name,{type:entry.type,lastModified:entry.lastModified});
    }
    async function add(name,file){
      if(!file.size||file.size>MAX_FILE)throw new Error(file.size?'local_file_too_large':'local_invalid_image');
      const dot=name.lastIndexOf('.'),ext=name.slice(dot),base=name.slice(0,dot).replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g,'_').replace(/^[. ]+|[. ]+$/g,'')||'sticker';
      const safeName=base.slice(0,180-ext.length)+ext;
      return call('add',{name:safeName,data:C.encode(new Uint8Array(await file.arrayBuffer())),lastModified:file.lastModified||Date.now()});
    }
    function folder(snapshot={entries:[],associations:[]}){
      const metas=(snapshot.associations||[]).filter(m=>m.origin===GcsPackOrigin&&C.idPattern.test(m.id)).sort((a,b)=>a.createdAt-b.createdAt);
      const entries=new Map((snapshot.entries||[]).map(entry=>[entry.name,entry]));
      const fileHandle=entry=>({getFile:()=>getFile(entry)});
      const handle={name:GcsI18n.t('local_library'),
        getFileHandle:async name=>{const entry=entries.get(name);if(!entry)throw new Error('local_image_missing');return fileHandle(entry);},
        removeEntry:async name=>{const entry=entries.get(name);if(!entry)throw new Error('local_image_missing');return call('remove',{id:entry.id,name});},
        writePackMarker:async job=>call('associate',{meta:{id:job.id,origin:GcsPackOrigin,status:job.status==='published'?'complete':'pending',files:Object.fromEntries(job.stickers.map(s=>[s.name,s.sha256]))}})
      };
      return {id:ID,builtin:true,granted:true,error:false,handle,packMeta:metas.at(-1)||null,packAssociations:metas,
        items:[...entries.values()].sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true})).map(entry=>({fid:ID,name:entry.name,builtin:entry,handle:fileHandle(entry),packMeta:metas.slice().reverse().find(m=>Object.hasOwn(m.files,entry.name))||null}))};
    }
    async function load(){return folder(await call('list'));}
    return {add,load,folder};
  }
  return {create,ID,MAX_FILE};
})();
