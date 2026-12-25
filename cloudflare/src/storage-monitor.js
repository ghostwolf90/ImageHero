// Monitor reservations using exactly the three terms in the admission SQL.
// R2 listing is a separate, incremental audit; no objects are read or deleted.
const PAGE_LIMIT=1000, PAGES_PER_TICK=4;
const STALE_AFTER=4*60*60*1000, REMINDER=24*60*60*1000;
const db=(env,sql,...args)=>env.DB.prepare(sql).bind(...args);
const defaults=()=>({cursor:null,bytes:0,objects:0,startedAt:null,lastComplete:null,errorSince:null});
const safeInteger=n=>Number.isSafeInteger(n)&&n>=0;
function threshold(bytes,limit){
  const ratio=bytes/limit;
  return ratio>=1?'full':ratio>=0.9?'critical':ratio>=0.8?'warning':'ok';
}
function capacity(bytes,limit){return {limitBytes:limit,usedBytes:bytes,percent:Math.round(bytes/limit*10000)/100,level:threshold(bytes,limit)};}
async function previous(env){return db(env,'SELECT * FROM storage_monitor WHERE id=1').first();}
async function auditR2(env,prior,now){
  // Finish each scan before starting another. On a failed or invalid cursor,
  // discard only partial totals and retry from the start at the next tick.
  let scan={...prior};
  if(scan.startedAt===null)scan.startedAt=now;
  try{
    for(let i=0;i<PAGES_PER_TICK;i++){
      const page=await env.STICKERS.list({limit:PAGE_LIMIT,include:[],...(scan.cursor?{cursor:scan.cursor}:{})});
      for(const item of page.objects){
        if(!safeInteger(item.size)||!safeInteger(scan.bytes+item.size))throw new Error('invalid_r2_size');
        scan.bytes+=item.size;scan.objects++;
      }
      if(!page.truncated){
        const lastComplete={bytes:scan.bytes,objects:scan.objects,checkedAt:now,startedAt:scan.startedAt};
        return {scan:{...defaults(),lastComplete},status:'complete'};
      }
      if(!page.cursor||page.cursor===scan.cursor)throw new Error('invalid_r2_cursor');
      scan.cursor=page.cursor;
    }
    return {scan,status:'in_progress'};
  }catch{
    return {scan:{...defaults(),lastComplete:prior.lastComplete,errorSince:prior.errorSince??now},status:'failed'};
  }
}
export async function patrolStorage(env,now=Date.now()){
  const max=Number(env.MAX_STORAGE_BYTES||1073741824), configuredPublicMax=Number(env.MAX_PUBLIC_STORAGE_BYTES??805306368);
  const publicMax=Math.min(max,configuredPublicMax);
  if(!safeInteger(max)||max===0||!safeInteger(configuredPublicMax)||configuredPublicMax===0)throw new Error('invalid_storage_monitor_limits');
  const prior=await previous(env);
  // Ignore duplicate or delayed Cron deliveries, even across isolates.
  if(prior&&prior.checked_at>=now)return;
  const before=prior?{...defaults(),...JSON.parse(prior.scan_json)}:defaults();
  const {scan,status}=await auditR2(env,before,now);
  const row=await db(env,`SELECT
    (SELECT COALESCE(SUM(total_bytes),0) FROM packs WHERE storage_version=1) AS legacy_bytes,
    (SELECT COALESCE(SUM(bytes),0) FROM sync_assets) AS asset_bytes,
    (SELECT COALESCE(SUM(bytes),0) FROM sync_legacy_garbage) AS garbage_bytes,
    (SELECT COALESCE(SUM(bytes),0) FROM sync_assets WHERE state='reserved') AS reserved_asset_bytes,
    (SELECT COUNT(*) FROM packs) AS packs,
    (SELECT COUNT(*) FROM packs WHERE status='draft') AS drafts,
    (SELECT COUNT(*) FROM sync_devices WHERE revoked_at IS NULL) AS active_devices`).first();
  const accounted=row.legacy_bytes+row.asset_bytes+row.garbage_bytes;
  if(!safeInteger(accounted))throw new Error('invalid_accounted_storage');
  // A partial scan is a lower bound. The last completed scan can be stale;
  // retain it until a fresh complete audit so a failure can't cause a false recovery.
  const actual=scan.lastComplete;
  const effective=Math.max(accounted,actual?.bytes??0,scan.bytes);
  const r2Stale=now-(actual?.checkedAt??scan.startedAt??now)>=STALE_AFTER;
  const snapshot={checkedAt:now,accountedBytes:accounted,legacyBytes:row.legacy_bytes,assetBytes:row.asset_bytes,
    garbageBytes:row.garbage_bytes,reservedAssetBytes:row.reserved_asset_bytes,packs:row.packs,drafts:row.drafts,
    activeDevices:row.active_devices,r2:{status,stale:r2Stale,errorSince:scan.errorSince,lastComplete:actual,partialBytes:scan.bytes,partialObjects:scan.objects},
    publicCapacity:capacity(effective,publicMax),globalCapacity:capacity(effective,max),
    publicEnrollmentEnabled:env.PUBLIC_ENROLLMENT==='true',publicUploadsPaused:env.PUBLIC_UPLOADS_PAUSED==='true'};
  const alertKey=[snapshot.globalCapacity.level,snapshot.publicCapacity.level,scan.errorSince!==null||r2Stale?'audit_error':'ok'].join(':');
  const healthy=alertKey==='ok:ok:ok';
  const oldKey=prior?.alert_key??'ok:ok:ok';
  const changed=alertKey!==oldKey;
  const emit=changed||(!healthy&&now-(prior?.last_alert_at??0)>=REMINDER);
  const lastAlert=emit?now:prior?.last_alert_at??0;
  const result=await db(env,`INSERT INTO storage_monitor(id,checked_at,snapshot_json,scan_json,alert_key,last_alert_at)
    VALUES(1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET checked_at=excluded.checked_at,
    snapshot_json=excluded.snapshot_json,scan_json=excluded.scan_json,alert_key=excluded.alert_key,last_alert_at=excluded.last_alert_at
    WHERE storage_monitor.checked_at<excluded.checked_at`,now,JSON.stringify(snapshot),JSON.stringify(scan),alertKey,lastAlert).run();
  if(!result.meta.changes)return;
  console.info('ImageHero storage patrol',snapshot);
  if(emit){
    if(healthy)console.info('ImageHero storage alert recovered',{previous:oldKey,...snapshot});
    else console.warn('ImageHero storage alert',{previous:oldKey,level:alertKey,...snapshot});
  }
}
export async function storageStatus(env,now=Date.now()){
  const state=await previous(env);
  if(!state)return {status:'pending',stale:true};
  return {...JSON.parse(state.snapshot_json),alertKey:state.alert_key,lastAlertAt:state.last_alert_at||null,
    stale:now-state.checked_at>45*60*1000};
}
