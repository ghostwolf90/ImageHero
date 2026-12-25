// Extension-origin IndexedDB: durable queue, device credentials, and cloud manifests.
// Image blobs are staged temporarily and removed when publishing completes.
globalThis.GcsSync = (() => {
  const C=GcsPackCore, ALARM='gcs-pack-sync', DB='imagehero-sync-v1';
  const rand=n=>Array.from(crypto.getRandomValues(new Uint8Array(n)),b=>b.toString(16).padStart(2,'0')).join('');
  let opened, running;
  const request=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  function database(){
    if(!opened)opened=new Promise((resolve,reject)=>{
      const r=indexedDB.open(DB,1);
      r.onupgradeneeded=()=>{const db=r.result;db.createObjectStore('jobs',{keyPath:'id'});db.createObjectStore('files',{keyPath:['id','sha256']});db.createObjectStore('settings');db.createObjectStore('collection',{keyPath:'id'});};
      r.onsuccess=()=>resolve(r.result);r.onerror=()=>{opened=null;reject(r.error);};
    });
    return opened;
  }
  async function tx(names,mode,fn){
    const db=await database(), t=db.transaction(names,mode);
    const done=new Promise((res,rej)=>{t.oncomplete=res;t.onabort=()=>rej(t.error||new Error('storage_aborted'));t.onerror=()=>{};});
    try{const value=await fn(t);await done;return value;}catch(e){try{t.abort();}catch{}await done.catch(()=>{});throw e;}
  }
  const get=(store,key)=>tx([store],'readonly',t=>request(t.objectStore(store).get(key)));
  const all=store=>tx([store],'readonly',t=>request(t.objectStore(store).getAll()));
  const set=(store,value,key)=>tx([store],'readwrite',t=>request(key===undefined?t.objectStore(store).put(value):t.objectStore(store).put(value,key)));
  const del=(store,key)=>tx([store],'readwrite',t=>request(t.objectStore(store).delete(key)));
  const fileRange=id=>IDBKeyRange.bound([id,''],[id,'\uffff']);
  async function clearFiles(id){await tx(['files'],'readwrite',t=>request(t.objectStore('files').delete(fileRange(id))));}
  async function api(path,method='GET',token,body){
    if(!GcsPackOrigin)throw new Error('not_configured');
    const headers={};if(token)headers.Authorization='Bearer '+token;
    if(body!==undefined){if(body instanceof Blob){headers['Content-Type']='application/octet-stream';}else{headers['Content-Type']='application/json';body=JSON.stringify(body);}}
    const res=await fetch(GcsPackOrigin+path,{method,headers,body,credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000)});
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw Object.assign(new Error(data.error||'http_'+res.status),{status:res.status,retryAfter:Number(res.headers.get('Retry-After'))||0});
    return data;
  }
  const jobState=j=>({id:j.id,title:j.pack.title,status:j.status,done:j.done||0,total:new Set(j.pack.stickers.map(s=>s.sha256)).size,prepared:!!j.prepared,error:j.error||'',nextAt:j.nextAt||0,origin:j.origin});
  async function state(j){
    await set('jobs',j);
    await chrome.storage.local.set({['gcsSyncState_'+j.id]:jobState(j)});
  }
  async function getDevice(){const d=await get('settings','device');return d?.origin===GcsPackOrigin&&d.active?d:null;}
  // Automatically register only once an approved job reaches the upload queue.
  // Persist the random credential before the request so a lost response replays
  // the same enrollment. Never store or send the operator's publication secret.
  async function ensureDevice(){
    const active=await getDevice();if(active)return active;
    const existing=await get('settings','device');
    const credential=existing?.origin===GcsPackOrigin&&C.hashPattern.test(existing.token||'')?existing.token:rand(32);
    const d={origin:GcsPackOrigin,token:credential,active:false};
    await set('settings',d,'device');
    await api('/api/sync/device/auto','POST',undefined,{deviceToken:credential});
    d.active=true;await set('settings',d,'device');return d;
  }
  function cleanPack(value){
    if(!value||value.rightsConfirmed!==true)throw new Error('rights_required');
    const pack={title:value.title,author:value.author||'',license:value.license,rightsConfirmed:true,stickers:value.stickers};
    if(!Array.isArray(pack.stickers)||!pack.title?.trim()||!pack.license?.trim())throw new Error('invalid_pack');
    const total=pack.stickers.reduce((n,s)=>n+(s?.bytes||0),0);
    if(!C.validManifest({...pack,id:'a'.repeat(32),totalBytes:total,stickers:pack.stickers.map((s,position)=>({...s,position}))}))throw new Error('invalid_pack');
    return pack;
  }
  // Store an immutable descriptor first, then individual verified Blob records.
  // Staging is separate from publication; no network access until seal.
  let mutating=Promise.resolve();
  const serialize=fn=>{const p=mutating.then(fn,fn);mutating=p.catch(()=>{});return p;};
  async function begin(value){
    const pack=cleanPack(value), fingerprint=await C.sha(new TextEncoder().encode(JSON.stringify(pack)));
    let existing=(await all('jobs')).find(j=>j.origin===GcsPackOrigin&&j.fingerprint===fingerprint&&!['cancelled','cancelling'].includes(j.status));
    if(existing&&existing.status==='published'&&(await chrome.storage.local.get('gcsPackRevoked_'+existing.id))['gcsPackRevoked_'+existing.id]){existing.status='cancelled';await state(existing);existing=null;}
    if(existing){
      const present=existing.status==='staging'?await tx(['files'],'readonly',t=>request(t.objectStore('files').getAllKeys(fileRange(existing.id)))):[];
      return {...jobState(existing),missing:existing.status==='staging'?[...new Set(pack.stickers.map(s=>s.sha256))].filter(hash=>!present.some(k=>k[1]===hash)):[]};
    }
    const stagingBytes=(await all('jobs')).filter(j=>!['published','cancelled'].includes(j.status)).reduce((n,j)=>n+j.pack.stickers.reduce((a,s)=>a+s.bytes,0),0);
    const incoming=pack.stickers.reduce((n,s)=>n+s.bytes,0);
    if(stagingBytes+incoming>256*1024*1024)throw new Error('local_queue_quota');
    const j={id:rand(16),ownerToken:rand(32),origin:GcsPackOrigin,pack,fingerprint,status:'staging',createdAt:Date.now(),done:0,attempts:0,nextAt:0};
    await state(j);return {...jobState(j),missing:[...new Set(pack.stickers.map(s=>s.sha256))]};
  }
  async function stage(msg){
    const j=await get('jobs',msg.id);
    if(!j||j.status!=='staging'||j.origin!==GcsPackOrigin)throw new Error('invalid_job');
    const s=j.pack.stickers.find(s=>s.sha256===msg.hash);
    if(!s||typeof msg.data!=='string'||msg.data.length>Math.ceil(C.MAX_FILE/3)*4)throw new Error('invalid_image');
    const data=C.decode(msg.data);
    if(data.byteLength!==s.bytes||await C.sha(data)!==s.sha256)throw new Error('image_integrity_failed');
    await set('files',{id:j.id,sha256:s.sha256,blob:new Blob([data],{type:s.mime})});
    return {ok:true};
  }
  async function seal(id){
    const j=await get('jobs',id);if(!j||j.origin!==GcsPackOrigin)throw new Error('invalid_job');
    if(j.status==='staging'){
      const keys=await tx(['files'],'readonly',t=>request(t.objectStore('files').getAllKeys(fileRange(id))));
      if(j.pack.stickers.some(s=>!keys.some(k=>k[1]===s.sha256)))throw new Error('staging_incomplete');
      j.status='queued';await state(j);
    }
    await chrome.alarms.create(ALARM,{periodInMinutes:0.5});
    kick();return jobState(j);
  }
  async function finish(j,pack){
    if(!C.validManifest(pack)||pack.id!==j.id||pack.stickers.length!==j.pack.stickers.length||pack.stickers.some((s,i)=>s.sha256!==j.pack.stickers[i].sha256||s.name!==j.pack.stickers[i].name||s.bytes!==j.pack.stickers[i].bytes||s.mime!==j.pack.stickers[i].mime))throw new Error('invalid_manifest');
    await chrome.storage.local.set({['gcsPackOwner_'+j.id]:{origin:GcsPackOrigin,token:j.ownerToken,title:j.pack.title}});
    j.status='published';j.prepared=true;j.done=new Set(j.pack.stickers.map(s=>s.sha256)).size;j.error='';j.nextAt=0;
    await state(j);await clearFiles(j.id);
  }
  const retryable=e=>!e.status||[408,429,500,502,503,504].includes(e.status)||['asset_unavailable','incomplete_pack'].includes(e.message);
  async function processJob(j,confirmed){
    if(j.status==='cancelling'){
      try{await api('/api/packs/'+j.id,'DELETE',j.ownerToken);}catch(e){if(e.status!==404)throw e;}
      await clearFiles(j.id);j.status='cancelled';j.error='';j.nextAt=0;await state(j);return;
    }
    const d=await ensureDevice();
    // Server's missing list is authoritative; interrupted requests can safely be replayed.
    if(!confirmed.has(j.id)||!Array.isArray(j.missing)){
      const prep=await api('/api/sync/prepare','POST',d.token,{id:j.id,ownerToken:j.ownerToken,pack:j.pack});
      if(prep.id!==j.id||!Array.isArray(prep.missing)||prep.missing.some(h=>!j.pack.stickers.some(s=>s.sha256===h)))throw new Error('invalid_sync_response');
      j.prepared=true;j.status='uploading';j.missing=prep.missing;j.done=new Set(j.pack.stickers.map(s=>s.sha256)).size-j.missing.length;j.error='';await state(j);confirmed.add(j.id);
    }
    if(!j.missing.length){
      const pack=await api('/api/sync/packs/'+j.id+'/finalize','POST',j.ownerToken);await finish(j,pack);return;
    }
    // One remote object per durable step. Alarms and startup resume automatically.
    const hash=j.missing[0], row=await get('files',[j.id,hash]);
    if(!row?.blob)throw Object.assign(new Error('local_blob_missing'),{status:400});
    await api('/api/sync/packs/'+j.id+'/objects/'+hash,'PUT',j.ownerToken,row.blob);
    j.missing.shift();j.done++;j.attempts=0;j.nextAt=0;await state(j);
  }
  async function sweep(){
    if(!(await GcsTerms.hasConsent()))return;
    // Recover if the worker was terminated after committing terminal state but before clearing blobs.
    // v1.2 jobs waiting for manual invitation now resume without user interaction.
    for(const j of await all('jobs'))if(j.origin===GcsPackOrigin&&j.status==='auth_required'){j.status='queued';j.nextAt=0;j.error='';await state(j);}
    const staged=await tx(['files'],'readonly',t=>request(t.objectStore('files').getAllKeys()));
    const terminal=new Set((await all('jobs')).filter(j=>['published','cancelled'].includes(j.status)).map(j=>j.id));
    for(const id of new Set(staged.map(k=>k[0]).filter(id=>terminal.has(id))))await clearFiles(id);
    if((await all('jobs')).some(j=>['queued','uploading','retry','cancelling'].includes(j.status)))await chrome.alarms.create(ALARM,{periodInMinutes:0.5});
    const deadline=Date.now()+18000, confirmed=new Set();
    // Bound work per wake; do not attempt an indefinite service-worker keepalive.
    for(let step=0;step<8&&Date.now()<deadline;step++){
      const jobs=await all('jobs');
      const j=jobs.filter(j=>j.origin===GcsPackOrigin&&['queued','uploading','retry','cancelling'].includes(j.status)&&(!j.nextAt||j.nextAt<=Date.now())).sort((a,b)=>a.createdAt-b.createdAt)[0];
      if(!j)break;
      try{await processJob(j,confirmed);}
      catch(e){
        confirmed.delete(j.id);
        j.error=String(e.message||e);j.attempts=(j.attempts||0)+1;
        if(j.status==='cancelling'){j.nextAt=Date.now()+Math.min(300000,1000*2**Math.min(j.attempts,8));}
        else if(e.message==='device_required'){
          // An unused device may expire on the server; recover the same credential.
          const d=await getDevice();if(d){d.active=false;await set('settings',d,'device');}
          j.status='retry';j.nextAt=Date.now()+Math.min(300000,1000*2**Math.min(j.attempts,8));
        }
        else if(retryable(e)){
          j.status='retry';
          const delay=/quota_reached$/.test(e.message)?3600000:Math.min(300000,1000*2**Math.min(j.attempts,8));
          j.nextAt=Date.now()+Math.max(delay,Math.min(86400000,(e.retryAfter||0)*1000));
        }
        else {j.status='failed';j.nextAt=0;}
        await state(j);
      }
    }
    const remains=(await all('jobs')).some(j=>['queued','uploading','retry','cancelling'].includes(j.status));
    if(remains)await chrome.alarms.create(ALARM,{periodInMinutes:0.5});else await chrome.alarms.clear(ALARM);
  }
  function kick(){
    if(!running){running=serialize(sweep).catch(e=>console.warn('ImageHero sync:',e.name)).finally(()=>{running=null;});}
    return running;
  }
  async function retry(id){const j=await get('jobs',id);if(!j||!['failed','retry','auth_required'].includes(j.status))throw new Error('invalid_job');j.status='queued';j.nextAt=0;j.error='';await state(j);await chrome.alarms.create(ALARM,{periodInMinutes:0.5});kick();return jobState(j);}
  async function cancel(id){const j=await get('jobs',id);if(!j||j.status==='published')throw new Error('invalid_job');j.status=j.prepared?'cancelling':'cancelled';j.nextAt=0;await state(j);if(j.status==='cancelled')await clearFiles(id);else await chrome.alarms.create(ALARM,{periodInMinutes:0.5});kick();return jobState(j);}
  const collectionChanged=()=>chrome.storage.local.set({gcsCloudCollectionRevision:rand(8)});
  async function addCollection(id){
    const pack=await api('/api/packs/'+id);
    if(!C.validManifest(pack)||pack.id!==id)throw new Error('invalid_manifest');
    await set('collection',{...pack,origin:GcsPackOrigin});await collectionChanged();return pack;
  }
  async function handle(msg){
    if(!GcsPackOrigin)throw new Error('not_configured');
    if(['stage','seal','retry','cancel','collection-add','collection-remove'].includes(msg.op)&&(typeof msg.id!=='string'||!C.idPattern.test(msg.id)))throw new Error('invalid_job');
    switch(msg.op){
      case 'authorized': return {authorized:!!await getDevice()};
      case 'begin':return serialize(()=>begin(msg.pack));
      case 'stage':return serialize(()=>stage(msg));
      case 'seal':return serialize(()=>seal(msg.id));
      case 'jobs':return (await all('jobs')).filter(j=>j.origin===GcsPackOrigin&&j.status!=='cancelled').map(jobState);
      case 'retry':return serialize(()=>retry(msg.id));
      case 'cancel':return serialize(()=>cancel(msg.id));
      case 'collection-list':return (await all('collection')).filter(p=>p.origin===GcsPackOrigin&&C.validManifest(p));
      case 'collection-add':return serialize(()=>addCollection(msg.id));
      case 'collection-remove':await del('collection',msg.id);await collectionChanged();return {ok:true};
      default:throw new Error('invalid_operation');
    }
  }
  chrome.alarms.onAlarm.addListener(a=>{if(a.name===ALARM)kick();});
  chrome.runtime.onStartup.addListener(()=>kick());
  chrome.runtime.onInstalled.addListener(()=>kick());
  chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes.gcsTermsAcceptance?.newValue)kick();});
  return {handle,kick};
})();
