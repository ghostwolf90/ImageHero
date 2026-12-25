// Shared page cache for cloud categories, recent stickers, hover and pack preview.
// The background also keeps a bounded disk cache; evicting memory never forces
// a network request while the image is still on disk.
globalThis.GcsRemote = (() => {
  const C=GcsPackCore;
  function create(lifecycle){
    const cache=new Map(),pending=new Map(),waiting=new Map(),queue=[],bindings=new Map();
    let bytes=0,running=0,closed=false;
    // Enough for a complete maximum-size pack (200 images / 100 MiB).
    const LIMIT=128*1024*1024, COUNT=400;
    const key=(id,s)=>id+'/'+s.position+'/'+s.sha256+'/'+s.bytes;
    const versions=new WeakMap();
    function release(v){
      if(!v.cached&&!v.refs&&v.url){URL.revokeObjectURL(v.url);v.url=null;}
    }
    function unbind(img){
      const v=bindings.get(img);
      if(v){bindings.delete(img);v.refs--;release(v);}
    }
    function bind(img,v){
      if(bindings.get(img)!==v){
        unbind(img);
        v.refs++;bindings.set(img,v);
      }
      if(!v.url)v.url=URL.createObjectURL(v.file);
      if(img.src!==v.url)img.src=v.url;
    }
    function hit(k){
      const v=cache.get(k);
      if(v){cache.delete(k);cache.set(k,v);}
      return v;
    }
    function evict(){
      while(cache.size>COUNT||bytes>LIMIT){
        const [k,v]=cache.entries().next().value;
        cache.delete(k);bytes-=v.file.size;v.cached=false;release(v);
      }
    }
    const itemKey=it=>it.builtin?'local/'+it.builtin.id:key(it.remote.pack.id,it.remote.sticker);
    async function loadCached(k,readFile){
      if(closed)throw new Error('extension_disabled');
      const cached=hit(k);
      if(cached)return cached;
      if(pending.has(k))return pending.get(k);
      const p=(async()=>{
        const file=await readFile();
        if(closed)throw new Error('extension_disabled');
        const v={file,url:null,refs:0,cached:true};
        cache.set(k,v);bytes+=file.size;evict();return v;
      })().finally(()=>pending.delete(k));
      pending.set(k,p);return p;
    }
    function load(pack,s){
      return loadCached(key(pack.id,s),async()=>{
        const result=await lifecycle.call(done=>chrome.runtime.sendMessage({
          type:'gcs-pack',op:'image',id:pack.id,position:s.position,sha256:s.sha256,bytes:s.bytes
        },done));
        if(!result?.ok)throw new Error(result?.error||'network_unavailable');
        const data=C.decode(result.data.data);
        if(data.byteLength!==s.bytes||await C.sha(data)!==s.sha256)throw new Error('image_integrity_failed');
        if(closed)throw new Error('extension_disabled');
        const file=new File([data],s.name,{type:s.mime,lastModified:pack.publishedAt||0});
        return file;
      });
    }
    const loadItem=it=>it.builtin?loadCached(itemKey(it),()=>it.handle.getFile()):load(it.remote.pack,it.remote.sticker);
    function drain(){
      while(!closed&&running<3&&queue.length){
        const {img,it,version}=queue.shift();
        if(versions.get(img)!==version||!img.isConnected)continue;
        running++;
        loadItem(it).then(v=>{
          if(!closed&&versions.get(img)===version&&img.isConnected)bind(img,v);
        }).catch(()=>{if(versions.get(img)===version)img.alt='⚠';})
          .finally(()=>{running--;drain();});
      }
    }
    const observer=new IntersectionObserver(entries=>{
      for(const e of entries){
        if(!e.isIntersecting)continue;
        const v=waiting.get(e.target);waiting.delete(e.target);observer.unobserve(e.target);
        if(v)queue.push({img:e.target,...v});
      }
      drain();
    },{rootMargin:'80px'});
    function attach(img,it,immediate=false){
      const version={};versions.set(img,version);waiting.delete(img);observer.unobserve(img);
      if(!it.remote&&!it.builtin){unbind(img);img.src=it.url;return;}
      const v=hit(itemKey(it));
      if(v){bind(img,v);return;}
      unbind(img);img.removeAttribute('src');img.alt='';
      if(immediate){queue.unshift({img,it,version});drain();return;}
      waiting.set(img,{it,version});observer.observe(img);
    }
    function prune(){
      for(const img of waiting.keys())if(!img.isConnected){waiting.delete(img);observer.unobserve(img);}
      for(const img of bindings.keys())if(!img.isConnected)unbind(img);
      for(let i=queue.length-1;i>=0;i--)if(!queue[i].img.isConnected)queue.splice(i,1);
    }
    function folder(pack){
      const fid='cloud-'+pack.id, meta={id:pack.id,status:'complete',files:Object.fromEntries(pack.stickers.map(s=>[s.name,s.sha256]))};
      return {id:fid,handle:{name:pack.title},remote:true,packMeta:meta,granted:true,error:false,items:pack.stickers.map(s=>({
        fid,name:s.name,packMeta:meta,remote:{pack,sticker:s},handle:{getFile:async()=>(await load(pack,s)).file}
      }))};
    }
    lifecycle.onStop(()=>{
      closed=true;observer.disconnect();waiting.clear();queue.length=0;
      for(const v of cache.values())v.cached=false;
      for(const img of bindings.keys())unbind(img);
      for(const v of cache.values())release(v);
      cache.clear();bytes=0;
    });
    return {attach,folder,prune};
  }
  return {create};
})();
