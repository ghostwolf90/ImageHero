// Only fixed operations on the configured service are accepted. Never fetch a URL supplied by a website.
globalThis.GcsPackNetwork = (() => {
  const C = GcsPackCore;
  const pending = new Map();
  async function image(url,sha256,size){
    const key=url+'/'+sha256+'/'+size;
    if(pending.has(key))return pending.get(key);
    const valid=async data=>data?.byteLength===size&&await C.sha(data)===sha256;
    const task=(async()=>{
      // The HTTP endpoint remains no-store; this is a bounded, verified local
      // copy, shared by all Chat tabs and preserved across worker restarts.
      const cached=await GcsPackImageCache.get(key).catch(()=>null);
      if(await valid(cached))return {data:C.encode(cached)};
      const response=await fetch(url,{credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000)});
      if(!response.ok){const error=await response.json().catch(()=>({}));throw new Error(error.error||'http_'+response.status);}
      const len=Number(response.headers.get('Content-Length'));
      if(len!==size)throw new Error('invalid_image');
      const data=new Uint8Array(await response.arrayBuffer());
      if(!await valid(data))throw new Error('image_integrity_failed');
      // Storage pressure/private mode must never prevent rendering a valid image.
      await GcsPackImageCache.put(key,data).catch(()=>{});
      return {data:C.encode(data)};
    })().finally(()=>pending.delete(key));
    pending.set(key,task);return task;
  }
  async function run(msg) {
    if (!GcsPackOrigin) throw new Error('not_configured');
    const { op,id,position,token } = msg;
    // Publication now flows exclusively through the durable sync queue. The
    // content bridge can only read public packs or revoke an owned pack.
    if(!['get','image','delete'].includes(op))throw new Error('invalid_operation');
    if(typeof id!=='string'||!C.idPattern.test(id))throw new Error('invalid_pack');
    let url=GcsPackOrigin+'/api/packs/'+id, method='GET', headers={};
    if(op==='image'){
      if(!Number.isInteger(position)||position<0||position>=C.MAX_COUNT)throw new Error('invalid_position');
      if(typeof msg.sha256!=='string'||!C.hashPattern.test(msg.sha256)||!Number.isInteger(msg.bytes)||msg.bytes<=0||msg.bytes>C.MAX_FILE)throw new Error('invalid_image');
      return image(url+'/stickers/'+position,msg.sha256,msg.bytes);
    }else if(op==='delete'){
      if(typeof token!=='string'||!/^[^\s]{16,256}$/.test(token))throw new Error('invalid_token');
      headers.Authorization='Bearer '+token;method='DELETE';
    }
    const response = await fetch(url,{method,headers,credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000)});
    if (!response.ok) { const error = await response.json().catch(()=>({})); throw new Error(error.error || 'http_'+response.status); }
    return response.json();
  }
  return {run};
})();
