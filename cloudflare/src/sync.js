import { publicEnabled, publicLimits, dayStart, dailyNetworkHash, checkRate } from './abuse.js';
// Content-addressed storage. Public pack IDs remain random and unlisted;
// identical bytes are shared across independently authorized publications.
export function createSync({ID,HASH,db,json,err,sha,random,token,equal,validatePack,readBounded,matchesImage,getPack,owner,manifest,landing,SAFE_HEADERS}) {
  const encode = s=>new TextEncoder().encode(s);
  const digest = s=>sha(encode(s));
  const limits = env=>({
    bytes:Number(env.MAX_STORAGE_BYTES||1073741824),
    packs:Number(env.MAX_PACKS||200),
    devices:Number(env.MAX_DEVICES||100),
    devicePacks:Number(env.MAX_DEVICE_PACKS||50)
  });
  const lookupAsset=(env,hash)=>db(env,'SELECT * FROM sync_assets WHERE sha256 = ?',hash).first();
  const available = async (env,id)=> (await db(env,"SELECT DISTINCT s.sha256 FROM stickers s LEFT JOIN sync_assets a ON a.sha256=s.sha256 WHERE s.pack_id=? AND (a.state IS NULL OR a.state!='ready') ORDER BY s.sha256",id).all()).results.map(s=>s.sha256);
  async function jsonBody(req,max=160*1024){
    try{return JSON.parse(new TextDecoder().decode(await readBounded(req,max)));}
    catch(e){if(e.status)throw e;err(400,'invalid_json');}
  }
  async function device(req,env){
    const t=token(req);
    if(!/^[a-f0-9]{64}$/.test(t))err(403,'device_required');
    const id=await digest(t);
    const row=await db(env,'SELECT token_hash,kind,revoked_at FROM sync_devices WHERE token_hash=?',id).first();
    if(!row)err(403,'device_required');
    if(row.revoked_at!==null)err(403,'device_revoked');
    return row;
  }
  async function invite(req,env){
    const t=token(req);
    if(typeof env.PUBLISH_KEY!=='string'||env.PUBLISH_KEY.length<16)err(503,'publishing_disabled');
    if(!t||!equal(await digest(t),await digest(env.PUBLISH_KEY)))err(403,'forbidden');
  }
  function rejectPausedPublic(env){
    if(env.PUBLIC_UPLOADS_PAUSED==='true')throw Object.assign(new Error('public_publishing_paused'),{status:503,retryAfter:3600});
  }
  async function enroll(req,env,automatic=false) {
    if(automatic){rejectPausedPublic(env);if(!publicEnabled(env))err(403,'public_publishing_disabled');}
    else await invite(req,env);
    const {deviceToken}=await jsonBody(req,2048);
    if(typeof deviceToken!=='string'||!HASH.test(deviceToken))err(400,'invalid_device');
    const id=await digest(deviceToken), now=Date.now();
    const existing=await db(env,'SELECT revoked_at FROM sync_devices WHERE token_hash=?',id).first();
    if(existing){if(existing.revoked_at!==null)err(403,'device_revoked');return json({ok:true});}
    let result;
    if(automatic){
      const lim=publicLimits(env), day=dayStart(now), ip=await dailyNetworkHash(req,env,now);
      result=await db(env,`INSERT OR IGNORE INTO sync_devices(token_hash,created_at,kind,enrollment_ip_hash)
        SELECT ?,?,'public',? WHERE
        (SELECT COUNT(*) FROM sync_devices WHERE revoked_at IS NULL) < ?
        AND (SELECT COUNT(*) FROM sync_devices WHERE kind='public' AND revoked_at IS NULL) < ?
        AND (SELECT COUNT(*) FROM sync_devices WHERE kind='public' AND created_at>=?) < ?
        AND (SELECT COUNT(*) FROM sync_devices WHERE enrollment_ip_hash=? AND created_at>=?) < ?`,
        id,now,ip,limits(env).devices,lim.devices,day,lim.enrollDay,ip,day,lim.enrollIP).run();
    } else result=await db(env,'INSERT OR IGNORE INTO sync_devices(token_hash,created_at) SELECT ?,? WHERE (SELECT COUNT(*) FROM sync_devices WHERE revoked_at IS NULL) < ?',id,now,limits(env).devices).run();
    if(!result.meta.changes){
      const row=await db(env,'SELECT revoked_at FROM sync_devices WHERE token_hash=?',id).first();
      if(row){if(row.revoked_at!==null)err(403,'device_revoked');return json({ok:true});}
      err(429,automatic?'enrollment_quota_reached':'device_quota_reached');
    }
    return json({ok:true},201);
  }
  async function adoptLegacy(env,id){
    const p=await getPack(env,id);
    if(!p||p.storage_version!==1||p.status!=='published')return false;
    const rows=(await db(env,'SELECT position,sha256,bytes,mime,uploaded FROM stickers WHERE pack_id=? ORDER BY position',id).all()).results;
    if(!rows.length||rows.some(s=>!s.uploaded))return false;
    const fingerprint=await digest(JSON.stringify(rows.map(s=>s.sha256).sort()));
    const now=Date.now();
    // Reuse original R2 keys in place. Existing ready CAS objects win; duplicate
    // legacy keys become deferred GC candidates. Do not adopt while an asset is
    // reserved/deleting, or while a legacy pack is being revoked.
    const results=await env.DB.batch([
      db(env,`UPDATE packs SET storage_version=2,fingerprint=? WHERE id=? AND storage_version=1 AND status='published'
        AND NOT EXISTS(SELECT 1 FROM stickers s JOIN sync_assets a ON a.sha256=s.sha256 WHERE s.pack_id=? AND (a.state!='ready' OR a.bytes!=s.bytes OR a.mime!=s.mime))`,fingerprint,id,id),
      db(env,`INSERT OR IGNORE INTO sync_assets(sha256,bytes,mime,object_key,state,updated_at)
        SELECT s.sha256,s.bytes,s.mime,'packs/'||s.pack_id||'/'||s.position,'ready',? FROM stickers s JOIN packs p ON p.id=s.pack_id
        WHERE s.pack_id=? AND p.storage_version=2 AND p.device_id IS NULL AND p.status='published' ORDER BY s.position`,now,id),
      db(env,`INSERT OR IGNORE INTO sync_legacy_garbage(object_key,bytes,delete_after)
        SELECT 'packs/'||s.pack_id||'/'||s.position,s.bytes,? FROM stickers s JOIN packs p ON p.id=s.pack_id
        WHERE s.pack_id=? AND p.storage_version=2 AND p.device_id IS NULL AND p.status='published'
          AND NOT EXISTS(SELECT 1 FROM sync_assets a WHERE a.object_key='packs/'||s.pack_id||'/'||s.position)`,now+24*60*60*1000,id)
    ]);
    return !!results[0].meta.changes;
  }
  async function adoptMatching(env,hashes){
    const {results}=await db(env,`SELECT DISTINCT p.id FROM json_each(?) j JOIN stickers s ON s.sha256=j.value
      JOIN packs p ON p.id=s.pack_id WHERE p.storage_version=1 AND p.status='published' LIMIT 3`,JSON.stringify(hashes)).all();
    for(const {id} of results)await adoptLegacy(env,id);
  }
  async function prepare(req,env) {
    const dev=await device(req,env), deviceId=dev.token_hash;
    if(dev.kind==='public')rejectPausedPublic(env);
    await checkRate(env,'WRITE_LIMIT','device:'+deviceId);
    const value=await jsonBody(req);
    if(!value||typeof value.id!=='string'||!ID.test(value.id)||typeof value.ownerToken!=='string'||!HASH.test(value.ownerToken))err(400,'invalid_job');
    const p=validatePack(value.pack);
    const distinct=new Map();
    for(const item of p.stickers){
      const previous=distinct.get(item.sha256);
      if(previous&&(previous.bytes!==item.bytes||previous.mime!==item.mime))err(400,'inconsistent_asset');
      distinct.set(item.sha256,item);
    }
    const fingerprint=await digest(JSON.stringify(p.stickers.map(s=>s.sha256).sort()));
    const requestHash=await digest(JSON.stringify({title:p.title,author:p.author,license:p.license,stickers:p.stickers}));
    const ownerHash=await digest(value.ownerToken), now=Date.now(), lim=limits(env);
    if(Object.values(lim).some(n=>!Number.isSafeInteger(n)||n<=0))err(503,'invalid_service_limits');
    let existing=await getPack(env,value.id);
    if(existing) {
      if(existing.storage_version!==2||existing.device_id!==deviceId||existing.request_hash!==requestHash||existing.owner_hash!==ownerHash)err(409,'job_conflict');
      if(existing.status==='deleted')err(409,'pack_deleted');
      if(existing.moderation_hold_at!=null)err(409,'pack_unavailable');
      return json({id:existing.id,fingerprint,status:existing.status,missing:existing.status==='published'?[]:await available(env,existing.id)});
    }
    let publicClause='', publicArgs=[], usage=null, storageLimit=lim.bytes;
    if(dev.kind==='public'){
      if(!publicEnabled(env))err(403,'public_publishing_disabled');
      const pl=publicLimits(env), day=dayStart(now), ip=await dailyNetworkHash(req,env,now);
      storageLimit=Math.min(storageLimit,pl.storageBytes);
      const prior=await db(env,'SELECT device_id,request_hash,owner_hash,revoked_at FROM sync_public_pack_usage WHERE pack_id=?',value.id).first();
      if(prior?.revoked_at!=null)err(409,'pack_deleted');
      if(prior&&(prior.device_id!==deviceId||prior.request_hash!==requestHash||prior.owner_hash!==ownerHash))err(409,'job_conflict');
      publicClause=`
        AND EXISTS(SELECT 1 FROM sync_devices WHERE token_hash=? AND revoked_at IS NULL)
        AND (SELECT COUNT(*) FROM packs WHERE device_id=? AND status!='deleted') < ?
        AND (SELECT COALESCE(SUM(total_bytes),0) FROM packs WHERE device_id=? AND status!='deleted') + ? <= ?
        AND (SELECT COUNT(*) FROM packs p JOIN sync_devices d ON p.device_id=d.token_hash WHERE d.kind='public' AND p.status!='deleted') < ?
        AND (
          EXISTS(SELECT 1 FROM sync_public_pack_usage WHERE pack_id=? AND device_id=? AND request_hash=? AND owner_hash=? AND revoked_at IS NULL)
          OR (NOT EXISTS(SELECT 1 FROM sync_public_pack_usage WHERE pack_id=?)
            AND (SELECT COUNT(*) FROM sync_public_pack_usage WHERE device_id=? AND created_at>=?) < ?
            AND (SELECT COUNT(*) FROM sync_public_pack_usage WHERE ip_hash=? AND created_at>=?) < ?
            AND (SELECT COUNT(*) FROM sync_public_pack_usage WHERE created_at>=?) < ?
            AND (SELECT COALESCE(SUM(bytes),0) FROM sync_public_pack_usage WHERE created_at>=?) + ? <= ?)
        )`;
      publicArgs=[deviceId,deviceId,pl.livePacks,deviceId,p.total,pl.liveBytes,pl.totalPacks,
        value.id,deviceId,requestHash,ownerHash,value.id,deviceId,day,pl.deviceDay,ip,day,pl.ipDay,day,pl.totalDay,day,p.total,pl.bytesDay];
      usage=db(env,`INSERT OR IGNORE INTO sync_public_pack_usage(pack_id,device_id,ip_hash,request_hash,owner_hash,created_at,bytes)
        SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM packs WHERE id=? AND device_id=? AND request_hash=? AND owner_hash=? AND status='draft')`,
        value.id,deviceId,ip,requestHash,ownerHash,now,p.total,value.id,deviceId,requestHash,ownerHash);
    }
    await adoptMatching(env,[...distinct.keys()]);
    const assets=JSON.stringify([...distinct.values()].map(s=>({...s,objectKey:'objects/'+s.sha256+'/'+random(16)})));
    const items=JSON.stringify(p.stickers);
    // One D1 transaction makes quota accounting, pack creation and object reservations atomic.
    // A generation suffix prevents a delayed garbage collector from deleting a newly reserved object.
    const results=await env.DB.batch([
      db(env,`INSERT OR IGNORE INTO packs(id,title,author,license,owner_hash,status,created_at,total_bytes,storage_version,device_id,fingerprint,request_hash)
        SELECT ?,?,?,?,?, 'draft',?,?,2,?,?,?
        WHERE (SELECT COUNT(*) FROM packs) < ?
          AND (SELECT COUNT(*) FROM packs WHERE device_id=? AND status!='deleted') < ?
          AND EXISTS(SELECT 1 FROM sync_devices WHERE token_hash=? AND revoked_at IS NULL)
          AND (SELECT COALESCE(SUM(total_bytes),0) FROM packs WHERE storage_version=1)
            + (SELECT COALESCE(SUM(bytes),0) FROM sync_assets) + (SELECT COALESCE(SUM(bytes),0) FROM sync_legacy_garbage)
            + (SELECT COALESCE(SUM(json_extract(j.value,'$.bytes')),0) FROM json_each(?) j
              WHERE NOT EXISTS(SELECT 1 FROM sync_assets a WHERE a.sha256=json_extract(j.value,'$.sha256'))) <= ?
          AND NOT EXISTS(SELECT 1 FROM json_each(?) j JOIN sync_assets a ON a.sha256=json_extract(j.value,'$.sha256')
            WHERE a.state='deleting' OR a.bytes!=json_extract(j.value,'$.bytes') OR a.mime!=json_extract(j.value,'$.mime'))${publicClause}`,
        value.id,p.title,p.author,p.license,ownerHash,now,p.total,deviceId,fingerprint,requestHash,lim.packs,deviceId,lim.devicePacks,deviceId,assets,storageLimit,assets,...publicArgs),
      db(env,`INSERT OR IGNORE INTO sync_assets(sha256,bytes,mime,object_key,state,updated_at)
        SELECT json_extract(j.value,'$.sha256'),json_extract(j.value,'$.bytes'),json_extract(j.value,'$.mime'),json_extract(j.value,'$.objectKey'),'reserved',?
        FROM json_each(?) j WHERE EXISTS(SELECT 1 FROM packs WHERE id=? AND device_id=? AND request_hash=? AND owner_hash=? AND status='draft')`,now,assets,value.id,deviceId,requestHash,ownerHash),
      db(env,`INSERT OR IGNORE INTO stickers(pack_id,position,name,mime,bytes,sha256)
        SELECT ?,CAST(j.key AS INTEGER),json_extract(j.value,'$.name'),json_extract(j.value,'$.mime'),json_extract(j.value,'$.bytes'),json_extract(j.value,'$.sha256')
        FROM json_each(?) j WHERE EXISTS(SELECT 1 FROM packs WHERE id=? AND device_id=? AND request_hash=? AND owner_hash=? AND status='draft')`,value.id,items,value.id,deviceId,requestHash,ownerHash),
      ...(usage?[usage]:[])
    ]);
    existing=await getPack(env,value.id);
    if(!existing){
      const conflict=await db(env,`SELECT 1 AS found FROM json_each(?) j JOIN sync_assets a ON a.sha256=json_extract(j.value,'$.sha256') WHERE a.state='deleting' OR a.bytes!=json_extract(j.value,'$.bytes') OR a.mime!=json_extract(j.value,'$.mime') LIMIT 1`,assets).first();
      if(conflict)err(409,'asset_unavailable');
      err(429,dev.kind==='public'?'public_publish_quota_reached':'service_quota_reached');
    }
    if(existing.device_id!==deviceId||existing.request_hash!==requestHash||existing.owner_hash!==ownerHash)err(409,'job_conflict');
    if(existing.moderation_hold_at!=null)err(409,'pack_unavailable');
    return json({id:existing.id,fingerprint,status:existing.status,missing:existing.status==='published'?[]:await available(env,existing.id)},results[0].meta.changes?201:200);
  }
  async function job(req,env,id,action,hash){
    const pack=await getPack(env,id);
    if(!pack||pack.storage_version!==2||pack.status==='deleted')err(404,'not_found');
    await owner(req,pack);
    if(pack.moderation_hold_at!=null)err(409,'pack_unavailable');
    if(req.method!=='GET'&&pack.device_id){
      const dev=await db(env,'SELECT kind,revoked_at FROM sync_devices WHERE token_hash=?',pack.device_id).first();
      if(!dev||dev.revoked_at!==null)err(403,'device_revoked');
      if(dev.kind==='public')rejectPausedPublic(env);
      await checkRate(env,'WRITE_LIMIT','device:'+pack.device_id);
    }
    if(req.method==='GET'&&!action)return json({id,status:pack.status,missing:pack.status==='published'?[]:await available(env,id)});
    if(req.method==='POST'&&action==='finalize'){
      if(pack.status==='published')return json(await manifest(env,pack));
      const r=await db(env,`UPDATE packs SET status='published',published_at=? WHERE id=? AND status='draft' AND moderation_hold_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM stickers s LEFT JOIN sync_assets a ON a.sha256=s.sha256 WHERE s.pack_id=? AND (a.state IS NULL OR a.state!='ready'))`,Date.now(),id,id).run();
      const latest=await getPack(env,id);
      if(latest?.moderation_hold_at!=null)err(409,'pack_unavailable');
      if(!r.meta.changes&&latest?.status!=='published')err(409,'incomplete_pack');
      return json(await manifest(env,latest));
    }
    if(req.method==='PUT'&&hash){
      if(pack.status!=='draft')err(409,'immutable_pack');
      const s=await db(env,'SELECT bytes,mime FROM stickers WHERE pack_id=? AND sha256=? LIMIT 1',id,hash).first();
      if(!s)err(404,'not_found');
      const asset=await lookupAsset(env,hash);
      if(!asset||asset.state==='deleting')err(409,'asset_unavailable');
      if(asset.state==='ready')return json({ok:true,reused:true});
      const bytes=await readBounded(req,s.bytes);
      if(bytes.length!==s.bytes||!matchesImage(bytes,s.mime)||!equal(await sha(bytes),hash))err(400,'invalid_image_data');
      await env.STICKERS.put(asset.object_key,bytes,{onlyIf:new Headers({'If-None-Match':'*'}),httpMetadata:{contentType:s.mime}});
      const update=await db(env,"UPDATE sync_assets SET state='ready',updated_at=? WHERE sha256=? AND object_key=? AND state!='deleting'",Date.now(),hash,asset.object_key).run();
      if(!update.meta.changes){await env.STICKERS.delete(asset.object_key);err(409,'asset_unavailable');}
      return json({ok:true});
    }
    err(405,'method_not_allowed');
  }
  async function route(req,env,path){
    if(path==='/api/sync/device/auto'&&req.method==='POST')return enroll(req,env,true);
    if(path==='/api/sync/device'){
      if(req.method==='POST')return enroll(req,env);
      if(req.method==='GET'){await device(req,env);return json({ok:true});}
      if(req.method==='DELETE'){const d=await device(req,env);await db(env,'UPDATE sync_devices SET revoked_at=? WHERE token_hash=?',Date.now(),d.token_hash).run();return json({ok:true});}
    }
    if(path==='/api/sync/prepare'&&req.method==='POST')return prepare(req,env);
    if(path==='/api/sync/adopt-legacy'&&req.method==='POST'){
      await invite(req,env);const {results}=await db(env,"SELECT id FROM packs WHERE storage_version=1 AND status='published' LIMIT 3").all();
      let adopted=0;for(const {id} of results)if(await adoptLegacy(env,id))adopted++;
      return json({adopted,remaining:(await db(env,"SELECT COUNT(*) AS n FROM packs WHERE storage_version=1 AND status='published'").first()).n});
    }
    const m=path.match(/^\/api\/sync\/packs\/([a-f0-9]{32})(?:\/(finalize|objects\/([a-f0-9]{64})))?$/);
    if(m)return job(req,env,m[1],m[2],m[3]);
    err(404,'not_found');
  }
  async function image(env,sticker){
    const asset=await lookupAsset(env,sticker.sha256);
    if(!asset||asset.state!=='ready')err(404,'not_found');
    return env.STICKERS.get(asset.object_key);
  }
  async function gc(env,now=Date.now()){
    // Keep yesterday's ledger for safe retries. Limit each cleanup step; revoked
    // device token hashes remain tombstones, so known revoked installations cannot re-enroll.
    await db(env,'DELETE FROM sync_public_pack_usage WHERE pack_id IN (SELECT pack_id FROM sync_public_pack_usage WHERE created_at<? LIMIT 500)',now-7*86400000).run();
    await db(env,'UPDATE sync_devices SET enrollment_ip_hash=NULL WHERE enrollment_ip_hash IS NOT NULL AND created_at<?',now-2*86400000).run();
    await db(env,`DELETE FROM sync_devices WHERE token_hash IN (SELECT d.token_hash FROM sync_devices d
      WHERE d.kind='public' AND d.revoked_at IS NULL AND d.created_at<? AND NOT EXISTS(SELECT 1 FROM packs p WHERE p.device_id=d.token_hash)
      AND NOT EXISTS(SELECT 1 FROM sync_public_pack_usage u WHERE u.device_id=d.token_hash) LIMIT 50)`,now-7*86400000).run();
    const legacy=await db(env,"SELECT id FROM packs WHERE storage_version=1 AND status='published' LIMIT 1").first();
    if(legacy)await adoptLegacy(env,legacy.id);
    const garbage=(await db(env,'SELECT object_key FROM sync_legacy_garbage WHERE delete_after < ? LIMIT 100',now).all()).results;
    if(garbage.length){
      const keys=garbage.map(g=>g.object_key);try{await env.STICKERS.delete(keys);await db(env,'DELETE FROM sync_legacy_garbage WHERE object_key IN (SELECT value FROM json_each(?))',JSON.stringify(keys)).run();}catch(e){console.warn('Legacy asset cleanup retry',e.name);}
    }
    const cutoff=now-24*60*60*1000;
    const rows=(await db(env,`SELECT sha256,object_key FROM sync_assets a WHERE a.state='deleting' OR
      (a.updated_at < ? AND NOT EXISTS(SELECT 1 FROM stickers s JOIN packs p ON p.id=s.pack_id WHERE s.sha256=a.sha256 AND p.storage_version=2 AND p.status!='deleted')) LIMIT 5`,cutoff).all()).results;
    for(const row of rows){
      const claim=await db(env,`UPDATE sync_assets SET state='deleting' WHERE sha256=? AND object_key=? AND
        (state='deleting' OR (updated_at < ? AND NOT EXISTS(SELECT 1 FROM stickers s JOIN packs p ON p.id=s.pack_id WHERE s.sha256=sync_assets.sha256 AND p.storage_version=2 AND p.status!='deleted')))`,row.sha256,row.object_key,cutoff).run();
      if(!claim.meta.changes)continue;
      try{await env.STICKERS.delete(row.object_key);await db(env,"DELETE FROM sync_assets WHERE sha256=? AND object_key=? AND state='deleting'",row.sha256,row.object_key).run();}
      catch(e){console.warn('Asset cleanup retry', e.name);}
    }
  }
  return {route,image,gc};
}
