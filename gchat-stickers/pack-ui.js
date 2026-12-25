globalThis.GcsPackUI = (() => {
  const C = GcsPackCore, t = (key,...args) => GcsI18n.t('pack_'+key,...args);
  const META = '.imagehero-pack.json';
  async function readMeta(handle) {
    try {
      const file = await (await handle.getFileHandle(META)).getFile();
      if (file.size > 100000) return null;
      const m = JSON.parse(await file.text());
      return m.origin === GcsPackOrigin && C.idPattern.test(m.id) && ['importing','complete'].includes(m.status) && m.files && typeof m.files === 'object' ? m : null;
    } catch { return null; }
  }
  async function readAssociations(handle) {
    const entries=[];const old=await readMeta(handle);if(old&&old.status==='complete')entries.push(old);
    try{
      for await(const [name,fh] of handle.entries()){
        if(fh.kind!=='file'||!/^\.imagehero-pack-[a-f0-9]{32}\.json$/.test(name))continue;
        try{const file=await fh.getFile();if(file.size>100000)continue;const m=JSON.parse(await file.text());
          if(m.origin===GcsPackOrigin&&C.idPattern.test(m.id)&&['pending','complete'].includes(m.status)&&m.files&&typeof m.files==='object')entries.push(m);
        }catch{}
      }
    }catch{}
    return entries.sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));
  }
  function create({ root,host,lifecycle,toast,getFolders,onPublished,onCloudSaved,remoteLibrary }) {
    const active = lifecycle.check;
    const element = (tag, text, cls) => {
      const el = document.createElement(tag);
      if (text != null) el.textContent=text;
      if (cls) el.className=cls;
      return el;
    };
    const style = element('style');
    style.textContent = `
      .ih-pack-dialog{ width:min(490px,calc(100vw - 24px));max-height:calc(100vh - 32px);margin:auto;
        border:1px solid var(--border);border-radius:18px;background:var(--bg);color:var(--fg);
        padding:20px;box-shadow:0 16px 60px #0004;font:14px system-ui,sans-serif;overflow:auto; }
      .ih-pack-dialog::backdrop{background:#0006}
      .ih-pack-dialog [hidden]{display:none!important}
      .ih-pack-dialog h2{font-size:20px;line-height:1.25;margin:0 0 14px;overflow-wrap:anywhere}
      .ih-pack-dialog p{margin:10px 0;line-height:1.5;overflow-wrap:anywhere}
      .ih-pack-dialog label:not(.ih-check){display:grid;gap:5px;margin:10px 0;font-weight:600}
      .ih-pack-dialog input:not([type=checkbox]),.ih-pack-dialog select{width:100%;box-sizing:border-box;padding:9px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--fg);font:inherit}
      .ih-pack-dialog button.b{font-size:14px;padding:9px 12px}
      .ih-pack-dialog .ih-check{display:flex;gap:8px;align-items:start;line-height:1.45;margin:12px 0}
      .ih-pack-dialog .ih-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:16px}
      .ih-pack-dialog .ih-status{min-height:1.4em;color:var(--muted);overflow-wrap:anywhere}
      .ih-pack-dialog .ih-status.error{color:#c83b3b}
      .ih-pack-dialog .ih-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(82px,1fr));gap:8px;max-height:min(44vh,320px);overflow:auto;padding:2px}
      .ih-pack-dialog .ih-img{aspect-ratio:1;min-width:0;background:var(--item-bg);display:grid;place-items:center;border-radius:9px;overflow:hidden}
      .ih-pack-dialog .ih-img img{width:100%;height:100%;object-fit:contain;grid-area:1/1}
      .ih-pack-dialog .ih-img img:not([src]){visibility:hidden}
      .ih-pack-dialog .ih-img:has(img:not([src]))::after{content:'…';grid-area:1/1}
      .ih-pack-dialog .ih-img:has(img[alt="⚠"])::after{content:'⚠'}
      .ih-pack-dialog .ih-record{border-top:1px solid var(--border);padding:9px 0;display:flex;gap:8px;align-items:center}
      .ih-pack-dialog .ih-record span{flex:1;overflow-wrap:anywhere}
      .ih-pack-dialog .ih-report{margin-top:8px;color:var(--muted);font-size:12px}
      .ih-pack-dialog .ih-report summary{cursor:pointer;width:fit-content;text-decoration:underline}
      .ih-pack-dialog .ih-report code{user-select:all;overflow-wrap:anywhere}
      .ih-pack-dialog .ih-report a{color:var(--fg);text-decoration:underline}
    `;
    const dialog = element('dialog',null,'ih-pack-dialog');
    dialog.setAttribute('aria-label',t('title'));
    root.append(style,dialog);
    let busy=false, generation=0, focusBefore=null;
    const cleanup=()=>{
      generation++;
      dialog.replaceChildren();
      remoteLibrary?.prune();
    };
    const close=()=>{
      if(busy) return;
      cleanup();
      if(dialog.open) dialog.close();
      focusBefore?.focus?.(); focusBefore=null;
    };
    dialog.addEventListener('cancel', e=>{e.preventDefault();close();});
    lifecycle.onStop(()=>{busy=false;cleanup();if(dialog.open)dialog.close();});
    function reset(title) {
      cleanup();
      if (!dialog.open) { focusBefore=root.activeElement || document.activeElement; dialog.showModal(); }
      dialog.replaceChildren(element('h2',title));
      return generation;
    }
    const status = () => {const n=element('p','','ih-status');n.setAttribute('role','status');dialog.append(n);return n;};
    const report=(n,message,error=false)=>{n.textContent=message;n.classList.toggle('error',error);};
    const syncError=code=>['rate_limited','enrollment_quota_reached','public_publish_quota_reached','service_quota_reached','device_quota_reached','device_revoked','public_publishing_disabled','pack_unavailable'].includes(code)?t('sync_error_'+code):code;
    const errorMessage=e=>t('error',syncError(String(e?.message||e)));
    const actions=()=>{const n=element('div',null,'ih-actions');dialog.append(n);return n;};
    const button=(label,action,primary=false)=>{
      const b=element('button',label,'b'+(primary?' primary':''));b.type='button';b.addEventListener('click',action);return b;
    };
    const cancelButton=()=>button(t('close'),close);
    const field=(label,input)=>{const l=element('label',label);l.append(input);dialog.append(l);return input;};
    const input=(value='',type='text',max=80)=>{const el=element('input');el.value=value;el.type=type;el.maxLength=max;return el;};
    function setBusy(on) {
      busy=on;dialog.querySelectorAll('button,input,select').forEach(n=>{if(on){n.dataset.ihWasDisabled=String(n.disabled);n.disabled=true;}else if(n.dataset.ihWasDisabled!==undefined){n.disabled=n.dataset.ihWasDisabled==='true';delete n.dataset.ihWasDisabled;}});
    }
    async function rpc(op,params={}) {
      if (!active()) throw new Error('extension_disabled');
      const result = await lifecycle.call(done=>chrome.runtime.sendMessage({type:'gcs-pack',op,...params},done));
      if (!result?.ok) throw new Error(result?.error||'network_unavailable');
      return result.data;
    }
    async function ownerRecords() {
      const all=await chrome.storage.local.get(null);
      return Object.fromEntries(Object.entries(all).filter(([k])=>k.startsWith('gcsPackOwner_')).map(([k,v])=>[k.slice('gcsPackOwner_'.length),v]));
    }
    async function ownerRecord(id,value) {
      // Update one record in storage; retain deletion credentials in the Chrome profile only.
      const key='gcsPackOwner_'+id;
      if(value) await chrome.storage.local.set({[key]:value});else await chrome.storage.local.remove(key);
    }
    function showOffline() {
      reset(t('title'));dialog.append(element('p',t('not_configured')));actions().append(cancelButton());
    }
    async function showOnline() {
      if(busy)return;
      if(!GcsPackOrigin)return showOffline();
      reset(t('online'));
      const value=field(t('link'),input('', 'url', 240));value.placeholder=GcsPackOrigin+'/p/…';
      const info=status(), bar=actions();
      const open=()=>{const id=C.parseLink(value.value.trim());if(!id)return report(info,t('invalid_link'),true);showPack(id);};
      // A separate all-packs view also keeps access to jobs or owner records
      // when the original local folder has been removed or its marker is missing.
      bar.append(button(t('manage'),()=>showManage()),cancelButton(),button(t('view'),open,true));
      value.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();open();}});
      value.focus();
    }
    async function showManage(folder=null, extraId=null) {
      if(busy)return;
      if(!GcsPackOrigin)return showOffline();
      const scoped=!!folder;
      const gen=reset(scoped?folder.handle.name:t('manage'));
      const associated=new Set([...(folder?.packAssociations||[]).map(m=>m.id),folder?.packMeta?.id,extraId].filter(id=>C.idPattern.test(id||'')));
      const matches=id=>!scoped||associated.has(id);
      const info=status();
      const bar=actions();
      bar.append(cancelButton());
      if(scoped&&folder.granted&&!folder.remote&&folder.items?.length){
        bar.append(button(t('publish'),()=>showPublish(folder),true));
      }
      report(info,t('loading'));
      // Read the two local sources independently so failure to load queue state
      // never hides otherwise accessible revocation credentials (and vice versa).
      const [jobsResult,recordsResult]=await Promise.allSettled([GcsSyncClient.call('jobs'),ownerRecords()]);
      if(gen!==generation||!active())return;
      const jobs=jobsResult.status==='fulfilled'?jobsResult.value:[];
      const records=recordsResult.status==='fulfilled'?recordsResult.value:{};
      const pending=jobs.filter(j=>j.status!=='published'&&j.status!=='cancelled'&&j.origin===GcsPackOrigin&&C.idPattern.test(j.id)&&matches(j.id));
      const owned=Object.entries(records).filter(([id,r])=>C.idPattern.test(id)&&r?.origin===GcsPackOrigin&&matches(id));
      const listed=new Set([...pending.map(j=>j.id),...owned.map(([id])=>id)]);
      const reopen=()=>showManage(folder,extraId);
      const refreshError=jobsResult.status==='rejected'||recordsResult.status==='rejected';
      report(info,refreshError?errorMessage(jobsResult.status==='rejected'?jobsResult.reason:recordsResult.reason):'',refreshError);
      if(pending.length||refreshError)dialog.append(button(t('sync_refresh'),reopen));
      if(pending.length){
        dialog.append(element('h3',t('sync_queue')));
        for(const j of pending){
          const row=element('div',null,'ih-record');
          row.append(element('span',j.title+' · '+t('sync_status_'+j.status)+' '+j.done+'/'+j.total+(j.error?' · '+syncError(j.error):'')));
          if(j.prepared)row.append(button(t('view'),()=>showPack(j.id)));
          if(['retry','failed','auth_required'].includes(j.status))row.append(button(t('sync_retry'),async()=>{
            setBusy(true);
            try{await GcsSyncClient.call('retry',{id:j.id});setBusy(false);await reopen();}
            catch(e){setBusy(false);report(info,errorMessage(e),true);}
          }));
          if(j.status!=='cancelling')row.append(button(t('sync_cancel'),async()=>{
            if(!confirm(t('sync_cancel_confirm')))return;
            setBusy(true);
            try{await GcsSyncClient.call('cancel',{id:j.id});setBusy(false);await reopen();}
            catch(e){setBusy(false);report(info,errorMessage(e),true);}
          }));
          dialog.append(row);
        }
      }
      if(owned.length){
        if(scoped||pending.length)dialog.append(element('h3',t('manage_published')));
        for(const [id,r] of owned){
          const row=element('div',null,'ih-record');
          row.append(element('span',r.title),button(t('view'),()=>showPack(id)),button(t('revoke'),async()=>{
            if(!confirm(t('revoke_confirm')))return;
            setBusy(true);
            try{
              try{await rpc('delete',{id,token:r.token});}catch(e){if(e.message!=='not_found')throw e;}
              await chrome.storage.local.set({['gcsPackRevoked_'+id]:true});await ownerRecord(id,null);
              row.remove();report(info,t('revoked'));
            }catch(e){report(info,errorMessage(e),true);}
            finally{setBusy(false);}
          }));
          dialog.append(row);
        }
      }
      if(!refreshError&&!pending.length&&!owned.length&&(!scoped||!folder.remote))report(info,t('manage_empty'));
      // A collected pack (or imported local marker) can be viewed but cannot
      // be revoked unless this Chrome profile actually owns the pack credential.
      if(scoped&&folder.packMeta?.id&&associated.has(folder.packMeta.id)&&!listed.has(folder.packMeta.id)){
        const id=folder.packMeta.id;
        const revokedKey='gcsPackRevoked_'+id;
        try{
          const revoked=(await chrome.storage.local.get(revokedKey))[revokedKey];
          if(gen!==generation||!active())return;
          if(revoked&&!refreshError)report(info,t('revoked'));
          else if(!revoked&&(folder.remote||folder.packMeta.status==='complete'))bar.append(button(t('view'),()=>showPack(id)));
        }catch(e){if(gen===generation)report(info,errorMessage(e),true);}
      }
    }
    async function showPublish(folder) {
      if(busy)return;if(!GcsPackOrigin)return showOffline();
      if(folder?.remote){showPack(folder.packMeta.id);return;}
      if(!folder?.granted||!folder.items?.length){toast(t('no_folder'));return;}
      reset(t('publish'));
      const title=field(t('name'),input(folder.handle.name.slice(0,80)));
      const details=element('details'), summary=element('summary',t('optional_info'));
      const author=input(), authorLabel=element('label',t('author'));authorLabel.append(author);details.append(summary,authorLabel);dialog.append(details);
      dialog.append(element('p',t('sync_notice')));
      const check=element('input');check.type='checkbox';
      const label=element('label',null,'ih-check');label.append(check,element('span',t('rights')));dialog.append(label);
      const info=status(),bar=actions();
      bar.append(cancelButton(),button(t('publish'),async()=>{
        if(!check.checked||!title.value.trim())return report(info,t('missing_fields'),true);
        setBusy(true);
        try{
          const job=await GcsSyncClient.enqueue({items:folder.items.slice(),title:title.value.trim(),author:author.value.trim(),license:C.SHARE_ATTESTATION,rightsConfirmed:true,
            progress:(n,total)=>report(info,t('preparing',n,total))});
          await GcsSyncClient.writeMarker(folder.handle,job);
          await onPublished(folder,job);report(info,t('sync_queued'));toast(t('sync_queued'));
          setBusy(false);await showManage(folder,job.id);
        }catch(e){report(info,errorMessage(e),true);}
        finally{setBusy(false);}
      },true));
    }
    async function showPack(id) {
      if(busy||!C.idPattern.test(id))return;
      if(!GcsPackOrigin)return showOffline();
      let gen=reset(t('title'));
      let info=status();
      report(info,t('loading'));actions().append(cancelButton());
      try{
        const pack=await rpc('get',{id});
        if(gen!==generation)return;
        if(pack?.status==='pending'&&pack.id===id){report(info,t('sync_pending'));actions().append(button(t('sync_refresh'),()=>showPack(id),true));return;}
        if(!C.validManifest(pack)||pack.id!==id)throw new Error('invalid_manifest');
        reset(pack.title);const current=generation;gen=current;
        dialog.append(element('p',t('sticker_count',pack.stickers.length)));
        const grid=element('div',null,'ih-grid');dialog.append(grid);
        for(const s of pack.stickers){
          const cell=element('div',null,'ih-img'),img=element('img');
          cell.title=s.name;img.alt='';cell.append(img);grid.append(cell);
          remoteLibrary.attach(img,{remote:{pack,sticker:s}});
        }
        const reportPanel=element('details',null,'ih-report');
        const supportLink=element('a',GcsI18n.t('policy_support'));
        supportLink.href='https://chromewebstore.google.com/detail/giabdmiaplhplbngilbdilanifkcbceb';
        supportLink.target='_blank';supportLink.rel='noopener noreferrer';
        const supportRow=element('p');supportRow.append(supportLink);
        reportPanel.append(element('summary',t('report')),element('p',t('report_hint')),element('code',pack.id),supportRow);
        dialog.append(reportPanel);
        const note=status();info=note;report(note,t('checking_collection'));
        const bar=actions();
        bar.append(cancelButton());
        const roots=await getFolders();if(current!==generation)return;
        const ownership=await C.packOwnership(pack,roots);if(current!==generation)return;
        if(ownership!=='none'){
          report(note,t('already_saved'));
          return;
        }
        note.hidden=true;
        const download=button(t('download'),async()=>{
          if(busy||current!==generation||!active())return;
          setBusy(true);note.hidden=false;report(note,t('downloading'));
          try{
            // Installing the cloud-backed pack needs only its manifest. Images
            // download automatically when displayed or sent, without a folder picker.
            const saved=await GcsSyncClient.call('collection-add',{id});
            if(current!==generation||!active())return;
            await onCloudSaved(saved);
            if(current!==generation||!active())return;
            setBusy(false);close();toast(t('downloaded',pack.stickers.length));
          }catch(e){
            lifecycle.failure?.(e);
            if(current===generation&&active())report(note,t('download_failed'),true);
          }finally{if(current===generation)setBusy(false);}
        },true);
        download.title=t('download_hint');
        bar.append(download);
      }catch(e){if(gen===generation)report(info,errorMessage(e),true);}
    }
    function identifyImage(img) {
      // Google Chat can expose the original attachment filename in any of these attributes.
      // Do not read entire messages or scan chat history.
      for(let el=img,depth=0;el&&depth<4;el=el.parentElement,depth++){
        for(const attr of ['alt','title','aria-label','download','data-filename']){
          const id=C.parseMarker(el.getAttribute(attr));if(id)return id;
        }
        // A nearby attachment download control may carry the original name.
        // Only inspect a small container with this exact single image.
        if(depth > 0 && el.querySelectorAll('img').length === 1) {
          for(const control of Array.from(el.querySelectorAll('[download],[data-filename]')).slice(0,6)) {
            const id=C.parseMarker(control.getAttribute('download')) || C.parseMarker(control.getAttribute('data-filename'));
            if(id)return id;
          }
          const links=Array.from(el.querySelectorAll('a[href]')).slice(0,6).map(a=>C.parseLink(a.href)||C.parseLink(a.textContent.trim())).filter(Boolean);
          if(new Set(links).size===1)return links[0];
        }
      }
      return '';
    }
    document.addEventListener('click',e=>{
      if(!GcsPackOrigin||busy||!active()||e.button!==0||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||e.composedPath().includes(host))return;
      const node=e.target;
      if(!(node instanceof Element)||node.closest('[contenteditable=true]'))return;
      const link=node.closest('a[href]'), img=node.closest('img');
      const id=(link && (C.parseLink(link.href)||C.parseLink(link.textContent.trim())))||(img && identifyImage(img));
      if(!id)return;
      e.preventDefault();e.stopImmediatePropagation();showPack(id);
    },{capture:true,signal:lifecycle.signal});
    async function taggedFile(sticker,file) {
      const meta=sticker.packMeta;
      if(!meta||!['complete','pending'].includes(meta.status)||!C.idPattern.test(meta.id))return {file};
      if(meta.status==='pending'){
        const key='gcsSyncState_'+meta.id;
        const state=(await chrome.storage.local.get(key).catch(()=>({})))[key];
        if(!state?.prepared||['cancelled','cancelling','failed'].includes(state.status))return {file,pending:true};
      }
      const revokedKey='gcsPackRevoked_'+meta.id;
      try { if((await chrome.storage.local.get(revokedKey))[revokedKey])return {file}; } catch { return {file}; }
      const expected=Object.hasOwn(meta.files,sticker.name)?meta.files[sticker.name]:null;
      if(!C.hashPattern.test(expected||''))return {file};
      try{
        const original=await sticker.handle.getFile();
        if(original.size>C.MAX_FILE||await C.sha(await original.arrayBuffer())!==expected)return {file};
        return {file:new File([file],C.marker(meta.id)+file.name,{type:file.type,lastModified:file.lastModified})};
      }catch{return {file};}
    }
    return {showOnline,showManage,showPublish,taggedFile};
  }
  return {create,readMeta,readAssociations};
})();
