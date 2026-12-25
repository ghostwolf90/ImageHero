// Publish existing first-level local sticker folders using the same API as the extension.
// Default is a dry run. Publishing requires an explicit rights confirmation and a local secret.
import { readFile, readdir, stat, writeFile, rename, unlink, chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname, join, basename } from 'node:path';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { retryPublication } from './src/publish-retry.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here,'../stickers');
const ledgerPath = join(here,'.local-pack-publish.json');
const lockPath = ledgerPath+'.lock';
const config = await readFile(join(here,'../gchat-stickers/pack-config.js'),'utf8');
const origin = JSON.parse(config.match(/GcsPackOrigin\s*=\s*("(?:[^"\\]|\\.)*")\s*;/)?.[1] || '""');
if (!origin || new URL(origin).origin !== origin || new URL(origin).protocol !== 'https:') throw new Error('Configure the production HTTPS endpoint first.');
const ext = { png:'image/png',apng:'image/png',gif:'image/gif',jpg:'image/jpeg',jpeg:'image/jpeg',jfif:'image/jpeg',webp:'image/webp',avif:'image/avif' };
const sha = data=>createHash('sha256').update(data).digest('hex');
const idValid = id=>typeof id==='string' && /^[a-f0-9]{32}$/.test(id);
const tokenValid = token=>typeof token==='string' && /^[^\s]{16,256}$/.test(token);
const metaPath = folder=>join(folder,'.imagehero-pack.json');
const maxFile=5*1024*1024, maxPack=100*1024*1024, maxCount=200;
const mib = n=>(n/1048576).toFixed(2);
const fmt = error=>String(error?.message||error);
const args=process.argv.slice(2);
const flags=new Set(['--dry-run','--publish','--list','--revoke','--folder','--license','--confirm-rights']);
for(let i=0;i<args.length;i++){
  if(!flags.has(args[i]))throw new Error('Unknown option: '+args[i]);
  if(['--revoke','--folder','--license'].includes(args[i])){if(!args[++i])throw new Error('Missing option value');}
}
const findArg=flag=>args.includes(flag)?args[args.indexOf(flag)+1]:null;
const foldersOnly=new Set(args.flatMap((arg,i)=>arg==='--folder'?[args[i+1]]:[]));
const revokeId=findArg('--revoke');
const suppliedLicense=findArg('--license');
const confirmedRights=args.includes('--confirm-rights');
if((suppliedLicense!==null||confirmedRights)&&(!args.includes('--publish')||!suppliedLicense||!confirmedRights))throw new Error('--license and --confirm-rights must be used together with --publish.');
if([...foldersOnly].some(name=>basename(name)!==name||name.startsWith('.')))throw new Error('Invalid folder name');
if([args.includes('--publish'),args.includes('--list'),!!revokeId,args.includes('--dry-run')].filter(Boolean).length>1)throw new Error('Choose only one operation.');

async function readJSON(path,fallback=null){
  try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}
}
async function saveLedger(ledger){
  const temp=ledgerPath+'.'+randomUUID()+'.tmp';
  await writeFile(temp,JSON.stringify(ledger,null,2)+'\n',{mode:0o600,flag:'wx'});
  try{await rename(temp,ledgerPath);await chmod(ledgerPath,0o600);}catch(e){await unlink(temp).catch(()=>{});throw e;}
}
async function api(path,method='GET',token,body){
  const headers={};
  if(token)headers.Authorization='Bearer '+token;
  if(body!==undefined && !Buffer.isBuffer(body)){headers['Content-Type']='application/json';body=JSON.stringify(body);}
  else if(body!==undefined)headers['Content-Type']='application/octet-stream';
  return retryPublication(async()=>{
    const res=await fetch(origin+path,{method,headers,body,redirect:'error',credentials:'omit',signal:AbortSignal.timeout(90000)});
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw Object.assign(new Error(data.error || 'HTTP '+res.status),{status:res.status,retryAfter:Number(res.headers.get('Retry-After'))||0});
    return data;
  },{log:(error,delay,attempt)=>console.log('Temporary failure:',fmt(error),'· retry',attempt,'in',Math.ceil(delay/1000),'s')});
}
function verifyManifest(pack,plan,id){
  if(!pack || pack.id!==id || !Array.isArray(pack.stickers) || pack.stickers.length!==plan.stickers.length || pack.totalBytes!==plan.total)return false;
  return pack.stickers.every((s,i)=>{
    const expected=plan.stickers[i];
    return s.position===i && s.name===expected.name && s.mime===expected.mime && s.bytes===expected.bytes && s.sha256===expected.sha256;
  });
}
function expectedFiles(plan){return Object.fromEntries(plan.stickers.map(s=>[s.name,s.sha256]));}
function matchMeta(meta,plan){return !!meta && meta.origin===origin && idValid(meta.id) && meta.status==='complete' &&
  meta.files && Object.keys(meta.files).length===plan.stickers.length && plan.stickers.every(s=>Object.hasOwn(meta.files,s.name)&&meta.files[s.name]===s.sha256);}
async function writeMeta(plan,id){
  const old=await readJSON(metaPath(plan.folder));
  if(old){if(old.id===id && matchMeta(old,plan))return;throw new Error('Existing pack metadata does not match; refusing to overwrite it: '+plan.name);}
  await writeFile(metaPath(plan.folder),JSON.stringify({id,origin,status:'complete',files:expectedFiles(plan)})+'\n',{flag:'wx'});
}
async function buildPlans(){
  const dirs=(await readdir(root,{withFileTypes:true})).filter(d=>d.isDirectory()&&!d.name.startsWith('.')&&(!foldersOnly.size||foldersOnly.has(d.name))).sort((a,b)=>a.name.localeCompare(b.name));
  if(!dirs.length)throw new Error('No sticker categories found.');
  if(foldersOnly.size!==0&&dirs.length!==foldersOnly.size)throw new Error('One or more requested sticker categories do not exist.');
  const plans=[];
  for(const d of dirs){
    const folder=join(root,d.name), listing=await readdir(folder,{withFileTypes:true});
    const stickers=[];let total=0;
    for(const entry of listing.filter(e=>e.isFile()&&!e.name.startsWith('.')).sort((a,b)=>a.name.localeCompare(b.name,'en',{numeric:true}))){
      const e=entry.name.split('.').pop().toLowerCase();
      if(!Object.hasOwn(ext,e))throw new Error('Unsupported file in '+d.name+': '+entry.name);
      if(entry.name.length>180||/[/\\:*?"<>|\u0000-\u001f\u007f]/.test(entry.name))throw new Error('Invalid file name: '+entry.name);
      const file=join(folder,entry.name), bytes=(await stat(file)).size;
      if(bytes<1||bytes>maxFile)throw new Error('File size exceeds limit: '+entry.name);
      const data=await readFile(file);
      if(data.length!==bytes)throw new Error('File changed while scanning: '+entry.name);
      total+=bytes;stickers.push({name:entry.name,mime:ext[e],bytes,sha256:sha(data)});
    }
    if(!stickers.length)continue;
    if(stickers.length>maxCount||total>maxPack)throw new Error('Pack exceeds limits: '+d.name);
    if(new Set(stickers.map(s=>s.name.toLowerCase())).size!==stickers.length)throw new Error('Duplicate filename: '+d.name);
    const plan={name:d.name,folder,stickers,total};
    plan.meta=await readJSON(metaPath(folder));
    if(plan.meta&&!matchMeta(plan.meta,plan))throw new Error('Existing pack metadata differs; no files will be changed: '+d.name);
    plans.push(plan);
  }
  if(!plans.length)throw new Error('No stickers found.');
  return plans;
}
async function withLock(fn){
  try{await writeFile(lockPath,String(process.pid),{flag:'wx',mode:0o600});}
  catch(e){if(e.code==='EEXIST')throw new Error('Another publish command is active. If it was interrupted, confirm no process is running before removing '+lockPath);throw e;}
  try{return await fn();}finally{await unlink(lockPath).catch(()=>{});}
}
async function run(){
  const ledger=await readJSON(ledgerPath,{origin,packs:{}});
  if(ledger.origin!==origin)throw new Error('Receipt belongs to a different worker; refusing to use its credentials.');
  if(args.includes('--list')){
    for(const record of Object.values(ledger.packs))console.log(record.folder,record.status,origin+'/p/'+record.id);
    return;
  }
  if(revokeId){
    if(!idValid(revokeId))throw new Error('Invalid pack ID.');
    const rec=Object.values(ledger.packs).find(r=>r.id===revokeId);
    if(!rec||!tokenValid(rec.ownerToken))throw new Error('No local management credential for this pack.');
    if(!process.stdin.isTTY)throw new Error('Run in an interactive terminal.');
    const rl=createInterface({input:process.stdin,output:process.stdout});
    const answer=await rl.question('Revoke '+rec.folder+'? Existing downloaded copies will remain. Type YES: ');rl.close();
    if(answer!=='YES')return;
    await withLock(async()=>{
      const current=await readJSON(ledgerPath,{origin,packs:{}});
      const record=current.packs[rec.folder];
      if(!record||record.id!==revokeId)throw new Error('Receipt changed; try again.');
      try{await api('/api/packs/'+record.id,'DELETE',record.ownerToken);}catch(e){if(e.status!==404)throw e;}
      const folder=join(root,record.folder);
      const meta=await readJSON(metaPath(folder));
      if(meta?.origin===origin&&meta.id===record.id)await unlink(metaPath(folder));
      delete current.packs[record.folder];await saveLedger(current);
      console.log('Revoked:',record.folder);
    });
    return;
  }
  const plans=await buildPlans();
  console.log('ImageHero:',origin);
  for(const p of plans)console.log(p.name.padEnd(12),String(p.stickers.length).padStart(3)+' images',mib(p.total)+' MiB',p.meta?'(already linked)':'');
  console.log('Total:',plans.reduce((n,p)=>n+p.stickers.length,0),'images,',mib(plans.reduce((n,p)=>n+p.total,0))+' MiB');
  if(!args.includes('--publish')){console.log('Dry run only; no upload, no changes.');return;}
  const invitation=process.env.PUBLISH_KEY;
  if(!tokenValid(invitation)&&!ledger.deviceToken)throw new Error('Set PUBLISH_KEY in your current terminal session (do not paste it into chat or commit it).');
  const validLicense=value=>!!value&&value.length<=250&&!/[\u0000-\u001f\u007f]/.test(value);
  let license=suppliedLicense?.trim(),answer;
  if(confirmedRights){
    if(!validLicense(license))throw new Error('Enter a valid license/source statement (1–250 characters).');
    console.log('Sharing rights explicitly confirmed by --confirm-rights.');
  }else{
    if(!process.stdin.isTTY)throw new Error('Run in an interactive terminal or explicitly supply --license and --confirm-rights.');
    const rl=createInterface({input:process.stdin,output:process.stdout});
    try{
      console.log('Only publish folders for which you have redistribution permission. Anyone with a pack link can download the original files.');
      license=(await rl.question('License/source statement for the selected packs (if rights differ, use --folder): ')).trim();
      if(!validLicense(license))throw new Error('Enter a valid license/source statement (1–250 characters).');
      answer=await rl.question('I confirm sharing rights for ALL selected files and consent to upload them. Type YES: ');
    }finally{rl.close();}
    if(answer!=='YES'){console.log('Cancelled; nothing uploaded.');return;}
  }
  await withLock(async()=>{
    const current=await readJSON(ledgerPath,{origin,packs:{}});
    if(current.origin!==origin)throw new Error('Receipt belongs to another worker.');
    // Existing v1 receipts remain resumable, but every new publication uses v2 CAS.
    if(!current.deviceToken){
      if(!tokenValid(invitation))throw new Error('Publishing invitation is required for first device authorization.');
      // Persist the candidate before enrollment; a lost HTTP response must not
      // create a second management device when the command is resumed.
      const candidate=current.pendingDeviceToken||randomBytes(32).toString('hex');
      current.pendingDeviceToken=candidate;await saveLedger(current);
      await api('/api/sync/device','POST',invitation,{deviceToken:candidate});
      current.deviceToken=candidate;delete current.pendingDeviceToken;await saveLedger(current);
    }
    for(const plan of plans){
      // Re-use existing source metadata only when the folder matches it exactly.
      if(plan.meta){
        const pack=await api('/api/packs/'+plan.meta.id);
        if(!verifyManifest(pack,plan,plan.meta.id))throw new Error('Existing published pack no longer matches '+plan.name);
        console.log('Already published:',origin+'/p/'+plan.meta.id);continue;
      }
      const payload={title:plan.name,author:'',license,rightsConfirmed:true,stickers:plan.stickers};
      const fingerprint=sha(JSON.stringify(payload));
      let rec=current.packs[plan.name];
      if(rec&&rec.fingerprint!==fingerprint)throw new Error('An earlier publication for '+plan.name+' uses different files or license. Inspect with --list, revoke if appropriate, then retry.');
      if(!rec){
        rec={folder:plan.name,id:randomBytes(16).toString('hex'),ownerToken:randomBytes(32).toString('hex'),fingerprint,status:'draft',storageVersion:2};
        current.packs[plan.name]=rec;await saveLedger(current);
      }
      const path='/api/packs/'+rec.id;
      let pack;
      if(rec.storageVersion===2){
        const prep=await api('/api/sync/prepare','POST',current.deviceToken,{id:rec.id,ownerToken:rec.ownerToken,pack:payload});
        if(prep.id!==rec.id||!Array.isArray(prep.missing))throw new Error('Invalid sync response');
        for(const hash of prep.missing){
          const item=plan.stickers.find(s=>s.sha256===hash);if(!item)throw new Error('Invalid missing image');
          const data=await readFile(join(plan.folder,item.name));
          if(data.length!==item.bytes||sha(data)!==item.sha256)throw new Error('File changed after confirmation: '+item.name);
          await api('/api/sync/packs/'+rec.id+'/objects/'+hash,'PUT',rec.ownerToken,data);
          console.log(plan.name,'uploaded missing object',hash.slice(0,12));
        }
        pack=await api('/api/sync/packs/'+rec.id+'/finalize','POST',rec.ownerToken);
      }else{
        try{pack=await api(path);}catch(e){if(e.status!==404)throw e;}
        if(!pack){
          for(let i=0;i<plan.stickers.length;i++){
            const item=plan.stickers[i],data=await readFile(join(plan.folder,item.name));
            if(data.length!==item.bytes||sha(data)!==item.sha256)throw new Error('File changed after confirmation: '+item.name);
            await api(path+'/stickers/'+i,'PUT',rec.ownerToken,data);
          }
          pack=await api(path+'/publish','POST',rec.ownerToken);
        }
      }
      if(!verifyManifest(pack,plan,rec.id))throw new Error('Published manifest does not match '+plan.name);
      rec.status='published';await saveLedger(current);
      await writeMeta(plan,rec.id);
      console.log('Published:',origin+'/p/'+rec.id);
    }
  });
}
try{await run();}catch(e){console.error('Stopped:',fmt(e));console.error('Any created pack receipt is retained. Use --list to see it; a draft can be resumed with the same license or removed with --revoke ID.');process.exitCode=1;}
