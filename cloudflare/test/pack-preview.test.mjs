import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,webcrypto} from 'node:crypto';
import vm from 'node:vm';

const read=name=>readFileSync(new URL('../../gchat-stickers/'+name,import.meta.url),'utf8');
const locale=JSON.parse(read('_locales/zh_TW/messages.json'));
const t=(key,...args)=>locale[key].message.replace(/\$arg(\d+)\$/g,(_,n)=>args[Number(n)-1]);
const id='a'.repeat(32), origin='https://packs.example.com';
const bytes=new Uint8Array([1,2,3]);
const sha256=createHash('sha256').update(bytes).digest('hex');
const pack={id,title:'TGS1',author:'Author should not appear',license:'License should not appear',totalBytes:3,stickers:[{position:0,name:'test.gif',mime:'image/gif',bytes:3,sha256}]};

// Lightweight DOM adapter exercising the real preview and click handlers.
class Element {
  constructor(tag){this.tag=tag;this.children=[];this.attrs={};this.dataset={};this.listeners={};this.classList={toggle(){}};this.hidden=false;this.open=false;this.disabled=false;this.text='';}
  set textContent(value){this.text=String(value);this.children=[];}
  get textContent(){return this.text+this.children.map(n=>n.textContent).join('');}
  append(...nodes){for(const node of nodes)node.parent=this;this.children.push(...nodes);}
  replaceChildren(...nodes){this.text='';for(const node of this.children)node.parent=null;this.children=[];this.append(...nodes);}
  get isConnected(){return this.tag==='root'||!!this.parent?.isConnected;}
  removeAttribute(key){delete this.attrs[key];if(key==='src')delete this.src;}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);}
  focus(){}
  querySelectorAll(selectors){const tags=selectors.split(',');return this.children.flatMap(n=>[...(tags.includes(n.tag)?[n]:[]),...n.querySelectorAll(selectors)]);}
  addEventListener(name,fn){this.listeners[name]=fn;}
  setAttribute(key,value){this.attrs[key]=value;}
  getAttribute(key){return this.attrs[key]??null;}
  closest(selector){return selector===this.tag?this:null;}
  showModal(){this.open=true;}
  close(){this.open=false;}
}
async function setup({folders=[],failFirst=false,hold=false}={}){
  const root=new Element('root'), host=new Element('host'), listeners={}, calls=[], selected=[], toasts=[];
  let attempt=0, release, imageRequests=0;
  const document={createElement:tag=>new Element(tag),addEventListener:(name,fn)=>listeners[name]=fn};
  const ctx=vm.createContext({
    document,Element,URL,crypto:webcrypto,Blob,File,btoa,atob,GcsPackOrigin:origin,GcsI18n:{t},
    IntersectionObserver:class{constructor(fn){this.fn=fn;}observe(img){queueMicrotask(()=>this.fn([{target:img,isIntersecting:true}]));}unobserve(){}disconnect(){}},
    chrome:{runtime:{sendMessage(msg,done){if(msg.op==='image'){imageRequests++;done({ok:true,data:{data:btoa(String.fromCharCode(...bytes))}});}else{assert.equal(msg.op,'get');done({ok:true,data:pack});}}}},
    GcsSyncClient:{call:async(op,params)=>{calls.push([op,params.id]);attempt++;if(failFirst&&attempt===1)throw new Error('network_unavailable');if(hold)await new Promise(resolve=>release=resolve);return pack;}}
  });
  for(const name of ['pack-core.js','pack-remote.js','pack-ui.js'])vm.runInContext(read(name),ctx);
  const lifecycle={check:()=>true,onStop(){},call:fn=>new Promise(fn)};
  const remoteLibrary=ctx.GcsRemote.create(lifecycle);
  ctx.GcsPackUI.create({root,host,lifecycle,remoteLibrary,getFolders:async()=>folders,onCloudSaved:async saved=>{selected.push(saved.id);},toast:message=>toasts.push(message)});
  const img=new Element('img');img.setAttribute('alt','IH_'+id+'_test.gif');
  const reopen=()=>listeners.click({target:img,button:0,composedPath:()=>[img],preventDefault(){},stopImmediatePropagation(){}});
  reopen();
  const dialog=root.children.find(n=>n.tag==='dialog');
  // getPack, getFolders and packOwnership all resolve asynchronously.
  for(let i=0;i<100;i++){
    if(dialog.querySelectorAll('button').some(n=>n.textContent==='下載')||dialog.textContent.includes('已擁有這組貼圖。'))break;
    await new Promise(resolve=>setTimeout(resolve,1));
  }
  return {dialog,calls,selected,toasts,release:()=>release(),reopen,imageRequests:()=>imageRequests,remoteLibrary,root};
}
const buttons=dialog=>dialog.querySelectorAll('button').filter(n=>!n.hidden).map(n=>n.textContent);
const download=dialog=>dialog.querySelectorAll('button').find(n=>n.textContent==='下載');

test('sticker preview shows only title/count, preview and single download action; success opens pack and closes modal',async()=>{
  const {dialog,calls,selected,toasts,release}=await setup({hold:true});
  assert.equal(dialog.open,true);
  assert.deepEqual(buttons(dialog),['關閉','下載']);
  assert.equal(dialog.children[0].textContent,'TGS1');
  assert.equal(dialog.children[1].textContent,'1 張貼圖');
  assert.doesNotMatch(dialog.textContent,/Author|License|MB|複製連結|更多選項/);
  assert.equal(dialog.querySelectorAll('input,select').length,0);
  const action=download(dialog), pending=action.listeners.click();
  assert.equal(action.disabled,true);
  await action.listeners.click(); // Guard duplicate activation while the request is pending.
  assert.deepEqual(calls,[['collection-add',id]]);
  release();await pending;
  assert.deepEqual(selected,[id]);
  assert.equal(dialog.open,false);
  assert.deepEqual(toasts,['已加入 1 張貼圖']);
});

test('existing cloud or complete local pack has a close action only',async()=>{
  const cloud={remote:true,packMeta:{id}};
  const local={granted:true,packMeta:{id,status:'complete',files:{'test.gif':sha256}},handle:{getFileHandle:async()=>({getFile:async()=>new Blob([bytes])})}};
  for(const f of [cloud,local]){
    const {dialog,calls}=await setup({folders:[f]});
    assert.deepEqual(buttons(dialog),['關閉']);
    assert.match(dialog.textContent,/已擁有這組貼圖。/);
    assert.deepEqual(calls,[]);
  }
});

test('download failure leaves the preview open and permits retry',async()=>{
  const {dialog,calls,selected}=await setup({failFirst:true});
  const action=download(dialog);await action.listeners.click();
  assert.equal(dialog.open,true);assert.equal(action.disabled,false);
  assert.match(dialog.textContent,/暫時無法加入貼圖包，請再試一次。/);
  assert.deepEqual(selected,[]);
  await action.listeners.click();
  assert.equal(calls.length,2);assert.deepEqual(selected,[id]);assert.equal(dialog.open,false);
});

// Management UI uses the same real dialog implementation and a local Chrome
// storage/queue adapter; no live publishing or remote deletion occurs in tests.
const otherId='b'.repeat(32), queuedId='c'.repeat(32), token='d'.repeat(64);
const owner=(title)=>({origin,token,title});
const job=(id,title,status='retry')=>({id,origin,title,status,done:1,total:2,prepared:true,error:''});
const localFolder=(ids=[])=>({handle:{name:'我的分類'},granted:true,items:[{name:'test.gif'}],packMeta:ids.length?{id:ids.at(-1),status:'complete'}:null,packAssociations:ids.map(id=>({id,status:'complete'}))});
async function setupManage({jobs=[],records={},failQueue=false}={}){
  const root=new Element('root'), host=new Element('host'), calls=[], notifications=[];
  const storage=Object.fromEntries(Object.entries(records).map(([id,record])=>['gcsPackOwner_'+id,record]));
  let queue=jobs.slice();
  const ctx=vm.createContext({
    document:{createElement:tag=>new Element(tag),addEventListener(){}},Element,URL,crypto:webcrypto,Blob,GcsPackOrigin:origin,GcsI18n:{t},confirm:()=>true,
    IntersectionObserver:class{observe(){}disconnect(){}},
    chrome:{runtime:{sendMessage(msg,done){calls.push(['rpc',msg.op,msg.id,msg.token]);done({ok:true,data:msg.op==='get'?pack:{ok:true}});}},storage:{local:{
      get:async key=>key===null?{...storage}:{[key]:storage[key]},
      set:async values=>{calls.push(['set',...Object.keys(values)]);Object.assign(storage,values);},
      remove:async key=>{calls.push(['remove',key]);delete storage[key];}
    }}},
    GcsSyncClient:{call:async(op,params={})=>{
      calls.push([op,params.id]);
      if(op==='jobs'){if(failQueue)throw new Error('network_unavailable');return queue;}
      if(op==='retry'){queue=queue.map(j=>j.id===params.id?{...j,status:'queued'}:j);return;}
      if(op==='cancel'){queue=queue.filter(j=>j.id!==params.id);return;}
      throw new Error('unexpected operation');
    },enqueue:async values=>{calls.push(['enqueue',values.rightsConfirmed]);queue.push(job(queuedId,values.title,'queued'));return {id:queuedId,status:'queued'};},
    writeMarker:async(handle,job)=>calls.push(['marker',job.id])}
  });
  for(const name of ['pack-core.js','pack-ui.js'])vm.runInContext(read(name),ctx);
  const ui=ctx.GcsPackUI.create({root,host,lifecycle:{check:()=>true,onStop(){},call:fn=>new Promise(fn)},getFolders:async()=>[],onPublished:async()=>{},onCloudSaved:async()=>{},toast:message=>notifications.push(message)});
  return {ui,dialog:root.children.find(n=>n.tag==='dialog'),calls,storage,notifications};
}
const findButton=(dialog,label)=>dialog.querySelectorAll('button').find(n=>n.textContent===label);
const localMessage=key=>locale[key].message;
test('primary import menu has precisely two entries; controls are placed beside categories and in settings',()=>{
  const source=read('content.js');
  const menu=source.match(/<div class="import-menu"[^>]*>([\s\S]*?)<\/div>/)[1];
  assert.deepEqual([...menu.matchAll(/data-act="([^"]+)"/g)].map(m=>m[1]),['upload','telegram']);
  assert.match(source,/<div class="tab-list"[^>]*><\/div>\s*<button[^>]*data-act="addfolder"/);
  assert.match(source,/<button class="b tab-action"[^>]*data-act="pack-manage"/);
  assert.match(source,/<div class="srow" data-online-settings hidden>\s*<button[^>]*data-act="pack-online"/);
  assert.match(source,/packManageButton\.hidden = !GcsPackOrigin \|\| !active/);
  assert.match(source,/act === 'pack-manage' && f && GcsPackOrigin[^\n]*showManage\(f\)/);
  assert.doesNotMatch(source,/importToggle\.textContent = GcsI18n\.t\('pack_menu'\)/);
});
test('category management only displays associated jobs and owned records; all-record fallback remains accessible via settings',async()=>{
  const {ui,dialog}=await setupManage({jobs:[job(queuedId,'此分類待同步'),job(otherId,'其他分類工作')],records:{[id]:owner('此分類已發布'),[otherId]:owner('其他分類已發布')}});
  await ui.showManage(localFolder([id,queuedId]));
  assert.equal(dialog.children[0].textContent,'我的分類');
  assert.match(dialog.textContent,/此分類待同步|此分類已發布/);
  assert.match(dialog.textContent,/此分類待同步/);assert.match(dialog.textContent,/此分類已發布/);
  assert.doesNotMatch(dialog.textContent,/其他分類/);
  assert.equal(dialog.querySelectorAll('input').length,0);
  assert.ok(findButton(dialog,localMessage('pack_publish')));
  assert.ok(findButton(dialog,localMessage('pack_revoke')));
  await ui.showOnline();
  assert.equal(dialog.querySelectorAll('input').length,1);
  assert.doesNotMatch(dialog.textContent,/此分類已發布|其他分類已發布/);
  await findButton(dialog,localMessage('pack_manage')).listeners.click();
  assert.match(dialog.textContent,/此分類已發布/);assert.match(dialog.textContent,/其他分類已發布/);
  assert.match(dialog.textContent,/其他分類工作/);
  assert.equal(dialog.querySelectorAll('input').length,0);
});
test('scoped retry and cancel stay scoped; only actual owner record can revoke',async()=>{
  const {ui,dialog,calls,storage}=await setupManage({jobs:[job(queuedId,'待同步')],records:{[id]:owner('已發布'),[otherId]:owner('其他分類')}});
  await ui.showManage(localFolder([id,queuedId]));
  await findButton(dialog,localMessage('pack_sync_retry')).listeners.click();
  assert.ok(calls.some(c=>c[0]==='retry'&&c[1]===queuedId));
  assert.doesNotMatch(dialog.textContent,/其他分類/);
  await findButton(dialog,localMessage('pack_sync_cancel')).listeners.click();
  assert.ok(calls.some(c=>c[0]==='cancel'&&c[1]===queuedId));
  assert.doesNotMatch(dialog.textContent,/待同步/);
  await findButton(dialog,localMessage('pack_revoke')).listeners.click();
  assert.ok(calls.some(c=>c[0]==='rpc'&&c[1]==='delete'&&c[2]===id&&c[3]===token));
  assert.equal(storage['gcsPackRevoked_'+id],true);assert.equal(storage['gcsPackOwner_'+id],undefined);
  assert.ok(storage['gcsPackOwner_'+otherId]);
  assert.equal(findButton(dialog,localMessage('pack_revoke')),undefined);
});
test('collected cloud pack can only be viewed unless owner record exists',async()=>{
  const {ui,dialog,calls}=await setupManage({records:{[otherId]:owner('其他分類')}});
  await ui.showManage({handle:{name:'雲端收藏'},remote:true,granted:true,items:[{}],packMeta:{id,status:'complete'}});
  assert.deepEqual(buttons(dialog),[localMessage('pack_close'),localMessage('pack_view')]);
  assert.equal(findButton(dialog,localMessage('pack_revoke')),undefined);
  assert.equal(findButton(dialog,localMessage('pack_publish')),undefined);
  assert.equal(calls.some(c=>c[0]==='rpc'&&c[1]==='delete'),false);
});
test('explicit sharing rights remain mandatory and newly queued pack remains visible in selected category management',async()=>{
  const {ui,dialog,calls}=await setupManage();
  await ui.showManage(localFolder());await findButton(dialog,localMessage('pack_publish')).listeners.click();
  const publish=findButton(dialog,localMessage('pack_publish'));
  await publish.listeners.click();
  assert.equal(calls.some(c=>c[0]==='enqueue'),false);
  assert.match(dialog.textContent,/請確認貼圖包名稱與分享授權/);
  dialog.querySelectorAll('input').find(n=>n.type==='checkbox').checked=true;
  await publish.listeners.click();
  assert.ok(calls.some(c=>c[0]==='enqueue'&&c[1]===true));assert.ok(calls.some(c=>c[0]==='marker'&&c[1]===queuedId));
  assert.equal(dialog.children[0].textContent,'我的分類');
  assert.ok(findButton(dialog,localMessage('pack_sync_cancel')));
  assert.equal(dialog.querySelectorAll('input').length,0);
});
test('failed queue read does not hide owned pack revocation',async()=>{
  const {ui,dialog}=await setupManage({failQueue:true,records:{[id]:owner('可撤回')}});
  await ui.showManage(localFolder([id]));
  assert.ok(findButton(dialog,localMessage('pack_revoke')));
  assert.ok(findButton(dialog,localMessage('pack_sync_refresh')));
  assert.match(dialog.textContent,/network_unavailable/);
});

test('preview shares cached image with cloud category and reopens without an image request',async()=>{
  const {dialog,root,remoteLibrary,reopen,imageRequests}=await setup({folders:[{remote:true,packMeta:{id}}]});
  const wait=async predicate=>{
    for(let i=0;i<100&&!predicate();i++)await new Promise(resolve=>setTimeout(resolve,1));
    assert.ok(predicate());
  };
  await wait(()=>dialog.querySelectorAll('img')[0]?.src);
  const url=dialog.querySelectorAll('img')[0].src;
  assert.equal(imageRequests(),1);
  dialog.querySelectorAll('button')[0].listeners.click();
  const panelImg=new Element('img');root.append(panelImg);
  remoteLibrary.attach(panelImg,remoteLibrary.folder(pack).items[0]);
  assert.equal(panelImg.src,url);
  reopen();
  await wait(()=>dialog.querySelectorAll('img')[0]?.src);
  assert.equal(dialog.querySelectorAll('img')[0].src,url);
  assert.equal(imageRequests(),1);
});

test('pack report exposes only public pack ID and the store support link',async()=>{
  const {dialog,calls}=await setup();
  const disclosure=dialog.querySelectorAll('details').find(n=>n.textContent.includes(id));
  assert.ok(disclosure);
  assert.equal(disclosure.querySelectorAll('summary')[0].textContent,'檢舉貼圖包');
  const link=disclosure.querySelectorAll('a')[0];
  assert.equal(link.href,'https://chromewebstore.google.com/detail/giabdmiaplhplbngilbdilanifkcbceb');
  assert.equal(link.rel,'noopener noreferrer');
  assert.deepEqual(calls,[]);
  assert.deepEqual(buttons(dialog),['關閉','下載']);
});

test('material terms changes require a fresh local acceptance, and policies are localized',()=>{
  const ctx=vm.createContext({});
  vm.runInContext(read('terms-policy.js'),ctx);
  assert.equal(ctx.GcsTerms.version,'1.6');
  assert.equal(ctx.GcsTerms.isAccepted({version:'1.5',acceptedAt:'2026-12-25T00:00:00Z'}),false);
  assert.equal(ctx.GcsTerms.isAccepted({version:'1.6',acceptedAt:'2026-12-25T00:00:00Z'}),true);
  const languages=['zh_TW','en','ja'].map(lang=>JSON.parse(read('_locales/'+lang+'/messages.json')));
  const keys=['terms_share_license','terms_conduct','terms_report','privacy_extra','privacy_rights','pack_report','pack_report_hint','policy_support'];
  for(const lang of languages){
    assert.deepEqual(Object.keys(lang).sort(),Object.keys(languages[0]).sort());
    for(const k of keys)assert.ok(lang[k].message);
    assert.match(lang.privacy_version.message,/1\.8.*1\.3\.4/);
  }
  assert.ok(!read('terms.html').includes('ghostwolf90@gmail.com'));
  assert.ok(!read('privacy.html').includes('ghostwolf90@gmail.com'));
});
