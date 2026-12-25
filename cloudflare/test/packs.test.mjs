import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import worker from '../src/index.js';
import { networkPrefix } from '../src/abuse.js';

const schema=readFileSync(new URL('../migrations/0001_packs.sql',import.meta.url),'utf8')+readFileSync(new URL('../migrations/0002_sync.sql',import.meta.url),'utf8')+readFileSync(new URL('../migrations/0003_public_enrollment.sql',import.meta.url),'utf8')+readFileSync(new URL('../migrations/0004_storage_monitor.sql',import.meta.url),'utf8')+readFileSync(new URL('../migrations/0005_moderation_hold.sql',import.meta.url),'utf8');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW7sAAAAASUVORK5CYII=','base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
const hash=b=>createHash('sha256').update(b).digest('hex');
const descriptor=(name,mime,bytes)=>({name,mime,bytes:bytes.length,sha256:hash(bytes)});
const key='local-test-invitation-key';
function setup(){
  const sqlite=new DatabaseSync(':memory:'); sqlite.exec('PRAGMA foreign_keys=ON;'+schema);
  const objects=new Map();
  let batches=Promise.resolve();
  const DB={
    prepare(sql){
      return {bind(...args){
        const stmt=sqlite.prepare(sql);
        return {first:async()=>stmt.get(...args)||null,all:async()=>({results:stmt.all(...args)}),run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}})};
      }};
    },
    batch(stmts){const job=batches.then(async()=>{sqlite.exec('BEGIN');try{const result=[];for(const s of stmts)result.push(await s.run());sqlite.exec('COMMIT');return result;}catch(e){sqlite.exec('ROLLBACK');throw e;}});batches=job.catch(()=>{});return job;}
  };
  const STICKERS={async put(k,v,options){if(options?.onlyIf&&objects.has(k))return null;objects.set(k,new Uint8Array(v));return {};},async get(k){return objects.has(k)?{body:objects.get(k)}:null;},async delete(keys){for(const k of Array.isArray(keys)?keys:[keys])objects.delete(k);},async list({limit,cursor}){const keys=[...objects.keys()].sort().filter(k=>!cursor||k>cursor);const page=keys.slice(0,limit);return {objects:page.map(key=>({key,size:objects.get(key).byteLength})),truncated:keys.length>page.length,cursor:page.at(-1)};}};
  const env={DB,STICKERS,PUBLISH_KEY:key};
  async function req(path,method='GET',body,token,ip='198.51.100.2'){
    const headers=new Headers({'CF-Connecting-IP':ip});
    if(token)headers.set('Authorization','Bearer '+token);
    if(body&&!(body instanceof Uint8Array)){body=JSON.stringify(body);headers.set('Content-Type','application/json');}
    return worker.fetch(new Request('https://example.test'+path,{method,headers,body}),env);
  }
  const create=(overrides={},token=key)=>req('/api/packs','POST',{title:'測試 <script>',author:'ImageHero',license:'自製測試素材',rightsConfirmed:true,stickers:[descriptor('a.png','image/png',png),descriptor('b.gif','image/gif',gif)],...overrides},token);
  return {req,create,sqlite,objects,env};
}
test('publisher auth, rights, file type and traversal restrictions',async()=>{
  const {create}=setup();
  assert.equal((await create({},'incorrect-key-123456')).status,403);
  assert.equal((await create({rightsConfirmed:false})).status,400);
  assert.equal((await create({stickers:[descriptor('../a.png','image/png',png)]})).status,400);
  assert.equal((await create({stickers:[descriptor('a.svg','image/svg+xml',png)]})).status,400);
  assert.equal((await create({stickers:[descriptor('a.png','image/png',png),descriptor('A.png','image/png',png)]})).status,400);
});
test('draft remains private until all images verified; GIF preserved; owner can revoke',async()=>{
  const {req,create,objects}=setup();
  const response=await create();assert.equal(response.status,201);const {id,ownerToken}=await response.json();
  const path='/api/packs/'+id;
  assert.equal((await req(path)).status,404);
  assert.equal((await req('/p/'+id)).status,404);
  assert.equal((await req(path+'/publish','POST',null,ownerToken)).status,409);
  assert.equal((await req(path+'/stickers/0','PUT',png,key)).status,403);
  assert.equal((await req(path+'/stickers/0','PUT',gif,ownerToken)).status,400);
  assert.equal((await req(path+'/stickers/0','PUT',png,ownerToken)).status,200);
  assert.equal((await req(path+'/stickers/0','GET')).status,404);
  assert.equal((await req(path+'/publish','POST',null,ownerToken)).status,409);
  assert.equal((await req(path+'/stickers/1','PUT',gif,ownerToken)).status,200);
  const published=await req(path+'/publish','POST',null,ownerToken);
  assert.equal(published.status,200);const pack=await published.json();assert.equal(pack.stickers.length,2);assert.equal(pack.owner_hash,undefined);assert.equal(pack.ownerToken,undefined);
  assert.equal((await req(path+'/stickers/0','PUT',png,ownerToken)).status,409);
  const download=await req(path+'/stickers/1');assert.equal(download.headers.get('content-type'),'image/gif');assert.deepEqual(Buffer.from(await download.arrayBuffer()),gif);
  const landing=await req('/p/'+id);const html=await landing.text();assert.match(html,/&lt;script&gt;/);assert.ok(!html.includes('<script>'));assert.match(landing.headers.get('Content-Security-Policy'),/default-src 'none'/);
  assert.equal((await req(path,'DELETE',null,key)).status,403);
  assert.equal((await req(path,'DELETE',null,ownerToken)).status,200);
  assert.equal((await req(path)).status,404);assert.equal(objects.size,0);
});
test('wrong image magic rejected even when its hash matches',async()=>{
  const {create,req}=setup();
  const {id,ownerToken}=await (await create({stickers:[descriptor('fake.png','image/png',gif)]})).json();
  assert.equal((await req('/api/packs/'+id+'/stickers/0','PUT',gif,ownerToken)).status,400);
});
test('scheduled cleanup removes abandoned uploads; published packs are not removed',async()=>{
  const {create,req,sqlite,objects,env}=setup();
  const {id,ownerToken}=await (await create()).json();
  await req('/api/packs/'+id+'/stickers/0','PUT',png,ownerToken);
  sqlite.prepare('UPDATE packs SET created_at=? WHERE id=?').run(Date.now()-25*3600000,id);
  const kept=await (await create({stickers:[descriptor('a.png','image/png',png)]})).json();
  await req('/api/packs/'+kept.id+'/stickers/0','PUT',png,kept.ownerToken);
  await req('/api/packs/'+kept.id+'/publish','POST',null,kept.ownerToken);
  sqlite.prepare('UPDATE packs SET created_at=? WHERE id=?').run(Date.now()-25*3600000,kept.id);
  await worker.scheduled({},env);
  assert.equal(objects.size,1);assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM packs').get().n,1);
  assert.equal((await req('/api/packs/'+kept.id)).status,200);
});
test('service quotas prevent uncontrolled new packs',async()=>{
  const {create,env}=setup();env.MAX_PACKS='1';
  assert.equal((await create()).status,201);
  assert.equal((await create()).status,429);
});

const makeId=char=>char.repeat(32);
const ownerToken='f'.repeat(64), deviceToken='e'.repeat(64);
const syncPack=(title='Sync')=>({title,author:'',license:'Authorized test',rightsConfirmed:true,stickers:[descriptor('a.png','image/png',png),descriptor('b.gif','image/gif',gif)]});
test('sync enrollment, idempotent prepare, pending view, cross-pack dedup and revoke safety',async()=>{
  const {req,objects,sqlite,env}=setup();
  const id=makeId('a'), other=makeId('b');
  assert.equal((await req('/api/sync/prepare','POST',{id,ownerToken,pack:syncPack()},deviceToken)).status,403);
  assert.equal((await req('/api/sync/device','POST',{deviceToken},key)).status,201);
  assert.equal((await req('/api/sync/device','POST',{deviceToken},key)).status,200);
  const prep=await req('/api/sync/prepare','POST',{id,ownerToken,pack:syncPack()},deviceToken);
  assert.equal(prep.status,201);const p=await prep.json();assert.equal(p.missing.length,2);
  assert.equal((await req('/api/packs/'+id)).status,202);
  assert.equal((await req('/api/packs/'+id+'/stickers/0')).status,404);
  assert.equal((await req('/api/sync/prepare','POST',{id,ownerToken,pack:syncPack()},deviceToken)).status,200);
  assert.equal((await req('/api/sync/prepare','POST',{id,ownerToken,pack:syncPack('Different')},deviceToken)).status,409);
  const path='/api/sync/packs/'+id;
  assert.equal((await req(path+'/finalize','POST',null,ownerToken)).status,409);
  assert.equal((await req(path+'/objects/'+hash(png),'PUT',png,ownerToken)).status,200);
  assert.deepEqual((await (await req(path,'GET',null,ownerToken)).json()).missing,[hash(gif)]);
  assert.equal((await req(path+'/objects/'+hash(gif),'PUT',gif,ownerToken)).status,200);
  assert.equal((await req(path+'/finalize','POST',null,ownerToken)).status,200);
  assert.equal((await req(path+'/finalize','POST',null,ownerToken)).status,200);
  const reversed=syncPack('New name');reversed.stickers.reverse();
  const second=await (await req('/api/sync/prepare','POST',{id:other,ownerToken,pack:reversed},deviceToken)).json();
  assert.equal(second.fingerprint,p.fingerprint);assert.deepEqual(second.missing,[]);
  assert.equal((await req('/api/sync/packs/'+other+'/finalize','POST',null,ownerToken)).status,200);
  assert.equal(objects.size,2);
  assert.equal((await req('/api/packs/'+id,'DELETE',null,ownerToken)).status,200);
  sqlite.prepare('UPDATE sync_assets SET updated_at=0').run();await worker.scheduled({},env); 
  assert.equal(objects.size,2);
  const file=await req('/api/packs/'+other+'/stickers/0');assert.deepEqual(Buffer.from(await file.arrayBuffer()),gif);
  assert.equal((await req('/api/packs/'+other,'DELETE',null,ownerToken)).status,200);
  await worker.scheduled({},env);assert.equal(objects.size,0);
});
test('adopt legacy objects in place and share with new sync packs without uploading twice',async()=>{
  const {req,create,objects,sqlite}=setup();
  const {id,ownerToken:legacyOwner}=await (await create()).json();
  await req('/api/packs/'+id+'/stickers/0','PUT',png,legacyOwner);
  await req('/api/packs/'+id+'/stickers/1','PUT',gif,legacyOwner);
  await req('/api/packs/'+id+'/publish','POST',null,legacyOwner);
  await req('/api/sync/device','POST',{deviceToken},key);
  const nextId=makeId('c');
  const result=await req('/api/sync/prepare','POST',{id:nextId,ownerToken,pack:syncPack()},deviceToken);
  assert.equal(result.status,201);assert.deepEqual((await result.json()).missing,[]);
  assert.equal(sqlite.prepare('SELECT storage_version FROM packs WHERE id=?').get(id).storage_version,2);
  assert.equal(objects.size,2);
  await req('/api/sync/packs/'+nextId+'/finalize','POST',null,ownerToken);
  assert.deepEqual(Buffer.from(await (await req('/api/packs/'+id+'/stickers/0')).arrayBuffer()),png);
  await req('/api/packs/'+id,'DELETE',null,legacyOwner);
  assert.deepEqual(Buffer.from(await (await req('/api/packs/'+nextId+'/stickers/1')).arrayBuffer()),gif);
  assert.equal(objects.size,2);
});
test('concurrent prepares reserve unique content quota rather than repeated pack bytes',async()=>{
  const {req,env,sqlite}=setup();
  env.MAX_STORAGE_BYTES=String(png.length+gif.length);
  await req('/api/sync/device','POST',{deviceToken},key);
  const a=await req('/api/sync/prepare','POST',{id:makeId('d'),ownerToken,pack:syncPack()},deviceToken);
  const b=await req('/api/sync/prepare','POST',{id:makeId('e'),ownerToken,pack:syncPack('Other')},deviceToken);
  assert.equal(a.status,201);assert.equal(b.status,201);
  assert.equal(sqlite.prepare('SELECT SUM(bytes) AS total FROM sync_assets').get().total,png.length+gif.length);
});

function enablePublic(env, overrides={}){
  const allow={limit:async()=>({success:true})};
  Object.assign(env,{PUBLIC_ENROLLMENT:'true',READ_LIMIT:allow,WRITE_LIMIT:allow,ENROLL_LIMIT:allow,...overrides});
}
const auto=(req,t,ip)=>req('/api/sync/device/auto','POST',{deviceToken:t},undefined,ip);
const prepPublic=(req,id,t,pack=syncPack(),ip)=>req('/api/sync/prepare','POST',{id,ownerToken,pack},t,ip);
test('anonymous registration needs no invite, is idempotent, and cannot bypass IP/day or global device limits',async()=>{
  const {req,env,sqlite}=setup();
  assert.equal((await auto(req,deviceToken)).status,403);
  enablePublic(env,{MAX_PUBLIC_ENROLL_IP_DAY:'1',MAX_PUBLIC_ENROLL_DAY:'2'});
  assert.equal((await auto(req,deviceToken,'2001:db8::1')).status,201);
  assert.equal((await auto(req,deviceToken,'2001:db8::2')).status,200);
  assert.equal((await auto(req,'1'.repeat(64),'2001:db8::3')).status,429);
  assert.equal((await auto(req,'1'.repeat(64),'2001:db8:0:1::1')).status,201);
  assert.equal((await auto(req,'2'.repeat(64),'198.51.100.3')).status,429);
  const records=sqlite.prepare('SELECT kind,enrollment_ip_hash,token_hash FROM sync_devices').all();
  assert.equal(records.length,2);
  assert.ok(records.every(x=>x.kind==='public'&&x.enrollment_ip_hash.length===64&&x.token_hash!==deviceToken));
  assert.equal((await req('/api/sync/device','POST',{deviceToken:'3'.repeat(64)},key)).status,201);
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM sync_devices WHERE kind='invited'").get().n,1);
});
test('edge limiter denies reads/writes before database access; anonymous mode fails closed without bindings',async()=>{
  const {req,env,sqlite}=setup();
  env.PUBLIC_ENROLLMENT='true';
  assert.equal((await auto(req,deviceToken)).status,503);
  enablePublic(env);
  const checks=[];env.ENROLL_LIMIT={limit:async ({key})=>{checks.push(key);return {success:false};}};
  const denied=await auto(req,deviceToken);
  assert.equal(denied.status,429);assert.equal(denied.headers.get('Retry-After'),'60');
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM sync_devices').get().n,0);
  assert.equal(checks[0],'ip:v4:198.51.100.2');
  env.READ_LIMIT={limit:async()=>({success:false})};
  assert.equal((await req('/api/packs/'+makeId('a'))).status,429);
});
test('public admission enforces device daily quota after deletion and only resumes exact expired drafts',async()=>{
  const {req,env,sqlite}=setup();enablePublic(env,{MAX_PUBLIC_PACKS_DEVICE_DAY:'1'});
  await auto(req,deviceToken);
  const first=makeId('a'), next=makeId('b');
  assert.equal((await prepPublic(req,first,deviceToken)).status,201);
  assert.equal((await prepPublic(req,first,deviceToken)).status,200);
  assert.equal((await prepPublic(req,next,deviceToken)).status,429);
  // Simulate an expired draft, not a user revocation.
  sqlite.prepare('UPDATE packs SET created_at=? WHERE id=?').run(Date.now()-25*3600000,first);
  await worker.scheduled({},env);
  assert.equal((await prepPublic(req,next,deviceToken)).status,429);
  assert.equal((await prepPublic(req,first,deviceToken,syncPack('Modified'))).status,409);
  assert.equal((await prepPublic(req,first,deviceToken)).status,201);
  await req('/api/packs/'+first,'DELETE',null,ownerToken);
  assert.equal((await prepPublic(req,first,deviceToken)).status,409);
  assert.equal((await prepPublic(req,next,deviceToken)).status,429);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM sync_public_pack_usage').get().n,1);
});
test('public byte budget is shared across devices and survives deleting a pack; invited owner remains compatible',async()=>{
  const {req,env,sqlite}=setup();enablePublic(env,{MAX_PUBLIC_BYTES_DAY:String(png.length+gif.length)});
  const t2='1'.repeat(64), admin='2'.repeat(64);
  await auto(req,deviceToken);await auto(req,t2,'198.51.100.3');
  const a=makeId('a'),b=makeId('b');
  assert.equal((await prepPublic(req,a,deviceToken)).status,201);
  assert.equal((await prepPublic(req,b,t2)).status,429);
  await req('/api/packs/'+a,'DELETE',null,ownerToken);
  assert.equal((await prepPublic(req,b,t2)).status,429);
  assert.equal((await req('/api/sync/device','POST',{deviceToken:admin},key)).status,201);
  assert.equal((await prepPublic(req,b,admin)).status,201);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM sync_public_pack_usage').get().n,1);
});
test('public device can upload and finalize, and revocation blocks new pack and draft writes without breaking published links',async()=>{
  const {req,env,objects}=setup();enablePublic(env);
  await auto(req,deviceToken);
  const id=makeId('a'),draft=makeId('b');
  assert.equal((await prepPublic(req,id,deviceToken)).status,201);
  const base='/api/sync/packs/'+id;
  assert.equal((await req(base+'/objects/'+hash(png),'PUT',png,ownerToken)).status,200);
  assert.equal((await req(base+'/objects/'+hash(gif),'PUT',gif,ownerToken)).status,200);
  assert.equal((await req(base+'/finalize','POST',null,ownerToken)).status,200);
  assert.equal(objects.size,2);
  assert.equal((await prepPublic(req,draft,deviceToken)).status,201);
  assert.equal((await req('/api/sync/device','DELETE',null,deviceToken)).status,200);
  assert.equal((await auto(req,deviceToken)).status,403);
  assert.equal((await prepPublic(req,makeId('c'),deviceToken)).status,403);
  assert.equal((await req('/api/sync/packs/'+draft+'/finalize','POST',null,ownerToken)).status,403);
  assert.equal((await req('/api/packs/'+id)).status,200);
  assert.equal((await req('/api/packs/'+draft,'DELETE',null,ownerToken)).status,200);
});
test('anonymous live device/pack/size cap and operator kill switch',async()=>{
  const {req,env}=setup();enablePublic(env,{MAX_PUBLIC_DEVICES:'1',MAX_PUBLIC_DEVICE_BYTES:String(png.length+gif.length),MAX_PUBLIC_PACKS:'1'});
  assert.equal((await auto(req,deviceToken)).status,201);
  assert.equal((await auto(req,'1'.repeat(64),'198.51.100.5')).status,429);
  assert.equal((await prepPublic(req,makeId('a'),deviceToken)).status,201);
  assert.equal((await prepPublic(req,makeId('b'),deviceToken)).status,429);
  env.PUBLIC_ENROLLMENT='false';
  assert.equal((await prepPublic(req,makeId('c'),deviceToken)).status,403);
  assert.equal((await prepPublic(req,makeId('a'),deviceToken)).status,200);
});
test('global public package quota is charged transactionally across concurrent prepares',async()=>{
  const {req,env,sqlite}=setup();enablePublic(env,{MAX_PUBLIC_PACKS_DAY:'1'});
  const t2='1'.repeat(64);
  await auto(req,deviceToken);await auto(req,t2,'198.51.100.3');
  const results=await Promise.all([prepPublic(req,makeId('a'),deviceToken),prepPublic(req,makeId('b'),t2)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[201,429]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM sync_public_pack_usage').get().n,1);
});
test('network prefix groups IPv6 privacy addresses and IPv4 mapped forms, ignores spoofed XFF',()=>{
  const req=(ip,xff)=>new Request('https://example.test',{headers:{'CF-Connecting-IP':ip,'X-Forwarded-For':xff||'1.2.3.4'}});
  assert.equal(networkPrefix(req('2001:db8::1')),networkPrefix(req('2001:db8::10')));
  assert.equal(networkPrefix(req('::ffff:198.51.100.2')),networkPrefix(req('198.51.100.2')));
  assert.equal(networkPrefix(req('invalid')),'unknown');
});
test('public storage reservation stops below global capacity, leaving space for invited publishing',async()=>{
  const {req,env,sqlite}=setup();enablePublic(env,{MAX_PUBLIC_STORAGE_BYTES:String(png.length)});
  await auto(req,deviceToken);
  assert.equal((await prepPublic(req,makeId('a'),deviceToken)).status,429);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM sync_assets').get().n,0);
  const admin='1'.repeat(64);await req('/api/sync/device','POST',{deviceToken:admin},key);
  assert.equal((await prepPublic(req,makeId('a'),admin)).status,201);
});
test('validated device limit guards prepare across IPs and stops before reserving R2 objects',async()=>{
  const {req,env,sqlite}=setup();enablePublic(env);
  await auto(req,deviceToken);
  env.WRITE_LIMIT={limit:async({key})=>({success:!key.startsWith('device:')})};
  const result=await prepPublic(req,makeId('a'),deviceToken,syncPack(),'198.51.100.8');
  assert.equal(result.status,429);assert.equal(result.headers.get('Retry-After'),'60');
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM sync_assets').get().n,0);
});

const monitorKey='monitor-test-key-'.padEnd(40,'x');
const monitorTick=(env,time)=>worker.scheduled({cron:'*/15 * * * *',scheduledTime:time},env);
const monitorState=sqlite=>{const row=sqlite.prepare('SELECT * FROM storage_monitor WHERE id=1').get();return {...row,snapshot:JSON.parse(row.snapshot_json),scan:JSON.parse(row.scan_json)};};
test('capacity patrol counts every admission term, checks R2, and records threshold transitions',async()=>{
  const {create,env,req,sqlite,objects}=setup();
  Object.assign(env,{MAX_STORAGE_BYTES:'1000',MAX_PUBLIC_STORAGE_BYTES:'800',MONITOR_KEY:monitorKey});
  const {id}=await (await create({stickers:[descriptor('a.png','image/png',png)]})).json();
  sqlite.prepare('UPDATE packs SET total_bytes=600 WHERE id=?').run(id);
  sqlite.prepare("INSERT INTO sync_assets VALUES(?,?,?,?,?,?)").run(hash(gif),40,'image/gif','objects/reserved','reserved',0);
  sqlite.prepare('INSERT INTO sync_legacy_garbage VALUES(?,?,?)').run('old',20,0);
  const now=Date.now();
  assert.equal((await req('/api/admin/storage')).status,403);
  assert.equal((await req('/api/admin/storage','GET',null,key)).status,403);
  assert.equal((await (await req('/api/admin/storage','GET',null,monitorKey)).json()).status,'pending');
  await monitorTick(env,now);
  let state=monitorState(sqlite);assert.equal(state.snapshot.accountedBytes,660);assert.equal(state.snapshot.reservedAssetBytes,40);
  assert.equal(state.snapshot.publicCapacity.level,'warning');assert.equal(state.snapshot.globalCapacity.level,'ok');
  assert.equal(state.last_alert_at,now);
  await monitorTick(env,now+900000);assert.equal(monitorState(sqlite).last_alert_at,now);
  // A direct/orphaned R2 object is not in the D1 accounting, but still counts in the audit.
  objects.set('orphan',new Uint8Array(910));
  await monitorTick(env,now+1800000);state=monitorState(sqlite);
  assert.equal(state.snapshot.r2.lastComplete.bytes,910);assert.equal(state.snapshot.globalCapacity.level,'critical');assert.equal(state.snapshot.publicCapacity.level,'full');
  objects.set('orphan',new Uint8Array(1000));
  await monitorTick(env,now+2700000);assert.equal(monitorState(sqlite).snapshot.globalCapacity.level,'full');
  objects.clear();sqlite.prepare('UPDATE packs SET total_bytes=100 WHERE id=?').run(id);
  await monitorTick(env,now+3600000);state=monitorState(sqlite);assert.equal(state.alert_key,'ok:ok:ok');assert.equal(state.last_alert_at,now+3600000);
  await monitorTick(env,now+1800000);assert.equal(monitorState(sqlite).checked_at,now+3600000);
  const status=await (await req('/api/admin/storage','GET',null,monitorKey)).json();assert.equal(status.accountedBytes,160);assert.equal(status.scan,undefined);assert.equal(status.cursor,undefined);
  // Patrol never invokes deletion, including expired legacy garbage or drafts.
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM sync_legacy_garbage').get().n,1);
});
test('R2 audit uses bounded pagination, resumes and alerts on errors without reporting false recovery',async()=>{
  const {env,sqlite}=setup();Object.assign(env,{MAX_STORAGE_BYTES:'100',MAX_PUBLIC_STORAGE_BYTES:'80'});
  let calls=0;
  env.STICKERS.list=async({cursor})=>{
    calls++;const index=Number(cursor||0)+1;
    return {objects:[{size:20}],truncated:index<5,cursor:String(index)};
  };
  const now=Date.now();await monitorTick(env,now);
  let state=monitorState(sqlite);assert.equal(calls,4);assert.equal(state.snapshot.r2.status,'in_progress');assert.equal(state.snapshot.r2.partialBytes,80);assert.equal(state.snapshot.r2.lastComplete,null);
  await monitorTick(env,now+900000);state=monitorState(sqlite);assert.equal(calls,5);assert.equal(state.snapshot.r2.lastComplete.bytes,100);assert.equal(state.snapshot.globalCapacity.level,'full');assert.equal(state.scan.cursor,null);
  env.STICKERS.list=async()=>{throw new Error('internal details should not leak');};
  await monitorTick(env,now+1800000);state=monitorState(sqlite);assert.equal(state.snapshot.r2.status,'failed');assert.equal(state.snapshot.globalCapacity.level,'full');assert.match(state.alert_key,/audit_error/);
  // One successful page after an interrupted inventory is not sufficient to clear the alert.
  env.STICKERS.list=async({cursor})=>({objects:[],truncated:true,cursor:String(Number(cursor||0)+1)});
  await monitorTick(env,now+2700000);assert.match(monitorState(sqlite).alert_key,/audit_error/);
  env.STICKERS.list=async()=>({objects:[],truncated:false});await monitorTick(env,now+3600000);assert.equal(monitorState(sqlite).alert_key,'ok:ok:ok');
});
test('emergency pause prevents existing anonymous jobs from uploading or finalizing, preserves reads, revocation and invited uploads',async()=>{
  const {env,req}=setup();enablePublic(env);await auto(req,deviceToken);
  const id=makeId('a');await prepPublic(req,id,deviceToken);
  env.PUBLIC_UPLOADS_PAUSED='true';
  const disabled=await prepPublic(req,id,deviceToken);assert.equal(disabled.status,503);assert.equal(disabled.headers.get('Retry-After'),'3600');
  assert.equal((await auto(req,'1'.repeat(64))).status,503);
  assert.equal((await req('/api/sync/packs/'+id+'/objects/'+hash(png),'PUT',png,ownerToken)).status,503);
  assert.equal((await req('/api/sync/packs/'+id+'/finalize','POST',null,ownerToken)).status,503);
  assert.equal((await req('/api/sync/packs/'+id,'GET',null,ownerToken)).status,200);
  assert.equal((await req('/api/packs/'+id,'DELETE',null,ownerToken)).status,200);
  const invited='2'.repeat(64);assert.equal((await req('/api/sync/device','POST',{deviceToken:invited},key)).status,201);
  assert.equal((await req('/api/sync/prepare','POST',{id:makeId('b'),ownerToken,pack:syncPack()},invited)).status,201);
});

test('capacity alert reminder repeats only after a day; status marks old snapshots stale',async()=>{
  const {env,sqlite,objects,req}=setup();Object.assign(env,{MAX_STORAGE_BYTES:'100',MAX_PUBLIC_STORAGE_BYTES:'80',MONITOR_KEY:monitorKey});
  objects.set('test',new Uint8Array(95));const now=Date.now()-2*86400000;
  await monitorTick(env,now);assert.equal(monitorState(sqlite).last_alert_at,now);
  await monitorTick(env,now+23*3600000);assert.equal(monitorState(sqlite).last_alert_at,now);
  await monitorTick(env,now+24*3600000);assert.equal(monitorState(sqlite).last_alert_at,now+24*3600000);
  assert.equal((await (await req('/api/admin/storage','GET',null,monitorKey)).json()).stale,true);
});

test('operator hold blocks every public access path and permits restoration without deleting originals',async()=>{
  const {req,create,sqlite,objects}=setup();
  const {id,ownerToken}=await (await create({stickers:[descriptor('a.png','image/png',png)]})).json();
  const base='/api/packs/'+id;
  assert.equal((await req(base+'/stickers/0','PUT',png,ownerToken)).status,200);
  assert.equal((await req(base+'/publish','POST',null,ownerToken)).status,200);
  assert.equal((await req(base)).status,200);
  sqlite.prepare('UPDATE packs SET moderation_hold_at=?, moderation_case_ref=? WHERE id=?').run(Date.now(),'case-001',id);
  for(const path of [base,base+'/stickers/0','/p/'+id])assert.equal((await req(path)).status,404);
  assert.equal(objects.size,1);
  assert.equal((await req(base+'/publish','POST',null,ownerToken)).status,409);
  sqlite.prepare('UPDATE packs SET moderation_hold_at=NULL WHERE id=?').run(id);
  assert.equal((await req(base+'/stickers/0')).status,200);
  const page=await (await req('/p/'+id)).text();
  assert.match(page,/檢舉貼圖包/);assert.match(page,new RegExp(id));
  sqlite.prepare('UPDATE packs SET moderation_hold_at=? WHERE id=?').run(Date.now(),id);
  assert.equal((await req(base,'DELETE',null,ownerToken)).status,200);
  assert.equal((await req(base)).status,404);
});

test('sync hold prevents resume and finalize, preserves shared assets and does not block other packs',async()=>{
  const {req,sqlite,objects}=setup(),id=makeId('a'),other=makeId('b');
  await req('/api/sync/device','POST',{deviceToken},key);
  for(const packId of [id,other]){
    const prep=await req('/api/sync/prepare','POST',{id:packId,ownerToken,pack:syncPack()},deviceToken);
    assert.equal(prep.status,201);
    for(const bytes of [png,gif])assert.equal((await req('/api/sync/packs/'+packId+'/objects/'+hash(bytes),'PUT',bytes,ownerToken)).status,200);
    assert.equal((await req('/api/sync/packs/'+packId+'/finalize','POST',null,ownerToken)).status,200);
  }
  sqlite.prepare('UPDATE packs SET moderation_hold_at=?, moderation_case_ref=? WHERE id=?').run(Date.now(),'case-002',id);
  assert.equal((await req('/api/sync/prepare','POST',{id,ownerToken,pack:syncPack()},deviceToken)).status,409);
  assert.equal((await req('/api/sync/packs/'+id+'/finalize','POST',null,ownerToken)).status,409);
  assert.equal((await req('/api/packs/'+id+'/stickers/0')).status,404);
  assert.equal((await req('/api/packs/'+other+'/stickers/0')).status,200);
  assert.equal(objects.size,2);
  sqlite.prepare('UPDATE packs SET moderation_hold_at=NULL WHERE id=?').run(id);
  assert.equal((await req('/api/packs/'+id+'/stickers/0')).status,200);
  assert.equal((await req('/api/sync/packs/'+id+'/finalize','POST',null,ownerToken)).status,200);
});
