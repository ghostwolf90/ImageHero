const $ = id => document.getElementById(id);
const {check,credentials,zip,crc,unpack} = HeroArchive;
const tab = Number(new URLSearchParams(location.search).get('tab'));
const language = chrome.i18n.getUILanguage();
const lang = language.startsWith('zh') ? 0 : language.startsWith('ja') ? 2 : 1;
const t = (zh,en,ja) => [zh,en,ja][lang];
const labels = {
  out:t('建立備份','Create backup','バックアップを作成'),
  include:t('包含外部資料夾與 Telegram 圖片','Include folders and Telegram images','外部フォルダと Telegram 画像を含める'),
  protect:t('加密保存已發布貼圖包的管理權限','Encrypt and include pack management rights','公開済みパックの管理権限を暗号化して保存'),
  warning:t('只有管理憑證會加密。請妥善保存 ZIP 和密碼，遺失密碼無法取回權限。取消勾選管理權限後，新電腦將無法用此檔撤回貼圖包。','Only management credentials are encrypted. Keep the ZIP and password safe. Without both, you cannot transfer revocation rights.','管理情報のみ暗号化されます。撤回権限の移行には ZIP とパスワードの両方が必要です。'),
  save:t('下載 ZIP','Download ZIP','ZIP を保存'),
  into:t('從備份還原','Restore from backup','バックアップから復元'),
  policy:t('只匯入自己建立的備份。合併會套用備份的外觀和尺寸，保留較高的英雄進度。線上收藏會連線重新取得。','Use only your own backup. Merge applies saved appearance and size, keeps higher progress and fetches cloud collections online.','自分のバックアップのみ使用してください。外観とサイズを適用し、高い進捗を保持し、オンラインでコレクションを再取得します。'),
  restore:t('合併還原','Merge and restore','統合して復元')
};
document.title = document.querySelector('h1').textContent = chrome.i18n.getMessage('backup_title');
for (const [id,label] of Object.entries(labels)) $(id).textContent = label;
$('password').placeholder = $('unlock').placeholder = t('管理密碼（至少 12 個字元）','Management password (12+ characters)','管理パスワード（12文字以上）');
$('repeat').placeholder = t('再次輸入密碼','Confirm password','パスワードを再入力');
const status = value => $('status').textContent = value;
const prefs = ['theme','fabBg','fabSize','fabIcon','fabPos','sendSize','activeTab','pins','recent','heroProgress'];
const ownerPrefix = 'gcsPackOwner_';
const library = GcsLocalStore;
const core = GcsPackCore;
const local = 'builtin-local';
const storage = chrome.storage.local;
const sync = async (op,id) => {
  const result = await chrome.runtime.sendMessage({type:'gcs-pack-sync',op,id});
  if (!result?.ok) throw new Error('cloud_error');
  return result.data;
};
async function source(params) {
  const reply = await chrome.tabs.sendMessage(tab,{type:'backup-source',...params},{frameId:0});
  if (!reply || reply.error) throw new Error('folder_error');
  return reply.data;
}
function owners(values) {
  const rows = [];
  for (const [key,r] of Object.entries(values)) {
    const id = key.slice(ownerPrefix.length);
    if (key.startsWith(ownerPrefix) && core.idPattern.test(id) && r?.origin===GcsPackOrigin &&
        !values['gcsPackRevoked_'+id]) {
      check(typeof r.token==='string' && core.hashPattern.test(r.token) && typeof r.title==='string' && r.title.length<=80);
      rows.push({id,token:r.token,title:r.title});
    }
  }
  return rows.sort((a,b)=>a.id.localeCompare(b.id));
}
function summary(images,packs,count) {
  const bytes = images.reduce((n,image)=>n+image.size,0);
  return t('圖片','Images','画像')+' '+images.length+'  ·  '+(bytes/1048576).toFixed(2)+' MiB  ·  '+
    t('線上收藏','Cloud packs','クラウド')+' '+packs.length+'  ·  '+t('管理憑證','Owner keys','管理権限')+' '+count;
}
let plan, preview;
function describe() {
  $('secret').hidden = !$('owners').checked;
  $('inventory').textContent = summary(plan.images,plan.packs,$('owners').checked ? plan.records.length : 0)+
    '\n'+[...new Set(plan.images.map(i=>i.label))].join(' · ')+
    (plan.errors.length?'\n'+t('無法讀取，將略過','Unreadable, will skip','読み込み不可')+'\n'+plan.errors.join('\n'):'');
}
async function scan() {
  const snapshot = await library.handle({op:'list'});
  const values = await storage.get(null);
  const records = owners(values);
  const foreign = Object.entries(values).filter(([k,r])=>k.startsWith(ownerPrefix) && r?.origin!==GcsPackOrigin);
  const packs = GcsPackOrigin ? await sync('collection-list') : [];
  const images = snapshot.entries.map(entry=>({
    fid:entry.group?.id||local,label:entry.group?.name||t('我的貼圖','My stickers','マイスタンプ'),
    name:entry.name,size:entry.bytes,read:()=>library.readBlob(entry)
  }));
  const errors = foreign.map(([,r])=>r?.title||'Cloud service');
  async function scanFolder(root,child) {
    const label = child || root.name;
    try {
      const {children,files} = await source({op:'list',root:root.id,child});
      for (const {name,size} of files) {
        images.push({fid:child ? root.id+'~'+encodeURIComponent(child) : root.id,label,name,size,
          read:async()=>new Blob([core.decode(await source({op:'read',root:root.id,child,name}))])});
      }
      for (const name of children) await scanFolder(root,name);
    } catch { errors.push(root.name+(child?'/'+child:'')); }
  }
  if ($('external').checked) {
    try {
      for (const root of await source({op:'roots'})) await scanFolder(root,'');
    } catch {
      errors.push(t('無法連線至 Google Chat，外部資料夾未納入。','Chat unavailable. External folders omitted.','Chat に接続できないため外部フォルダを除外しました。'));
    }
  }
  plan = {images,packs,records,errors};
  $('owners').disabled = !records.length;
  $('owners').checked = records.length>0;
  describe();
  $('save').disabled = false;
}
const limit = t('超過本機容量。每張最多 20 MiB，合計 2,000 張、512 MiB。','Library limit: 20 MiB per file, 2,000 images and 512 MiB total.','上限は各20 MiB、合計2,000枚・512 MiBです。');
async function save() {
  const {images,packs,records,errors} = plan;
  // New jobs can finish or be revoked while the user reviews the inventory.
  const latest = owners(await storage.get(null));
  if (JSON.stringify(latest)!==JSON.stringify(records)) {
    await scan();
    status(t('管理權限已變更，請確認最新數量後再下載。','Management rights changed. Review the new count before downloading.','管理権限が変更されました。件数を再確認してください。'));
    return;
  }
  const meta = {format:'ImageHero/1',settings:await storage.get(prefs),images:[],
    packs:packs.map(p=>({id:p.id,title:p.title})),skipped:[...errors]};
  if ($('owners').checked) {
    const password = $('password').value;
    if (password.length<12 || password!==$('repeat').value) throw new Error('password');
    meta.owners = await credentials(password,null,records);
    meta.owners.count = records.length;
  }
  if (errors.length && !confirm(t('有項目無法讀取，仍要建立部分備份嗎？','Some items are unavailable. Create a partial backup?','一部を除外して作成しますか？'))) {
    status('');
    return;
  }
  const entries = [];
  let total = 0;
  for (const {fid,label,name,read} of images) {
    status((entries.length+meta.skipped.length-errors.length+1)+' / '+images.length);
    let blob,bytes;
    try {
      blob = await read();
      if (!blob.size || blob.size>20*1024*1024) throw new Error('file_size');
      bytes = new Uint8Array(await blob.arrayBuffer());
    } catch { meta.skipped.push(label+'/'+name); continue; }
    total += blob.size;
    if (total>512*1024*1024 || entries.length>=2000) throw new Error('local_library_full');
    meta.images.push({fid,label,name,size:blob.size,hash:await core.sha(bytes)});
    entries.push({path:'images/'+entries.length,blob,checksum:crc(bytes)});
  }
  if (meta.skipped.length>errors.length && !confirm(t('部分圖片讀取失敗，仍要下載嗎？','Some images failed. Download anyway?','一部の画像を除外して保存しますか？')+'\n'+meta.skipped.join('\n'))) {
    status(meta.skipped.join('\n'));
    return;
  }
  const data = new TextEncoder().encode(JSON.stringify(meta));
  check(data.length<=16*1024*1024);
  const archive = zip([{path:'ImageHero.json',blob:new Blob([data]),checksum:crc(data)},...entries]);
  const link = document.createElement('a');
  link.download = 'ImageHero-'+new Date().toISOString().slice(0,10)+'.zip';
  link.href = URL.createObjectURL(archive);
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),60000);
  $('password').value = $('repeat').value = '';
  status(t('已建立備份，請確認下載完成。','Backup created. Check your downloads.','作成しました。ダウンロードを確認してください。')+
    '\n'+summary(meta.images,packs,meta.owners?records.length:0)+
    (meta.skipped.length?'\n'+t('未備份','Skipped','除外')+'\n'+meta.skipped.join('\n'):''));
}
async function inspect() {
  preview = null;
  $('preview').textContent = $('unlock').value = '';
  $('restore').disabled = $('unlock').hidden = true;
  if (!$('file').files.length) return;
  let meta;
  try { meta = await unpack($('file').files[0]); }
  catch { throw new Error('invalid_backup'); }
  if (meta.owners) check(Number.isSafeInteger(meta.owners.count) && meta.owners.count>0);
  check(Array.isArray(meta.packs) && meta.packs.every(p=>typeof p.id==='string' && core.idPattern.test(p.id) && typeof p.title==='string'));
  check(meta.settings && Array.isArray(meta.skipped) && meta.skipped.every(x=>typeof x==='string'));
  for (const image of meta.images) {
    image.size = image.blob.size;
    if (image.fid!==local) {
      const id = /^restored-[a-f0-9]{64}$/.test(image.fid) ? image.fid :
        'restored-'+await core.sha(new TextEncoder().encode(image.fid+'/'+image.label));
      image.group = {id,name:image.label};
    } else delete image.group;
    if (!library.validName(image.name)) {
      const ext = image.name.slice(image.name.lastIndexOf('.'));
      image.name = 'sticker-'+image.hash.slice(0,12)+ext;
    }
    check(library.validName(image.name));
  }
  $('preview').textContent = summary(meta.images,meta.packs,meta.owners?'🔒 '+meta.owners.count:0)+'\n'+
    [...new Set(meta.images.map(i=>i.label)),...meta.packs.map(p=>p.title)].join(' · ')+
    (meta.skipped.length?'\n'+t('未備份','Skipped','除外')+'\n'+meta.skipped.join('\n'):'');
  $('unlock').hidden = !meta.owners;
  preview = meta;
  $('restore').disabled = false;
  status('');
}

function mergeSettings(saved,current,keys,ids) {
  const patch = {};
  const remap = key => keys.get(key) || key;
  for (const [field,allowed] of Object.entries({
    theme:['dark','light'],fabSize:[36,44,56],fabBg:['blue','none'],sendSize:[0,40,80,120,160,256]
  })) {
    if (allowed.includes(saved[field])) patch[field] = saved[field];
  }
  const icon = saved.fabIcon;
  if (icon?.type==='emoji' && typeof icon.value==='string' && icon.value.length<=64)
    patch.fabIcon = {type:'emoji',value:icon.value};
  if (icon?.type==='image' && typeof icon.data==='string' && /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(icon.data))
    patch.fabIcon = {type:'image',data:icon.data};
  if (Number.isFinite(saved.fabPos?.right) && Number.isFinite(saved.fabPos.bottom))
    patch.fabPos = {right:saved.fabPos.right,bottom:saved.fabPos.bottom};
  if (typeof saved.activeTab==='string') patch.activeTab = ids.get(saved.activeTab)||saved.activeTab;
  for (const field of ['pins','recent']) {
    const previous = current[field] || [];
    const incoming = Array.isArray(saved[field]) ? saved[field].filter(k=>typeof k==='string').map(remap) : [];
    patch[field] = [...new Set([...previous,...incoming])];
    if (field==='recent') patch[field] = patch[field].slice(0,24);
  }
  if (saved.heroProgress) {
    const before = current.heroProgress || {}, progress = {};
    for (const field of ['xp','days','totalUses','totalImports','fateDone']) {
      const n = saved.heroProgress[field];
      progress[field] = Math.max(before[field]||0,Number.isSafeInteger(n)&&n>=0?n:0);
    }
    progress.revision = (before.revision||0)+1;
    const day = saved.heroProgress.day;
    if (before.day) progress.day = before.day;
    if (typeof day?.date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(day.date) &&
        ['import','fate'].includes(day.bonus) && [0,1,2,3].includes(day.uses)) {
      const same = before.day?.date===day.date;
      if (!before.day || before.day.date<day.date || same) {
        progress.day = {date:day.date,uses:Math.max(day.uses,same?before.day.uses:0),bonus:day.bonus,
          target:typeof day.target==='string'?remap(day.target):null,bonusDone:!!(day.bonusDone || (same && before.day.bonusDone))};
      }
    }
    patch.heroProgress = progress;
  }
  return patch;
}
async function restore() {
  const {images,packs,settings,owners:envelope} = preview;
  let records = [];
  if (envelope) {
    try { records = await credentials($('unlock').value,envelope); }
    catch { throw new Error('password'); }
    check(Array.isArray(records) && records.length===envelope.count);
    for (const r of records) {
      check(typeof r.id==='string' && core.idPattern.test(r.id) && typeof r.token==='string' &&
        core.hashPattern.test(r.token) && typeof r.title==='string' && r.title.length<=80);
    }
  }
  check(await GcsTerms.hasConsent());
  const keys = new Map(), ids = new Map();
  const names = await library.merge(images);
  for (const image of images) {
    const fid = image.group?.id || local;
    ids.set(image.fid,fid);
    keys.set(image.key,fid+'/'+names.get(image.key));
  }
  const current = await storage.get(null);
  const patch = mergeSettings(settings,current,keys,ids);
  const skipped = [];
  let restored = 0;
  for (const {id,title,token} of records) {
    const key = ownerPrefix+id;
    if (current['gcsPackRevoked_'+id] || (current[key] && (current[key].token!==token || current[key].origin!==GcsPackOrigin))) {
      skipped.push(title+' '+id);
      continue;
    }
    patch[key] = {origin:GcsPackOrigin,title,token};
    restored++;
  }
  await storage.set(patch);
  $('unlock').value = '';
  const existing = new Set();
  if (packs.length && GcsPackOrigin) {
    try {
      for (const pack of await sync('collection-list')) existing.add(pack.id);
    } catch { /* Retry each individual collection below. */ }
  }
  for (const {id,title} of packs) {
    if (existing.has(id)) continue;
    status(title);
    try { await sync('collection-add',id); existing.add(id); }
    catch { skipped.push(title+' '+id); }
  }
  status(t('已合併。請重新整理 Google Chat，從「線上貼圖包 → 管理我的發布」查看發布紀錄。','Merged. Reload Google Chat and open Online packs → Manage.','統合しました。Google Chat を再読み込みし、オンラインパック → 管理を開いてください。')+
    '\n'+summary(images,packs.filter(p=>existing.has(p.id)),restored)+
    (skipped.length?'\n'+t('無法取得或權限衝突','Unavailable or conflicting','取得不可または競合')+'\n'+skipped.join('\n'):''));
}
async function run(task) {
  const controls = [...document.querySelectorAll('button,input')];
  const disabled = controls.map(el=>el.disabled);
  controls.forEach(el=>el.disabled=true);
  status(t('處理中…','Working…','処理中…'));
  try {
    if (!await GcsTerms.hasConsent()) throw new Error('consent_required');
    await task();
    if (task===restore) {
      plan = null;
      $('inventory').textContent = '';
      $('secret').hidden = true;
      $('owners').checked = false;
      $('refresh').hidden = false;
    }
    if (task===scan) { status(''); $('refresh').hidden = true; }
  } catch (e) {
    if (task===scan) $('refresh').hidden = false;
    const messages = {
      local_library_full:limit,
      password:t('密碼錯誤、兩次輸入不一致或不足 12 字元。','Check password, confirmation and minimum length (12).','パスワードと確認入力を確認してください（12文字以上）。'),
      consent_required:t('請先同意使用條款。','Accept the terms first.','利用規約に同意してください。'),
      invalid_backup:t('備份格式不符或內容損毀。','Invalid or damaged backup.','バックアップが無効です。')
    };
    status(Object.hasOwn(messages,e.message)?messages[e.message]:t('操作失敗。請確認貼圖頁仍開啟、資料夾已授權、檔案完整且空間足夠，再重試。','Check the Chat tab, folder permissions, archive and disk space, then retry.','Chat タブ、フォルダ権限、ファイル、空き容量を確認して再試行してください。'));
  } finally {
    controls.forEach((el,i)=>el.disabled=disabled[i]);
    $('save').disabled = !plan;
    $('owners').disabled = !plan?.records.length;
    $('restore').disabled = !preview;
  }
}
$('refresh').textContent = t('重新掃描','Rescan','再スキャン');
$('refresh').onclick = () => run(scan);
$('external').onchange = () => { plan = null; $('inventory').textContent = ''; run(scan); };
$('owners').onchange = describe;
$('save').onclick = () => run(save);
$('file').onchange = () => run(inspect);
$('restore').onclick = () => navigator.locks.request('imagehero-restore',{ifAvailable:true},lock=>{
  if (lock) return run(restore);
  status(t('另一個視窗正在還原。','Another restore is running.','別の復元が進行中です。'));
});
run(scan);
