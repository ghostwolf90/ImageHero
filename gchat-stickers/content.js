(async () => {
  if (window.top !== window) return;
  if (window.__gcStickerLoaded) return;
  window.__gcStickerLoaded = true;
  const lifecycle = GcsTerms.createPageLifecycle();
  if (!(await GcsTerms.waitForConsent(lifecycle)) || !lifecycle.check()) return;
  GcsSyncClient.bindLifecycle(lifecycle);
  const active = lifecycle.check;

  const IMG_EXT = /\.(gif|png|jpe?g|jfif|webp|apng|avif|bmp|ico|svg)$/i;
  const MAX_RECENT = 8;
  const LEGACY_KEY = 'stickers'; // v1.x 存在 chrome.storage 的舊貼圖

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const stripExt = (n) => n.replace(/\.[^.]+$/, '');
  const keyOf = (it) => `${it.fid}/${it.name}`;

  // ---------- 記住最後聚焦的輸入框 ----------
  let lastEditable = null;
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (el && el.isContentEditable) lastEditable = el;
  }, { capture: true, signal: lifecycle.signal });

  const isVisible = (el) => el.isConnected && el.getClientRects().length > 0;
  function findComposer() {
    if (lastEditable && isVisible(lastEditable)) return lastEditable;
    const list = [...document.querySelectorAll('div[contenteditable="true"]')].filter(isVisible);
    return list[list.length - 1] || null;
  }

  // ---------- 儲存：IndexedDB 放資料夾 handle，chrome.storage 放設定 ----------
  const DB = 'gchat-stickers', STORE = 'kv';
  const { get: kvGet, set: kvSet, remove: kvRemove } = GcsTerms.createFolderStore(lifecycle, DB, STORE);
  const sget = (defaults) => lifecycle.call(done => chrome.storage.local.get(defaults, done), defaults);
  const sset = (obj) => lifecycle.call(done => chrome.storage.local.set(obj, done));
  const sremove = (key) => lifecycle.call(done => chrome.storage.local.remove(key, done));

  // 設定（啟動時讀入）
  let telegramFolderName = '';
  let telegramCategoryName = '';
  let settings = { sendSize: 0, activeTab: null, fabPos: null, pins: [], recent: [], theme: 'light',
    fabIcon: { type: 'emoji', value: '😀' }, fabBg: 'blue', fabSize: 44 };
  const settingsReady = sget(settings).then((d) => { settings = { ...settings, ...d }; });

  // ---------- 資料夾 ----------
  const remoteLibrary = GcsRemote.create(lifecycle);
  const localLibrary = GcsLocalLibrary.create(lifecycle);
  let folders = []; // { id, handle, granted, error, items: [{ fid, name, handle, url }] }
  let foldersLoaded = null;

  function loadFolders() {
    if (!foldersLoaded) {
      foldersLoaded = (async () => {
        let saved = await kvGet('folders');
        if (!active()) return;
        // v2/v3 只有一個資料夾，存在 'dir'。
        const legacy = await kvGet('dir');
        if (!active()) return;
        if (!saved) {
          saved = legacy ? [{ id: 'f1', handle: legacy }] : [];
          if (legacy) {
            if (!(await kvSet('folders', saved))) return;
            await migrateRecentFile(legacy, 'f1');
          }
        }
        // 只有新資料已保存後才移除舊版資料夾 Handle，避免移除分頁後仍留著舊授權參照。
        if (legacy) await kvRemove('dir');
        if (!active()) return;
        folders = saved.map((f) => ({ id: f.id, handle: f.handle, hiddenChildren: f.hiddenChildren || [], granted: false, error: false, items: [] }));
      })().catch(error => {
        foldersLoaded = null;
        throw error;
      });
    }
    return foldersLoaded;
  }
  const saveFolders = () => kvSet('folders', folders.filter(f => !f.parentId && !f.remote && !f.builtin).map(f => ({
    id: f.id, handle: f.handle, hiddenChildren: f.hiddenChildren || []
  })));

  // 舊版的「最近使用」存在資料夾裡的 .gchat-recent.json，搬到 chrome.storage
  async function migrateRecentFile(handle, fid) {
    try {
      if ((await handle.queryPermission({ mode: 'readwrite' })) !== 'granted') return;
      const fh = await handle.getFileHandle('.gchat-recent.json');
      const arr = JSON.parse(await (await fh.getFile()).text());
      if (Array.isArray(arr)) {
        await settingsReady;
        settings.recent = arr.filter((x) => typeof x === 'string').map((n) => `${fid}/${n}`);
        await sset({ recent: settings.recent });
      }
    } catch (e) { /* 沒有就算了 */ }
  }

  // 第一版存在瀏覽器裡的貼圖，搬到第一個資料夾
  async function migrateLegacyStickers(f) {
    const d = await sget({ [LEGACY_KEY]: [] });
    const legacy = d[LEGACY_KEY] || [];
    if (!legacy.length) return;
    let n = 0;
    for (const s of legacy) {
      try {
        const bin = atob(s.data.split(',')[1]);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        await writeFile(f, s.name, new Blob([u8], { type: s.type }));
        n++;
      } catch (e) { /* 略過 */ }
    }
    if (!active()) return;
    await sremove(LEGACY_KEY);
    toast(GcsI18n.t('moved_old', n, f.handle.name));
  }

  async function checkPerm(f, request) {
    if(f.remote||f.builtin)return true;
    const o = { mode: 'readwrite' };
    try {
      if ((await f.handle.queryPermission(o)) === 'granted') return (f.granted = true);
      if (request && (await f.handle.requestPermission(o)) === 'granted') return (f.granted = true);
    } catch (e) { /* 失敗視為沒權限 */ }
    return (f.granted = false);
  }

  async function addFolder() {
    if (!active()) return;
    if (!window.showDirectoryPicker) {
      toast(GcsI18n.t('folder_unsupported'));
      return;
    }
    let handle;
    try {
      handle = await window.showDirectoryPicker({ id: 'gchat-stickers', mode: 'readwrite' });
    } catch (e) {
      return; // 取消
    }
    await loadFolders();
    if (!active()) return;
    for (const f of folders) {
      if(f.remote||f.builtin)continue;
      try {
        if (await f.handle.isSameEntry(handle)) {
          settings.activeTab = f.id;
          sset({ activeTab: f.id });
          toast(GcsI18n.t('folder_exists', handle.name));
          render(true);
          return f;
        }
      } catch (e) { /* 略過 */ }
    }
    const f = { id: 'f' + Date.now().toString(36), handle, hiddenChildren: [], granted: true, error: false, items: [] };
    const isFirst = !folders.some(f=>!f.remote&&!f.builtin);
    folders.push(f);
    if (!(await saveFolders())) return;
    settings.activeTab = f.id;
    sset({ activeTab: f.id });
    if (isFirst) await migrateLegacyStickers(f);
    render(true);
    return f;
  }

  async function removeFolder(f) {
    if (!active() || f.builtin) return;
    if (!confirm(GcsI18n.t('remove_folder_confirm', f.handle.name))) return;
    if(f.remote)await GcsSyncClient.call('collection-remove',{id:f.packMeta.id});
    const parent = folders.find(folder => folder.id === f.parentId);
    if (parent && !parent.hiddenChildren.includes(f.handle.name)) {
      parent.hiddenChildren.push(f.handle.name);
    }
    const removed = folders.filter(folder => folder === f || folder.parentId === f.id);
    folders = folders.filter(folder => !removed.includes(folder));
    if (!(await saveFolders())) return;
    const removedKey = key => removed.some(folder => key.startsWith(folder.id + '/'));
    settings.pins = settings.pins.filter(key => !removedKey(key));
    settings.recent = settings.recent.filter(key => !removedKey(key));
    if (removed.some(folder => settings.activeTab === folder.id)) settings.activeTab = folders[0]?.id || null;
    sset({ pins: settings.pins, recent: settings.recent, activeTab: settings.activeTab });
    render(true);
  }

  async function uniqueName(f, name) {
    const base = stripExt(name);
    const ext = name.slice(base.length);
    let candidate = name, i = 1;
    while (true) {
      try {
        await f.handle.getFileHandle(candidate);
        candidate = `${base} (${i++})${ext}`;
      } catch (e) {
        return candidate;
      }
    }
  }

  async function writeFile(f, name, blob, overwrite = false) {
    if (!active()) throw new Error(GcsI18n.t('disabled'));
    if(f.builtin)return (await localLibrary.add(name,blob)).name;
    const finalName = overwrite ? name : await uniqueName(f, name);
    if (!active()) throw new Error(GcsI18n.t('disabled'));
    const fh = await f.handle.getFileHandle(finalName, { create: true });
    const writer = await fh.createWritable();
    try {
      await writer.write(blob);
      await writer.close();
    } catch (error) {
      // 寫入失敗時取消暫存，避免復原操作誤刪既有原檔。
      try { await writer.abort(); } catch (_) { /* 已關閉 */ }
      throw error;
    }
    return finalName;
  }

  // ---------- 索引：讀所有已授權資料夾的貼圖 ----------
  const urlCache = new Map();
  let indexing = null;

  // 授權根目錄後，直接將第一層子資料夾顯示成可獨立管理的分頁。
  // 子分類由根目錄重新掃描，因此匯入新分類也會自動出現。
  async function expandCategories() {
    const roots = folders.filter(folder => !folder.parentId && !folder.remote && !folder.builtin);
    const expanded = [];
    for (const root of roots) {
      root.hasCategories = false;
      expanded.push(root);
      if (!(await checkPerm(root, false))) continue;
      const children = [];
      try {
        for await (const [name, handle] of root.handle.entries()) {
          if (handle.kind !== 'directory' || name.startsWith('.') || root.hiddenChildren?.includes(name)) continue;
          let alreadyRegistered = false;
          for (const other of roots) {
            if (other === root) continue;
            try {
              if (await other.handle.isSameEntry(handle)) { alreadyRegistered = true; break; }
            } catch (error) { /* 可能已無法存取 */ }
          }
          root.hasCategories = true;
          if (!alreadyRegistered) {
            children.push({ id: root.id + '~' + encodeURIComponent(name), parentId: root.id,
              handle, granted: true, error: false, items: [] });
          }
        }
      } catch (error) { /* 根目錄仍可在索引時顯示讀取錯誤 */ }
      children.sort((a, b) => a.handle.name.localeCompare(b.handle.name, undefined, { numeric: true }));
      expanded.push(...children);
    }
    // 在目錄掃描期間新增或移除的根目錄留待下一次更新。
    const currentRoots = folders.filter(folder => !folder.parentId && !folder.remote && !folder.builtin);
    const cloud = folders.filter(folder=>folder.remote||folder.builtin);
    folders = expanded.filter(folder => currentRoots.some(root => root === folder || root.id === folder.parentId));
    for (const root of currentRoots) if (!folders.includes(root)) folders.push(root);
    folders.push(...cloud);
  }

  async function buildIndex() {
    if (!active()) return;
    await loadFolders();
    await settingsReady;
    if (!active()) return;
    await expandCategories();
    // The private default category exists even on a fresh installation and is
    // independent of cloud service configuration or file-system permissions.
    try{
      const builtin=await localLibrary.load();
      if(!active())return;
      const categories = new Map();
      for (const item of builtin.items) {
        const group = item.builtin.group;
        if (!group) continue;
        if (!categories.has(group.id)) categories.set(group.id, {
          ...builtin, id:group.id, handle:{...builtin.handle,name:group.name},
          packMeta:null, packAssociations:[], items:[]
        });
        item.fid = group.id;
        categories.get(group.id).items.push(item);
      }
      builtin.items = builtin.items.filter(item => !item.builtin.group);
      folders=[builtin,...categories.values(),...folders.filter(f=>!f.builtin)];
    }catch(e){
      lifecycle.failure(e);
      if(!active())return;
      if(!folders.some(f=>f.builtin))folders.unshift({...localLibrary.folder(),error:true});
    }
    if(!active())return;
    if(GcsPackOrigin){
      try{const packs=await GcsSyncClient.call('collection-list');
        if(!active())return;
        const local=folders.filter(f=>!f.remote);folders=local.concat(packs.map(remoteLibrary.folder));
      }catch(e){lifecycle.failure(e);}
    }
    if (!active()) return;
    const used = new Set();
    for (const f of folders) {
      if (!active()) return;
      if(f.remote||f.builtin)continue;
      await checkPerm(f, false);
      if (!f.granted) { f.items = []; f.packMeta = null; f.packAssociations = []; f.error = false; continue; }
      try {
        const items = [];
        const metas = GcsPackOrigin ? await GcsPackUI.readAssociations(f.handle) : [];
        f.packMeta = metas.at(-1)||null;
        f.packAssociations = metas;
        for await (const [name, handle] of f.handle.entries()) {
          if (handle.kind !== 'file' || name.startsWith('.') || !IMG_EXT.test(name)) continue;
          let file;
          try { file = await handle.getFile(); } catch (e) { continue; }
          if (!active()) return;
          const ck = `${f.id}/${name}/${file.lastModified}/${file.size}`;
          let url = urlCache.get(ck);
          if (!url) {
            const blob = /\.svg$/i.test(name) ? new Blob([file], { type: 'image/svg+xml' }) : file;
            url = URL.createObjectURL(blob);
            urlCache.set(ck, url);
          }
          used.add(ck);
          const packMeta=metas.slice().reverse().find(m=>Object.hasOwn(m.files,name))||null;
          items.push({ fid: f.id, name, handle, url, packMeta });
        }
        items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        f.items = items;
        f.error = false;
      } catch (e) {
        f.items = [];
        f.error = true;
      }
    }
    for (const [ck, url] of urlCache) {
      if (!used.has(ck)) { URL.revokeObjectURL(url); urlCache.delete(ck); }
    }
  }
  function ensureIndex() {
    if (!indexing) indexing = buildIndex().finally(() => { indexing = null; });
    return indexing;
  }

  const allItems = () => folders.flatMap((f) => f.items);
  const itemByKey = (k) => {
    const i = k.indexOf('/');
    const f = folders.find((x) => x.id === k.slice(0, i));
    return f && f.items.find((it) => it.name === k.slice(i + 1));
  };
  const isPinned = (it) => settings.pins.includes(keyOf(it));

  // 釘選的排前面（依釘選順序），其他照檔名
  function sortedItems(f) {
    const pinned = settings.pins.map(itemByKey).filter((it) => it && it.fid === f.id);
    const rest = f.items.filter((it) => !isPinned(it));
    return pinned.concat(rest);
  }

  async function togglePin(it) {
    const k = keyOf(it);
    if (settings.pins.includes(k)) {
      settings.pins = settings.pins.filter((x) => x !== k);
      toast(GcsI18n.t('unpinned'));
    } else {
      settings.pins = settings.pins.concat(k);
      toast(GcsI18n.t('pinned'));
    }
    await sset({ pins: settings.pins });
    render();
  }

  async function addRecent(it) {
    const k = keyOf(it);
    settings.recent = [k].concat(settings.recent.filter((x) => x !== k)).slice(0, MAX_RECENT * 3);
    await sset({ recent: settings.recent });
    render();
  }

  // ---------- 依選的大小縮圖（保留動畫），結果暫存 ----------
  const resizeCache = new Map();
  // ---------- 其他格式：JPG / WebP / AVIF / BMP / ICO / SVG ----------
  const MIME_BY_EXT = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', webp: 'image/webp',
    avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
    gif: 'image/gif', png: 'image/png', apng: 'image/apng',
  };
  const mimeOf = (name, file) =>
    MIME_BY_EXT[(name.split('.').pop() || '').toLowerCase()] || file.type || '';

  function fitSize(w, h, maxSide, allowUpscale) {
    const long = Math.max(w, h);
    if (!allowUpscale && long <= maxSide) return null;
    const scale = maxSide / long;
    return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
  }

  // 分段縮小再畫到目標大小，品質比一次縮到底好
  function drawScaled(src, sw, sh, w, h) {
    let cur = src, cw = sw, ch = sh;
    while (cw / 2 >= w && ch / 2 >= h) {
      const c = new OffscreenCanvas(Math.round(cw / 2), Math.round(ch / 2));
      const cx = c.getContext('2d');
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(cur, 0, 0, c.width, c.height);
      cur = c; cw = c.width; ch = c.height;
    }
    const out = new OffscreenCanvas(w, h);
    const ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, w, h);
    return out;
  }

  async function canvasToFile(canvas, mime, base) {
    const jpeg = mime === 'image/jpeg';
    const blob = await canvas.convertToBlob(jpeg ? { type: 'image/jpeg', quality: 0.92 } : { type: 'image/png' });
    return new File([blob], `${base}.${jpeg ? 'jpg' : 'png'}`, { type: blob.type });
  }

  // 動態 WebP / AVIF 等：用 WebCodecs ImageDecoder 拆影格 → 縮小 → 轉 GIF（保留動畫）
  async function resizeWithImageDecoder(buf, mime, maxSide, base) {
    if (!('ImageDecoder' in window)) return undefined;
    if (!(await ImageDecoder.isTypeSupported(mime))) return undefined;
    const dec = new ImageDecoder({ data: buf, type: mime });
    try {
      await dec.tracks.ready;
      const track = dec.tracks.selectedTrack;
      await dec.completed;
      const count = track ? track.frameCount : 1;
      const first = (await dec.decode({ frameIndex: 0 })).image;
      const size = fitSize(first.displayWidth, first.displayHeight, maxSide, false);
      if (!size) { first.close(); return null; }

      if (!track || !track.animated || count <= 1) {
        const c = drawScaled(first, first.displayWidth, first.displayHeight, size.w, size.h);
        first.close();
        return canvasToFile(c, mime, base);
      }

      const frames = [], delays = [];
      for (let i = 0; i < count; i++) {
        const img = i === 0 ? first : (await dec.decode({ frameIndex: i })).image;
        const c = drawScaled(img, img.displayWidth, img.displayHeight, size.w, size.h);
        const data = c.getContext('2d').getImageData(0, 0, size.w, size.h).data;
        frames.push(new Uint8Array(data.buffer));
        delays.push(img.duration ? img.duration / 1000 : 100); // 微秒 → 毫秒
        img.close();
      }
      const gif = window.__gcsEncodeGif(frames, size.w, size.h, delays);
      return new File([gif], `${base}.gif`, { type: 'image/gif' });
    } finally {
      dec.close();
    }
  }

  // SVG：向量圖，用 <img> 載入後畫成 PNG
  async function resizeSvg(file, maxSide, base) {
    const url = URL.createObjectURL(new Blob([file], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const w0 = img.naturalWidth || 512, h0 = img.naturalHeight || 512;
      const size = fitSize(w0, h0, maxSide || Math.max(w0, h0), true);
      const c = new OffscreenCanvas(size.w, size.h);
      c.getContext('2d').drawImage(img, 0, 0, size.w, size.h);
      return canvasToFile(c, 'image/png', base);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // 最後備案：瀏覽器能解的靜態圖都走這裡
  async function resizeWithBitmap(file, mime, maxSide, base) {
    const bmp = await createImageBitmap(file);
    try {
      const size = fitSize(bmp.width, bmp.height, maxSide, false);
      if (!size) return null;
      return canvasToFile(drawScaled(bmp, bmp.width, bmp.height, size.w, size.h), mime, base);
    } finally {
      bmp.close();
    }
  }

  async function getSendFile(sticker) {
    const file = await sticker.handle.getFile();
    const isSvg = mimeOf(sticker.name, file) === 'image/svg+xml';
    if (!sendSize && !isSvg) return file; // SVG 一律轉成 PNG，Google Chat 不一定吃 SVG
    const key = `${sticker.fid}/${sticker.name}|${sticker.builtin?.id||file.lastModified}|${file.size}|${sendSize}`;
    if (resizeCache.has(key)) return resizeCache.get(key);

    const base = sticker.name.replace(/\.[^.]+$/, '');
    const mime = mimeOf(sticker.name, file);
    let out = null;
    try {
      const buf = await file.arrayBuffer();
      const u8 = new Uint8Array(buf);
      const isGif = u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46;
      const isPng = u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47;

      if (isGif || isPng) {
        // GIF / PNG / APNG：用內建的純 JS 解碼，保留動畫和透明
        const r = window.__gcsResizeImage(buf, sendSize);
        if (r) out = new File([r.bytes], `${base}.${r.ext}`, { type: r.type });
      } else if (mime === 'image/svg+xml') {
        out = await resizeSvg(file, sendSize, base); // sendSize 0 = 原始大小
      } else {
        const r = await resizeWithImageDecoder(buf, mime, sendSize, base);
        if (r !== undefined) out = r;            // null = 原圖本來就夠小
        else out = await resizeWithBitmap(file, mime, sendSize, base);
      }
    } catch (e) {
      console.warn(GcsI18n.t('resize_warning'), sticker.name, e);
    }
    out = out || file;
    if (resizeCache.size > 50) resizeCache.clear();
    resizeCache.set(key, out);
    return out;
  }

  // ---------- 送進輸入框 ----------
  async function insertSticker(sticker) {
    if (!active()) return;
    const target = findComposer();
    if (!target) {
      toast(GcsI18n.t('composer_missing'));
      return;
    }
    let file;
    try {
      file = await getSendFile(sticker);
    } catch (e) {
      toast(GcsI18n.t('file_missing'));
      render(true);
      return;
    }
    if (!active()) return;
    const tagged = await packUI.taggedFile(sticker, file);
    file = tagged.file;
    if (!active() || !isVisible(target)) return;
    target.focus();
    // Carry the pack ID in the attachment filename only. Never modify the
    // draft text or add a visible sharing URL when inserting a sticker.

    const dt1 = new DataTransfer();
    dt1.items.add(file);
    const pasteEv = new ClipboardEvent('paste', {
      clipboardData: dt1, bubbles: true, cancelable: true,
    });
    target.dispatchEvent(pasteEv);
    addRecent(sticker).catch(lifecycle.failure);
    if (pasteEv.defaultPrevented) {
      updateHeroProgress('use', { sticker: keyOf(sticker) });
      toast(GcsI18n.t(tagged.pending ? 'pack_sync_wait' : 'inserted'));
      return;
    }

    const dt2 = new DataTransfer();
    dt2.items.add(file);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, {
        dataTransfer: dt2, bubbles: true, cancelable: true,
      }));
    }
    updateHeroProgress('use', { sticker: keyOf(sticker) });
    toast(GcsI18n.t(tagged.pending ? 'pack_sync_wait' : 'insert_attempt'));
  }

  // ---------- 介面 ----------
  const host = document.createElement('div');
  host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647;';
  document.documentElement.appendChild(host);
  lifecycle.onStop(() => {
    host.remove();
    for (const url of urlCache.values()) URL.revokeObjectURL(url);
    urlCache.clear();
    resizeCache.clear();
  });
  const root = host.attachShadow({ mode: 'open' });

  root.innerHTML = `
    <style>
      :host {
        --bg: #fff; --fg: #202124; --muted: #636a73; --border: #e4e7eb; --btn-border: #d9dee5;
        --hover: #f1f4f8; --item-bg: #f3f5f8; --item-hover: #e8f0fe; --accent: #1769d2; --on-accent: #fff;
        --sel-bg: #fce8e6; --sel-fg: #a50e0e; --shadow: rgba(0,0,0,.25);
        --check-a: #f1f3f4; --check-b: #fff;
      }
      :host(.dark) {
        --bg: #292b2e; --fg: #e9ebef; --muted: #b1b6bf; --border: #3b3e43; --btn-border: #51565e;
        --hover: #373b41; --item-bg: #32353a; --item-hover: #37485f; --accent: #9ac1ff; --on-accent: #202936;
        --sel-bg: #4a2a2a; --sel-fg: #f28b82; --shadow: rgba(0,0,0,.6);
        --check-a: #3c4043; --check-b: #2d2e30;
      }
      * { box-sizing: border-box; font-family: system-ui, "Noto Sans TC", sans-serif; }
      .fab {
        position: fixed; right: 18px; bottom: 96px; width: 44px; height: 44px;
        border-radius: 50%; border: none; cursor: pointer; font-size: 22px;
        background: #1a73e8; color: #fff; box-shadow: 0 2px 8px var(--shadow); touch-action: none;
      }
      .fab:hover { background: #1765cc; }
      .fab.dragging { cursor: grabbing; opacity: .85; }
      .panel {
        position: fixed; width: min(360px, calc(100vw - 16px)); height: min(444px, calc(100vh - 16px));
        background: var(--bg); color: var(--fg); border-radius: 14px;
        border: 1px solid var(--border); box-shadow: 0 8px 28px var(--shadow); display: none; flex-direction: column; overflow: hidden;
      }
      .panel.open { display: flex; }
      .bar { display: flex; flex-wrap: nowrap; gap: 4px; padding: 8px 10px; align-items: center; flex-shrink: 0; border-bottom: 1px solid var(--border); }
      .bar .spacer { flex: 1; min-width: 0; }
      .bar > button.b, .bar .import-control > button.b, .bar select.size { flex: 0 0 auto; white-space: nowrap; line-height: 20px; min-height: 28px; padding: 3px 5px; }
      .bar select.size { flex-shrink: 1; min-width: 0; padding: 3px 4px; }
      .bar > button.icon-button { width: 28px; padding: 0; display: grid; place-items: center; font-size: 16px; }
      .bar .icon-button svg { width: 17px; height: 17px; pointer-events: none; }
      .import-control { position: relative; flex: 0 0 auto; }
      .import-menu:not([hidden]) { display: grid; gap: 4px; position: absolute; top: calc(100% + 6px); left: 0; z-index: 2; width: 184px; padding: 5px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg); box-shadow: 0 6px 18px var(--shadow); }
      .bar .import-menu button.b { text-align: left; border-color: transparent; width: 100%; line-height: 24px; min-height: 32px; padding: 3px 8px; }
      .bar [data-act="import"][aria-expanded="true"] { border-color: var(--accent); background: var(--item-hover); color: var(--accent); }
      .bar [data-act="settings"][aria-expanded="true"] { border-color: var(--accent); color: var(--accent); background: var(--item-hover); }
      .tg-notice:not([hidden]) { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-shrink: 0; padding: 8px 10px; border-top: 1px solid var(--border); font-size: 12px; }
      .tg-notice span { min-width: 0; overflow-wrap: anywhere; }
      .tg-notice button { flex-shrink: 0; white-space: nowrap; }
      .panel.selecting .tg-notice, .panel.setting .tg-notice, .panel.picking .tg-notice { display: none; }
      .bar .sep { flex: 0 0 1px; height: 24px; background: var(--border); }
      button.b {
        border: 1px solid var(--btn-border); background: var(--bg); border-radius: 7px;
        padding: 5px 9px; cursor: pointer; font-size: 12px; color: var(--fg);
      }
      button.b:hover { background: var(--hover); }
      button.primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent); font-weight: 600; }
      button.primary:hover { filter: brightness(.94); }
      button.b:disabled { opacity: .45; cursor: default; }
      button:focus-visible, select:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
      button.b, .seg button { transition: transform 120ms ease-out; }
      button.b:active:not(:disabled), .seg button:active { transform: scale(.97); }
      @media (prefers-reduced-motion: reduce) {
        button.b, .seg button, .fab, .toast { transition: none !important; }
      }
      select.size {
        border: 1px solid var(--btn-border); background: var(--bg); border-radius: 6px;
        padding: 3px 4px; font-size: 12px; color: var(--fg); cursor: pointer;
      }
      .tabs { display: flex; align-items: center; gap: 5px; padding: 4px 8px; border-bottom: 1px solid var(--border); flex-shrink: 0; }
      .tabs .tab-action { display: grid; place-items: center; flex: 0 0 30px; width: 30px; height: 30px; padding: 0; border-color: transparent; background: transparent; color: var(--muted); }
      .tabs .tab-action:hover { background: var(--hover); color: var(--fg); }
      .tabs .tab-action svg { width: 18px; height: 18px; pointer-events: none; }
      .tabs .tab-action[hidden], .settings [hidden] { display: none !important; }
      .panel.selecting .tabs .tab-action, .panel.picking .tabs .tab-action { display: none; }
      .tab-list { display: flex; flex: 1; min-width: 0; gap: 3px; overflow-x: auto; scrollbar-width: thin; overscroll-behavior-x: contain; padding: 2px; }
      .tab {
        flex: 0 0 auto; width: 30px; height: 30px; border: 1px solid transparent; background: transparent;
        cursor: pointer; font-size: 15px; color: var(--fg); display: flex; align-items: center; justify-content: center; border-radius: 7px;
      }
      .tab:hover { background: var(--hover); }
      .tab.active { border-color: var(--accent); background: var(--item-hover); color: var(--fg); }
      .tab { padding: 2px; }
      .tab img { width: 24px; height: 24px; object-fit: contain; display: block; flex-shrink: 0; border-radius: 4px; }
      .recent { padding: 8px 10px; border-bottom: 1px solid var(--border); display: none; flex-shrink: 0; }
      .recent.show { display: block; }
      .recent .label { font-size: 11px; font-weight: 500; color: var(--muted); margin-bottom: 5px; }
      .recent .row, .grid { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 5px; align-content: start; }
      .grid { flex: 1 1 0; min-height: 0; padding: 10px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-gutter: stable; grid-auto-rows: max-content; align-items: start; }
      .grid .item { width: 100%; height: auto; }
      .item { position: relative; min-width: 0; aspect-ratio: 1; border: 1px solid transparent; border-radius: 7px; cursor: pointer; background: var(--item-bg); padding: 1px; overflow: hidden; }
      .item:hover { background: var(--item-hover); border-color: var(--accent); }
      .item img { width: 100%; height: 100%; object-fit: contain; display: block; border-radius: 5px; }
      .item .pin { position: absolute; top: 1px; left: 1px; font-size: 10px; line-height: 1; pointer-events: none; }
      .panel.selecting .recent { display: none; }
      .panel.selecting .grid .item { opacity: .55; }
      .panel.selecting .grid .item.checked { opacity: 1; outline: 2px solid #d93025; outline-offset: -2px; background: var(--sel-bg); }
      .item .chk {
        position: absolute; top: 1px; right: 1px; width: 14px; height: 14px; border-radius: 50%;
        background: #d93025; color: #fff; font-size: 10px; line-height: 14px; text-align: center; display: none;
      }
      .panel.selecting .item.checked .chk { display: block; }
      .selbar { display: none; gap: 6px; padding: 8px 10px; align-items: center; background: var(--sel-bg); }
      .panel.selecting .selbar { display: flex; }
      .panel.selecting .bar { display: none; }
      .fab { display: flex; align-items: center; justify-content: center; padding: 0; overflow: hidden; transition: transform .12s; }
      .fab img { display: block; object-fit: contain; pointer-events: none; }
      .fab.clear { background: none !important; box-shadow: none; overflow: visible; }
      .fab.clear img, .fab.clear .emo { filter: drop-shadow(0 1px 3px rgba(0,0,0,.4)); }
      .fab.clear:hover { transform: scale(1.08); }
      .panel.hero .bar, .panel.hero .tabs, .panel.hero .recent, .panel.hero .grid,
      .panel.hero .tg-notice { display: none !important; }
      .hero-view { display: none; flex-direction: column; min-height: 0; flex: 1; }
      .panel.hero .hero-view { display: flex; }
      .hero-header { display: flex; align-items: center; gap: 8px; padding: 9px 10px; border-bottom: 1px solid var(--border); }
      .hero-header strong { flex: 1; font-size: 13px; }
      .hero-level { font-size: 11px; color: var(--muted); white-space: nowrap; }
      .hero-nav { display: flex; border-bottom: 1px solid var(--border); padding: 0 10px; }
      .hero-nav button { flex: 1; border: 0; border-bottom: 2px solid transparent; border-radius: 0; padding: 9px 4px; background: transparent; color: var(--muted); font-size: 12px; cursor: pointer; }
      .hero-nav button[aria-pressed="true"] { border-bottom-color: var(--accent); color: var(--accent); font-weight: 600; }
      .hero-content { overflow: auto; min-height: 0; padding: 12px; flex: 1; }
      .hero-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; margin-bottom: 9px; font-size: 13px; }
      .hero-muted { color: var(--muted); font-size: 11px; }
      .hero-track { height: 5px; border-radius: 5px; overflow: hidden; background: var(--item-bg); }
      .hero-track span { display: block; height: 100%; border-radius: inherit; background: var(--accent); transition: width .2s ease; }
      .hero-task { display: flex; gap: 9px; align-items: center; padding: 13px 0; border-bottom: 1px solid var(--border); }
      .hero-task-icon { width: 36px; height: 36px; flex-shrink: 0; display: grid; place-items: center; background: var(--item-bg); border-radius: 8px; font-size: 20px; overflow: hidden; }
      .hero-task-icon img { width: 100%; height: 100%; object-fit: contain; }
      .hero-task-body { flex: 1; min-width: 0; font-size: 13px; line-height: 1.5; }
      .hero-task-body .hero-track { margin-top: 7px; }
      .hero-count { font-size: 12px; white-space: nowrap; color: var(--muted); }
      .hero-task.done .hero-count { color: #188038; font-weight: 600; }
      :host(.dark) .hero-task.done .hero-count { color: #81c995; }
      .hero-reward { display: flex; align-items: center; gap: 9px; margin-top: 12px; padding: 10px; border-radius: 9px; background: var(--item-bg); font-size: 12px; }
      .hero-reward strong { display: block; margin-bottom: 3px; }
      .hero-badges { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 8px; }
      .hero-badge { text-align: center; background: var(--item-bg); border-radius: 9px; padding: 10px 4px; font-size: 11px; }
      .hero-badge span { display: block; font-size: 25px; margin-bottom: 5px; }
      .hero-badge.locked span { filter: grayscale(1); opacity: .45; }
      .bar > button.hero-entry { position: relative; width: auto; min-width: 38px; padding: 0 5px; display: flex; gap: 3px; align-items: center; justify-content: center; }
      .hero-entry .hero-entry-count { font-size: 10px; }
      .hero-task-body strong, .hero-task-body .hero-muted { overflow-wrap: anywhere; }
      .hero-entry[data-ready="true"]::after { content: ''; position: absolute; top: 2px; right: 2px; width: 7px; height: 7px; border-radius: 50%; background: #f9ab00; border: 1px solid var(--bg); pointer-events: none; }
      .panel.setting .tabs, .panel.setting .recent, .panel.setting .grid { display: none !important; }
      .settings { display: none; flex: 1 1 0; flex-direction: column; gap: 12px; padding: 12px; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
      .panel.setting .settings { display: flex; }
      .settings .slabel { font-size: 12px; color: var(--muted); min-width: 62px; flex-shrink: 0; }
      .settings .srow { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; flex-shrink: 0; }
      .settings .srow.theme-row { padding-bottom: 12px; border-bottom: 1px solid var(--border); }
      .settings .theme-row .seg { margin-inline-start: auto; }
      .settings .srow.end { justify-content: flex-end; padding-top: 12px; border-top: 1px solid var(--border); margin-top: 2px; }
      .settings .srow.end [data-act="terms"] { margin-right: auto; color: var(--muted); border-color: transparent; }
      .settings .srow.end [data-act="terms"]:hover { color: var(--fg); background: var(--hover); }
      .settings .emojis { display: grid; grid-template-columns: repeat(10, minmax(0, 1fr)); gap: 4px; }
      .settings .emo-btn {
        font-size: 18px; aspect-ratio: 1; border: 1px solid transparent; border-radius: 6px;
        background: var(--item-bg); cursor: pointer; padding: 0; color: var(--fg);
      }
      .settings .emo-btn:hover { background: var(--item-hover); }
      .settings .emo-btn.on, .seg button.on { border-color: var(--accent); background: var(--item-hover); color: var(--accent); }
      .settings input.emoji-in {
        flex: 1; min-width: 0; border: 1px solid var(--btn-border); border-radius: 6px; padding: 4px 8px;
        font-size: 13px; background: var(--bg); color: var(--fg);
      }
      .seg { display: inline-flex; gap: 5px; }
      .seg button { border: 1px solid var(--btn-border); background: var(--bg); color: var(--fg); border-radius: 7px; min-height: 28px; padding: 4px 12px; font-size: 12px; cursor: pointer; }
      .seg button:hover { background: var(--hover); }
      .seg button.on { font-weight: 600; }
      .settings .cur-icon { width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; font-size: 20px; }
      .settings .cur-icon img { width: 28px; height: 28px; object-fit: contain; }
      .pickbar { display: none; gap: 6px; padding: 8px 10px; align-items: center; background: var(--item-hover); }
      .panel.picking .pickbar { display: flex; }
      .panel.picking .bar { display: none; }
      .pickbar .count { flex: 1; font-size: 13px; font-weight: 600; color: var(--accent); }
      .selbar .count { flex: 1; font-size: 13px; color: var(--sel-fg); font-weight: 600; }
      button.danger { background: #d93025; color: #fff; border-color: #d93025; }
      button.danger:hover { background: #b3261e; }
      button.danger:disabled { opacity: .45; cursor: default; }
      .msg { padding: 20px 12px; text-align: center; color: var(--muted); font-size: 13px; grid-column: 1 / -1; line-height: 1.6; white-space: pre-line; overflow-wrap: anywhere; }
      .msg button { margin-top: 8px; }
      .drop { outline: 2px dashed var(--accent); outline-offset: -6px; }
      .toast {
        position: fixed; right: 18px; bottom: 40px; background: #323232; color: #fff;
        padding: 8px 12px; border-radius: 6px; font-size: 13px; opacity: 0;
        transition: opacity .2s; pointer-events: none; max-width: 320px;
      }
      .toast.show { opacity: 1; }
      .preview {
        position: fixed; width: 200px; padding: 8px; border-radius: 12px;
        box-shadow: 0 6px 24px var(--shadow); pointer-events: none; display: none;
        flex-direction: column; align-items: center; gap: 4px;
        background-color: var(--check-b);
        background-image: conic-gradient(var(--check-a) 25%, var(--check-b) 0 50%, var(--check-a) 0 75%, var(--check-b) 0);
        background-size: 16px 16px;
      }
      .preview.show { display: flex; }
      .preview img { width: 184px; height: 184px; object-fit: contain; display: block; }
      .name {
        font-size: 11px; color: var(--fg); background: var(--bg); opacity: .92; border-radius: 4px;
        padding: 1px 6px; max-width: 184px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .ac {
        position: fixed; width: 360px; padding: 8px; background: var(--bg); color: var(--fg);
        border-radius: 10px; box-shadow: 0 6px 24px var(--shadow); display: none; flex-direction: column; gap: 6px;
      }
      .ac.show { display: flex; }
      .ac .hint { font-size: 11px; color: var(--muted); display: flex; justify-content: space-between; gap: 8px; }
      .ac .acgrid { display: grid; grid-template-columns: repeat(8, 1fr); gap: 4px; }
      .ac .item.cur { outline: 2px solid var(--accent); outline-offset: -2px; background: var(--item-hover); }
      .ac .name { max-width: 100%; align-self: flex-start; }
    </style>
    <button class="fab" title="貼圖（可拖曳移動）"></button>
    <div class="panel">
      <div class="bar">
        <select class="size" title="送出的貼圖大小（最長邊）">
          <option value="0">原始大小</option>
          <option value="256">大 256</option>
          <option value="160">中 160</option>
          <option value="120">小 120</option>
          <option value="80">超小 80</option>
          <option value="40">迷你 40</option>
        </select>
        <div class="import-control">
          <button class="b" type="button" data-act="import" aria-expanded="false" aria-controls="gcs-import-menu">＋匯入 ▾</button>
          <div class="import-menu" id="gcs-import-menu" hidden>
            <button class="b" type="button" data-act="upload" title="選擇圖片並儲存在本機">本機圖片</button>
            <button class="b" type="button" data-act="telegram">Telegram 貼圖包</button>
          </div>
        </div>
        <button class="b icon-button" data-act="refresh" title="重新讀取資料夾" aria-label="重新讀取資料夾">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.7M20 5v6h-6"/></svg>
        </button>
        <button class="b icon-button" data-act="selmode" title="勾選要刪除的貼圖" aria-label="刪除貼圖">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v6M14 10v6"/></svg>
        </button>
        <span class="spacer"></span>
        <button class="b icon-button hero-entry" data-act="hero" aria-expanded="false"><span aria-hidden="true">🏆</span><span class="hero-entry-count" aria-hidden="true"></span></button>
        <span class="sep" aria-hidden="true"></span>
        <button class="b icon-button" data-act="settings" title="設定" aria-label="設定" aria-expanded="false">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.66 5.19L10.21 2.77L13.79 2.77L14.34 5.19L15.16 5.53L17.26 4.21L19.79 6.74L18.47 8.84L18.81 9.66L21.23 10.21L21.23 13.79L18.81 14.34L18.47 15.16L19.79 17.26L17.26 19.79L15.16 18.47L14.34 18.81L13.79 21.23L10.21 21.23L9.66 18.81L8.84 18.47L6.74 19.79L4.21 17.26L5.53 15.16L5.19 14.34L2.77 13.79L2.77 10.21L5.19 9.66L5.53 8.84L4.21 6.74L6.74 4.21L8.84 5.53Z"/><circle cx="12" cy="12" r="3"/></svg>
        </button>
      </div>
      <div class="pickbar">
        <span class="count">點一張貼圖設為按鈕圖案</span>
        <button class="b" data-act="pickcancel">取消</button>
      </div>
      <div class="selbar">
        <span class="count">點貼圖勾選要刪除的</span>
        <button class="b" data-act="selall">全選</button>
        <button class="b danger" data-act="seldelete" disabled>刪除</button>
        <button class="b" data-act="selcancel">取消</button>
      </div>
      <div class="tg-notice" hidden>
        <span></span>
        <button class="b primary" data-act="tgfolder">加入 TG 資料夾</button>
      </div>
      <div class="tabs">
        <div class="tab-list" aria-label="貼圖分類"></div>
        <button class="b tab-action" type="button" data-act="addfolder" title="加入資料夾" aria-label="加入資料夾">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
        </button>
        <button class="b tab-action" type="button" data-act="pack-manage" hidden>
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
        </button>
      </div>
      <div class="recent"><div class="label">最近使用</div><div class="row"></div></div>
      <div class="grid"></div>
      <div class="hero-view">
        <div class="hero-header">
          <button class="b" data-act="hero-back"></button><strong class="hero-title"></strong>
          <span class="hero-level"></span>
        </div>
        <div class="hero-nav">
          <button data-act="hero-daily" aria-pressed="true"></button>
          <button data-act="hero-badges" aria-pressed="false"></button>
        </div>
        <div class="hero-content" aria-live="polite"></div>
      </div>
      <div class="settings">
        <div class="srow theme-row"><span class="slabel">主題</span>
          <span class="seg" data-seg="theme" role="group" aria-label="顯示主題">
            <button data-v="light" aria-pressed="false">淺色</button><button data-v="dark" aria-pressed="false">深色</button>
          </span>
        </div>
        <div class="srow"><span class="slabel">按鈕圖案</span><span class="cur-icon"></span></div>
        <div class="emojis"></div>
        <div class="srow">
          <input class="emoji-in" type="text" maxlength="16" placeholder="或貼上任何 emoji">
          <button class="b" data-act="emoji-apply">套用</button>
          <button class="b" data-act="pickicon">從貼圖選…</button>
        </div>
        <div class="srow"><span class="slabel">按鈕背景</span>
          <span class="seg" data-seg="fabBg"><button data-v="blue">藍色圓底</button><button data-v="none">透明</button></span>
        </div>
        <div class="srow"><span class="slabel">按鈕大小</span>
          <span class="seg" data-seg="fabSize"><button data-v="36">小</button><button data-v="44">中</button><button data-v="56">大</button></span>
        </div>
        <div class="srow"><button class="b" type="button" data-backup></button></div>
        <div class="srow" data-online-settings hidden>
          <button class="b" type="button" data-act="pack-online"></button>
        </div>
        <div class="srow end">
          <button class="b" data-act="terms">使用條款</button>
          <button class="b" data-act="fab-reset">重設按鈕</button>
          <button class="b primary" data-act="settings-done">完成</button>
        </div>
      </div>
    </div>
    <div class="toast"></div>
    <div class="preview"><img alt=""><span class="name"></span></div>
    <div class="ac">
      <div class="hint"><span class="q"></span><span>←→ 選擇　Enter 放入　Esc 取消</span></div>
      <div class="acgrid"></div>
      <span class="name"></span>
    </div>
    <input type="file" class="file-up" accept="image/*" multiple hidden>
  `;

  GcsI18n.localize(root);
  const $ = (s) => root.querySelector(s);
  const fab = $('.fab'), panel = $('.panel'), grid = $('.grid'), tabsEl = $('.tab-list');
  const recentBox = $('.recent'), recentRow = $('.recent .row');
  const sizeSel = $('.size'), fileUp = $('.file-up'), toastEl = $('.toast');
  const isOpen = () => panel.classList.contains('open');
  const importControl = $('.import-control'), importMenu = $('.import-menu'), importToggle = $('[data-act="import"]');
  function setImportMenu(open) {
    importMenu.hidden = !open;
    importToggle.setAttribute('aria-expanded', String(open));
    if (open) hidePreview();
  }

  let toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2500);
  }

  // ---------- ImageHero unlisted online sticker packs ----------
  const packUI = GcsPackUI.create({
    root, host, lifecycle, toast, remoteLibrary,
    getFolders: async () => { await ensureIndex(); return folders; },
    onPublished: async () => { render(true); },
    onCloudSaved: async pack => {
      // A concurrent storage-change reindex must finish before adding/selecting
      // the newly persisted cloud category. Do not rescan local files just to open it.
      await settingsReady;
      if (indexing) await indexing.catch(lifecycle.failure);
      if (!active()) return;
      const id = 'cloud-' + pack.id;
      if (!folders.some(f => f.id === id)) folders.push(remoteLibrary.folder(pack));
      settings.activeTab = id;
      await sset({ activeTab: id });
      if (!active()) return;
      setImportMenu(false);
      setSelecting(false);
      setPicking(false);
      setSetting(false);
      setHero(false);
      panel.classList.add('open');
      placePanel();
      render();
    }
  });
  const backupButton = $('[data-backup]');
  backupButton.textContent = chrome.i18n.getMessage('backup_title');
  backupButton.addEventListener('click', async event => {
    if (!event.isTrusted || !active()) return;
    try {
      if (!await chrome.runtime.sendMessage({type:'gcs-backup'})) toast(GcsI18n.t('refresh_page'));
    } catch (error) { lifecycle.failure(error); }
  });

  // Directory permissions belong to Chat's origin. Only the extension's own
  // backup window may request files, one at a time, from this tab.
  async function backupSource(msg) {
    await loadFolders();
    const roots = folders.filter(f => !f.parentId && !f.remote && !f.builtin);
    if (msg.op === 'roots') return roots.map(f => ({id:f.id, name:f.handle.name}));
    const root = roots.find(f => f.id === msg.root);
    if (!root) throw new Error('folder_missing');
    const handle = msg.child ? await root.handle.getDirectoryHandle(msg.child) : root.handle;
    if (msg.op === 'read') {
      const file = await (await handle.getFileHandle(msg.name)).getFile();
      if (file.size > GcsLocalLibrary.MAX_FILE) throw new Error('file_size');
      return GcsPackCore.encode(new Uint8Array(await file.arrayBuffer()));
    }
    const children = [], files = [];
    for await (const [name, entry] of handle.entries()) {
      if (name.startsWith('.')) continue;
      if (entry.kind === 'directory' && !msg.child && !root.hiddenChildren?.includes(name)) {
        let registered = false;
        for (const other of roots) {
          if (await other.handle.isSameEntry(entry)) registered = true;
        }
        if (!registered) children.push(name);
      }
      if (entry.kind === 'file' && IMG_EXT.test(name)) {
        try { files.push({name, size:(await entry.getFile()).size}); }
        catch { files.push({name, size:0}); }
      }
    }
    return {children,files};
  }
  function onBackup(msg, sender, reply) {
    if (!active() || msg?.type !== 'backup-source' || sender.id !== chrome.runtime.id ||
        !sender.url?.startsWith(chrome.runtime.getURL('backup.html?'))) return;
    backupSource(msg).then(data => reply({data}), () => reply({error:true}));
    return true;
  }
  chrome.runtime.onMessage.addListener(onBackup);
  lifecycle.onStop(() => chrome.runtime.onMessage.removeListener(onBackup));

  const packManageButton = $('[data-act="pack-manage"]');
  packManageButton.title = GcsI18n.t('pack_category_manage');
  packManageButton.setAttribute('aria-label', packManageButton.title);
  if (GcsPackOrigin) {
    $('[data-online-settings]').hidden = false;
    $('[data-act="pack-online"]').textContent = GcsI18n.t('pack_title');
  }

  // ---------- 英雄每日任務 ----------
  let heroState = null;
  let heroTab = 'daily';
  let heroDateChecked = '';
  const heroEntry = $('[data-act="hero"]');
  const ht = (key, ...args) => GcsI18n.t('hero_' + key, ...args);
  const heroLocalDate = () => {
    const d = new Date();
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  };
  heroEntry.title = ht('title');
  heroEntry.setAttribute('aria-label', ht('title'));
  $('.hero-title').textContent = ht('title');
  $('[data-act="hero-back"]').textContent = '‹ ' + ht('back');
  $('[data-act="hero-daily"]').textContent = ht('daily');
  $('[data-act="hero-badges"]').textContent = ht('badges');

  function heroCandidate() {
    const items = allItems();
    if (!items.length) return null;
    const day = Number(heroLocalDate().replaceAll('-', ''));
    return keyOf(items[day % items.length]);
  }

  async function updateHeroProgress(event = 'sync', data = {}) {
    if (!active()) return;
    const result = await lifecycle.call(done => chrome.runtime.sendMessage({
      type: 'gcs-hero', event, candidate: heroCandidate(), ...data
    }, done));
    if (result?.ok && active()) {
      acceptHeroState(result.state);
    }
  }

  function acceptHeroState(state) {
    if (heroState && (state.revision || 0) < (heroState.revision || 0)) return;
    heroState = state;
    heroDateChecked = state.day.date;
    drawHero();
  }

  function setHero(on) {
    if (on) {
      setSelecting(false);
      setPicking(false);
      setSetting(false);
      hidePreview();
      heroTab = 'daily';
    }
    panel.classList.toggle('hero', on);
    heroEntry.setAttribute('aria-expanded', String(on));
    if (on) {
      drawHero();
      updateHeroProgress();
    }
  }

  function heroElement(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function heroTrack(value, max) {
    const track = heroElement('div', 'hero-track');
    const fill = heroElement('span');
    fill.style.width = Math.min(100, 100 * value / max) + '%';
    track.append(fill);
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', String(max));
    track.setAttribute('aria-valuenow', String(value));
    return track;
  }

  function heroTask(icon, title, detail, progress, max, target) {
    const done = progress >= max;
    const row = heroElement('div', 'hero-task' + (done ? ' done' : ''));
    const symbol = heroElement('div', 'hero-task-icon', icon);
    if (target) {
      const img = heroElement('img');
      remoteLibrary.attach(img,target);
      img.alt = '';
      symbol.replaceChildren(img);
    }
    const body = heroElement('div', 'hero-task-body');
    body.append(heroElement('strong', '', title), heroElement('div', 'hero-muted', detail), heroTrack(progress, max));
    row.append(symbol, body, heroElement('span', 'hero-count', done ? '✓' : progress + '/' + max));
    if (target && !done) {
      const button = heroElement('button', 'b', ht('use'));
      button.dataset.act = 'hero-use';
      row.append(button);
    }
    return row;
  }

  function drawHero() {
    const content = $('.hero-content');
    const state = heroState;
    $('[data-act="hero-daily"]').setAttribute('aria-pressed', String(heroTab === 'daily'));
    $('[data-act="hero-badges"]').setAttribute('aria-pressed', String(heroTab === 'badges'));
    if (!state) {
      content.replaceChildren(heroElement('div', 'hero-muted', ht('loading')));
      return;
    }
    const { day } = state;
    const count = Number(day.uses >= 3) + Number(day.bonusDone);
    heroEntry.dataset.ready = String(count < 2);
    heroEntry.querySelector('.hero-entry-count').textContent = count + '/2';
    heroEntry.title = ht('title') + ' · ' + count + '/2';
    heroEntry.setAttribute('aria-label', heroEntry.title);
    $('.hero-level').textContent = 'Lv. ' + (1 + Math.floor(state.xp / 100)) + ' · ' + state.xp + ' XP';
    if (!panel.classList.contains('hero')) return;
    if (heroTab === 'badges') {
      const badges = [
        ['🏅', 'first', state.days >= 1, Math.min(state.days, 1), 1],
        ['📅', 'week', state.days >= 7, Math.min(state.days, 7), 7],
        ['💬', 'chat', state.totalUses >= 100, Math.min(state.totalUses, 100), 100],
        ['📥', 'collector', state.totalImports >= 30, Math.min(state.totalImports, 30), 30],
        ['🔮', 'fate', state.fateDone >= 5, Math.min(state.fateDone, 5), 5],
        ['🏆', 'master', state.xp >= 500, Math.min(state.xp, 500), 500]
      ];
      const grid = heroElement('div', 'hero-badges');
      for (const [icon, key, earned, value, max] of badges) {
        const badge = heroElement('div', 'hero-badge' + (earned ? '' : ' locked'));
        badge.append(heroElement('span', '', icon), heroElement('strong', '', ht('badge_' + key)),
          heroElement('div', 'hero-muted', earned ? ht('unlocked') : value + '/' + max));
        grid.append(badge);
      }
      content.replaceChildren(grid);
      return;
    }
    const heading = heroElement('div', 'hero-heading');
    heading.append(heroElement('strong', '', ht('progress', count)),
      heroElement('span', 'hero-muted', ht('reset')));
    const target = day.target && itemByKey(day.target);
    const bonus = day.bonus === 'fate'
      ? heroTask('🔮', ht('fate'), target ? stripExt(target.name) : ht('fate_missing'), Number(day.bonusDone), 1, target)
      : heroTask('📥', ht('collect'), ht('collect_detail'), Number(day.bonusDone), 1);
    if (day.bonus === 'fate' && !target && !day.bonusDone) {
      const switchButton = heroElement('button', 'b', ht('switch'));
      switchButton.dataset.act = 'hero-switch';
      bonus.append(switchButton);
    }
    const reward = heroElement('div', 'hero-reward');
    const rewardText = heroElement('div');
    rewardText.append(heroElement('strong', '', count ? ht('earned', count === 2 ? 30 : 20) : ht('reward')),
      heroElement('div', 'hero-muted', count === 2 ? ht('all_done') : ht('bonus_reward')));
    reward.append(heroElement('span', 'hero-task-icon', count ? '✨' : '🎁'), rewardText);
    content.replaceChildren(heading, heroTrack(count, 2),
      heroTask('💬', ht('warmup'), ht('warmup_detail'), day.uses, 3), bonus, reward);
  }

  const heroTimer = setInterval(() => {
    if (isOpen() && heroDateChecked !== heroLocalDate()) updateHeroProgress();
  }, 30000);
  lifecycle.onStop(() => clearInterval(heroTimer));

  // ---------- 送出大小 ----------
  let sendSize = 0;
  settingsReady.then(() => {
    sendSize = Number(settings.sendSize) || 0;
    sizeSel.value = String(sendSize);
  });
  sizeSel.addEventListener('change', () => {
    sendSize = Number(sizeSel.value) || 0;
    sset({ sendSize });
    toast(sendSize ? GcsI18n.t('send_size', sendSize) : GcsI18n.t('send_original'));
  });

  // ---------- 主題（設定內切換） ----------
  function applyTheme() {
    host.classList.toggle('dark', settings.theme === 'dark');
  }
  settingsReady.then(applyTheme);

  // ---------- 按鈕外觀（⚙️ 設定） ----------
  const PRESET_EMOJIS = ['😀', '😺', '🐷', '🐶', '🔥', '💬', '⭐', '🥳', '🍺', '❤️'];
  const emojisEl = $('.settings .emojis'), curIconEl = $('.settings .cur-icon'), emojiIn = $('.emoji-in');
  PRESET_EMOJIS.forEach((e) => {
    const b = document.createElement('button');
    b.className = 'emo-btn';
    b.textContent = e;
    b.addEventListener('click', () => setFab({ fabIcon: { type: 'emoji', value: e } }).catch(lifecycle.failure));
    emojisEl.appendChild(b);
  });

  function renderFab() {
    const sz = Number(settings.fabSize) || 44;
    const icon = settings.fabIcon || { type: 'emoji', value: '😀' };
    const clear = settings.fabBg === 'none';
    fab.classList.toggle('clear', clear);
    fab.style.width = fab.style.height = sz + 'px';
    fab.innerHTML = '';
    if (icon.type === 'image' && icon.data) {
      const img = document.createElement('img');
      img.src = icon.data;
      img.alt = '';
      const isz = Math.round(clear ? sz : sz * 0.72);
      img.style.width = img.style.height = isz + 'px';
      fab.appendChild(img);
    } else {
      const span = document.createElement('span');
      span.className = 'emo';
      span.textContent = icon.value || '😀';
      span.style.fontSize = Math.round(clear ? sz * 0.8 : sz * 0.5) + 'px';
      span.style.lineHeight = '1';
      fab.appendChild(span);
    }
    // 設定畫面的目前狀態
    curIconEl.innerHTML = '';
    curIconEl.appendChild(fab.firstChild.cloneNode(true));
    const ci = curIconEl.firstChild;
    if (ci.tagName === 'IMG') { ci.style.width = ci.style.height = '28px'; } else { ci.style.fontSize = '20px'; }
    [...emojisEl.children].forEach(b => {
      const selected = icon.type !== 'image' && b.textContent === icon.value;
      b.classList.toggle('on', selected);
      b.setAttribute('aria-pressed', String(selected));
    });
    root.querySelectorAll('.seg').forEach((seg) => {
      const v = String(settings[seg.dataset.seg]);
      [...seg.children].forEach(b => {
        const selected = b.dataset.v === v;
        b.classList.toggle('on', selected);
        b.setAttribute('aria-pressed', String(selected));
      });
    });
  }
  async function setFab(patch) {
    Object.assign(settings, patch);
    applyTheme();
    renderFab();
    placeFab();
    await sset(patch);
  }
  settingsReady.then(renderFab);
  // 在輸入框打字時，不要讓 Google Chat 的快捷鍵接到
  for (const ev of ['keydown', 'keypress', 'keyup']) {
    emojiIn.addEventListener(ev, (e) => {
      e.stopPropagation();
      if (ev === 'keydown' && e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        root.querySelector('[data-act="emoji-apply"]').click();
      }
    });
  }

  root.querySelectorAll('.seg').forEach((seg) => {
    seg.addEventListener('click', (e) => {
      const v = e.target.dataset && e.target.dataset.v;
      if (!v) return;
      const key = seg.dataset.seg;
      setFab({ [key]: key === 'fabSize' ? Number(v) : v }).catch(lifecycle.failure);
    });
  });

  function firstGrapheme(str) {
    const t = str.trim();
    if (!t) return '';
    if (window.Intl && Intl.Segmenter) {
      const it = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(t)[Symbol.iterator]().next();
      return it.done ? '' : it.value.segment;
    }
    return [...t][0];
  }

  let picking = false;
  function setSetting(on) {
    if (on) { setSelecting(false); setPicking(false); }
    panel.classList.toggle('setting', on);
    $('[data-act="settings"]').setAttribute('aria-expanded', String(on));
    if (on) renderFab();
    if (isOpen()) placePanel();
  }
  function setPicking(on) {
    picking = on;
    panel.classList.toggle('picking', on);
  }

  // 把貼圖縮成小複本存起來（資料夾沒授權或原檔被刪，按鈕也不會壞）
  async function setIconFromSticker(it) {
    setPicking(false);
    try {
      const file = await it.handle.getFile();
      const buf = await file.arrayBuffer();
      const u8 = new Uint8Array(buf);
      const base = stripExt(it.name);
      const mime = mimeOf(it.name, file);
      const MAX = 128;
      let out = null;
      if ((u8[0] === 0x47 && u8[1] === 0x49) || (u8[0] === 0x89 && u8[1] === 0x50)) {
        const r = window.__gcsResizeImage(buf, MAX);
        out = r ? new Blob([r.bytes], { type: r.type }) : file;
      } else if (mime === 'image/svg+xml') {
        out = await resizeSvg(file, MAX, base);
      } else {
        const r = await resizeWithImageDecoder(buf, mime, MAX, base);
        out = r !== undefined ? (r || file) : ((await resizeWithBitmap(file, mime, MAX, base)) || file);
      }
      if (out.size > 1.5 * 1024 * 1024) { toast(GcsI18n.t('icon_too_large')); return; }
      const data = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result);
        fr.onerror = () => reject(fr.error);
        fr.readAsDataURL(out.type ? out : new Blob([out], { type: mime }));
      });
      await setFab({ fabIcon: { type: 'image', data } });
      toast(GcsI18n.t('icon_set'));
      setSetting(true);
    } catch (e) {
      toast(GcsI18n.t('settings_failed', e.message || e));
    }
  }

  // ---------- 😀 按鈕可拖曳，位置記住 ----------
  let fabPos = { right: 18, bottom: 96 };
  function placeFab() {
    const sz = Number(settings.fabSize) || 44;
    fabPos.right = clamp(fabPos.right, 4, innerWidth - sz - 4);
    fabPos.bottom = clamp(fabPos.bottom, 4, innerHeight - sz - 4);
    fab.style.right = fabPos.right + 'px';
    fab.style.bottom = fabPos.bottom + 'px';
    placePanel();
  }
  function placePanel() {
    const fr = fab.getBoundingClientRect();
    panel.style.right = clamp(innerWidth - fr.right, 8, Math.max(8, innerWidth - Math.min(360, innerWidth - 16) - 8)) + 'px';
    // 面板保持固定高度，資料夾內容多寡只影響內部捲動。
    const height = Math.min(444, Math.max(0, innerHeight - 16));
    const above = fr.top - 18;
    const below = innerHeight - fr.bottom - 18;
    const openAbove = above >= height || above >= below;
    const top = openAbove ? fr.top - height - 10 : fr.bottom + 10;
    panel.style.bottom = 'auto';
    panel.style.top = clamp(top, 8, Math.max(8, innerHeight - height - 8)) + 'px';
  }
  settingsReady.then(() => {
    if (settings.fabPos) fabPos = { ...fabPos, ...settings.fabPos };
    placeFab();
  });
  window.addEventListener('resize', placeFab, { signal: lifecycle.signal });

  let drag = null, suppressClick = false;
  fab.addEventListener('mousedown', (e) => {
    e.preventDefault(); // 不要搶走輸入框焦點
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, r: fabPos.right, b: fabPos.bottom, moved: false };
  });
  document.addEventListener('mousemove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    fab.classList.add('dragging');
    hidePreview();
    fabPos.right = drag.r - dx;
    fabPos.bottom = drag.b - dy;
    placeFab();
  }, { capture: true, signal: lifecycle.signal });
  document.addEventListener('mouseup', () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    fab.classList.remove('dragging');
    if (moved) {
      suppressClick = true;
      sset({ fabPos });
    }
  }, { capture: true, signal: lifecycle.signal });

  fab.addEventListener('click', () => {
    if (!active()) return;
    if (suppressClick) { suppressClick = false; return; }
    hidePreview();
    setImportMenu(false);
    panel.classList.toggle('open');
    if (isOpen()) {
      placePanel();
      render(true);
    } else {
      setSelecting(false);
      setPicking(false);
      setSetting(false);
      setHero(false);
    }
  });

  panel.addEventListener('mousedown', (e) => {
    if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) e.preventDefault();
  });

  // 從檔案總管回來時自動重新讀取
  window.addEventListener('focus', () => { if (active() && isOpen()) render(true); }, { signal: lifecycle.signal });
  document.addEventListener('visibilitychange', () => {
    if (active() && !document.hidden && isOpen()) render(true);
  }, { signal: lifecycle.signal });

  // ---------- 放大預覽 ----------
  const previewEl = $('.preview'), previewImg = $('.preview img'), previewName = $('.preview .name');
  let previewTimer = null;
  function showPreview(item, it) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      remoteLibrary.attach(previewImg,it,true);
      previewName.textContent = stripExt(it.name);
      const p = panel.getBoundingClientRect();
      const r = item.getBoundingClientRect();
      const W = 216, H = 230;
      let left = p.left - W - 8;
      let top = clamp(r.top + r.height / 2 - H / 2, 8, innerHeight - H - 8);
      if (left < 8) {
        left = p.right + 8;
        if (left + W > innerWidth - 8) { left = clamp(p.right - W, 8, innerWidth - W - 8); top = clamp(p.top - H - 8, 8, innerHeight - H - 8); }
      }
      previewEl.style.left = left + 'px';
      previewEl.style.top = top + 'px';
      previewEl.classList.add('show');
    }, 250);
  }
  function hidePreview() {
    clearTimeout(previewTimer);
    previewEl.classList.remove('show');
  }

  // ---------- 勾選刪除 ----------
  let selecting = false;
  const selected = new Set(); // 目前分頁的檔名
  const selCount = $('.selbar .count'), selDelBtn = $('[data-act="seldelete"]');
  let lastDeleted = null; // { fid, items: [{ name, blob }] }

  function updateSelbar() {
    selCount.textContent = selected.size ? GcsI18n.t('selected_count', selected.size) : GcsI18n.t('select_stickers');
    selDelBtn.disabled = selected.size === 0;
    selDelBtn.textContent = selected.size ? GcsI18n.t('delete_count', selected.size) : GcsI18n.t('delete');
  }
  function setSelecting(on) {
    selecting = on;
    selected.clear();
    panel.classList.toggle('selecting', on);
    grid.querySelectorAll('.item.checked').forEach((el) => el.classList.remove('checked'));
    updateSelbar();
  }

  async function deleteStickers(f, names) {
    if (!active() || f.remote) return;
    const done = [];
    let failed = 0;
    for (const name of names) {
      if (!active()) break;
      if (!IMG_EXT.test(name) || name.startsWith('.')) { failed++; continue; }
      try {
        const file = await (await f.handle.getFileHandle(name)).getFile();
        // 先把內容讀進記憶體，刪檔後才能復原
        const blob = new Blob([await file.arrayBuffer()], { type: file.type });
        if (!active()) break;
        await f.handle.removeEntry(name);
        done.push({ name, blob });
      } catch (e) { failed++; }
    }
    if (done.length) lastDeleted = { fid: f.id, items: done };
    toast(GcsI18n.t('deleted_result', done.length, failed ? GcsI18n.t('deleted_failed', failed) : ''));
    setSelecting(false);
    render(true);
  }

  async function undoDelete() {
    if (!active()) return;
    if (!lastDeleted) return;
    const f = folders.find((x) => x.id === lastDeleted.fid);
    if (!f || f.remote) { lastDeleted = null; return; }
    let n = 0;
    for (const d of lastDeleted.items) {
      try { await writeFile(f, d.name, d.blob, true); n++; } catch (e) { /* 略過 */ }
    }
    lastDeleted = null;
    toast(GcsI18n.t('restored', n));
    render(true);
  }

  // ---------- 畫面 ----------
  // 內建本機收藏有圖片才顯示分頁；保留原有外部資料夾與線上分類的行為。
  const visibleFolders = () => folders.filter(f => f.builtin
    ? f.items.length > 0
    : !f.hasCategories || f.items.length || !f.granted || f.error);
  const activeFolder = () => {
    const visible = visibleFolders();
    return visible.find(f => f.id === settings.activeTab) ||
      visible.find(f => f.parentId === settings.activeTab && f.handle.name === telegramCategoryName) ||
      visible.find(f => f.parentId === settings.activeTab) || visible[0] || null;
  };

  function showMsg(message, btnAct, btnText) {
    const box = document.createElement('div');
    box.className = 'msg';
    box.textContent = message;
    if (btnAct) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'b primary';
      button.dataset.act = btnAct;
      button.textContent = btnText;
      box.append(document.createElement('br'), button);
    }
    grid.replaceChildren(box);
  }

  function makeItem(it, opts) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'item';
    item.title = it.name;
    item.setAttribute('aria-label', stripExt(it.name));
    item.dataset.name = it.name;
    const img = document.createElement('img');
    remoteLibrary.attach(img,it);
    img.draggable = false;
    img.alt = '';
    item.appendChild(img);
    if (opts.grid && isPinned(it)) {
      const pin = document.createElement('span');
      pin.className = 'pin';
      pin.textContent = '📌';
      item.appendChild(pin);
    }
    const chk = document.createElement('span');
    chk.className = 'chk';
    chk.textContent = '✓';
    item.appendChild(chk);
    if (opts.grid && selected.has(it.name)) item.classList.add('checked');

    item.addEventListener('click', () => {
      if (picking) { setIconFromSticker(it).catch(lifecycle.failure); return; }
      if (selecting) {
        if (!opts.grid) return;
        if (selected.has(it.name)) selected.delete(it.name); else selected.add(it.name);
        item.classList.toggle('checked', selected.has(it.name));
        updateSelbar();
      } else {
        insertSticker(it).catch(lifecycle.failure);
      }
    });
    item.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!selecting) togglePin(it).catch(lifecycle.failure);
    });
    item.addEventListener('mouseenter', () => showPreview(item, it));
    item.addEventListener('mouseleave', hidePreview);
    return item;
  }

  function renderTabs() {
    const active = activeFolder();
    packManageButton.hidden = !GcsPackOrigin || !active;
    tabsEl.innerHTML = '';
    for (const f of visibleFolders()) {
      const b = document.createElement('button');
      b.className = 'tab' + (f === active ? ' active' : '');
      b.title = f.builtin ? f.handle.name : f.granted ? GcsI18n.t('folder_remove_hint', f.handle.name) : GcsI18n.t('folder_grant_hint', f.handle.name);
      b.setAttribute('aria-label', f.handle.name);
      b.setAttribute('aria-pressed', String(f === active));
      const first = f.granted && sortedItems(f)[0];
      if (!f.granted) b.textContent = '🔒';
      else if (first) {
        const img = document.createElement('img');
        remoteLibrary.attach(img,first);
        img.alt = '';
        b.appendChild(img);
      } else b.textContent = '📁';
      b.addEventListener('click', async () => {
        if (f !== activeFolder()) {
          setSelecting(false);
          settings.activeTab = f.id;
          sset({ activeTab: f.id });
        }
        if (!f.granted) {
          if (await checkPerm(f, true)) { render(true); return; }
          toast(GcsI18n.t('permission_denied'));
        }
        render();
      });
      b.addEventListener('contextmenu', (e) => { e.preventDefault(); if(!f.builtin)removeFolder(f).catch(lifecycle.failure); });
      tabsEl.appendChild(b);
    }
    const selectedTab = tabsEl.querySelector('.tab.active');
    if (selectedTab) {
      const left = selectedTab.getBoundingClientRect().left - tabsEl.getBoundingClientRect().left;
      if (left < 0) tabsEl.scrollLeft += left;
      else if (left + selectedTab.offsetWidth > tabsEl.clientWidth) tabsEl.scrollLeft += left + selectedTab.offsetWidth - tabsEl.clientWidth;
    }
  }

  function renderRecent() {
    const items = settings.recent.map(itemByKey).filter(Boolean).slice(0, MAX_RECENT);
    recentRow.innerHTML = '';
    for (const it of items) recentRow.appendChild(makeItem(it, { grid: false }));
    recentBox.classList.toggle('show', items.length > 0);
  }

  let rendering = false, renderAgain = false, renderReindex = false;
  async function render(reindex) {
    if (!active()) return;
    if (reindex) renderReindex = true;
    if (rendering) { renderAgain = true; return; }
    rendering = true;
    try {
      const doIndex = renderReindex || !folders.length;
      renderReindex = false;
      if (doIndex) await ensureIndex(); else { await loadFolders(); await settingsReady; }
      if (active()) drawPanel();
    } catch (error) {
      lifecycle.failure(error);
      if (active()) toast(GcsI18n.t('refresh_failed'));
    } finally {
      rendering = false;
      if (renderAgain) { renderAgain = false; render(); }
    }
  }

  function updateTelegramNotice() {
    const notice = $('.tg-notice');
    const alreadyAdded = folders.some(f => !f.parentId && !f.remote && !f.builtin && f.handle.name === telegramFolderName);
    // 只有根目錄尚未加入時才需要引導，已存在的分類直接使用頁籤操作。
    notice.hidden = !telegramFolderName || alreadyAdded;
    notice.querySelector('span').textContent = GcsI18n.t('tg_folder', telegramFolderName);
  }

  function drawPanel() {
    hidePreview();
    updateTelegramNotice();
    renderTabs();
    renderRecent();
    const f = activeFolder();
    if (!f) {
      if (folders.some(folder => folder.builtin && folder.error)) {
        showMsg(GcsI18n.t('local_storage_failed'), 'refresh', GcsI18n.t('refresh'));
      } else {
        showMsg(GcsI18n.t('local_empty'), 'upload', GcsI18n.t('local_files'));
      }
    } else if (!f.granted) {
      showMsg(GcsI18n.t('needs_permission', f.handle.name), 'grant', GcsI18n.t('authorize'));
    } else if (f.error && f.builtin) {
      showMsg(GcsI18n.t('local_storage_failed'), 'refresh', GcsI18n.t('refresh'));
    } else if (f.error) {
      showMsg(GcsI18n.t('folder_unreadable', f.handle.name), 'removefolder', GcsI18n.t('remove_tab'));
    } else if (!f.items.length) {
      if(f.builtin)showMsg(GcsI18n.t('local_empty'), 'upload', GcsI18n.t('local_files'));
      else showMsg(GcsI18n.t('empty_folder', f.handle.name));
    } else {
      grid.innerHTML = '';
      for (const s of [...selected]) if (!f.items.some((it) => it.name === s)) selected.delete(s);
      for (const it of sortedItems(f)) grid.appendChild(makeItem(it, { grid: true }));
    }
    updateSelbar();
    remoteLibrary.prune();
    if (isOpen()) {
      placePanel();
      if (heroDateChecked !== heroLocalDate()) updateHeroProgress();
      else drawHero();
    }
  }

  // ---------- 新增本機圖片（預設永遠存入私有收藏） ----------
  let importQueue=Promise.resolve();
  function addFiles(files, defaultName, privateOnly=false) {
    const chosen=[...files];
    // Keep subsequent selections independent; do not lose the FileList when
    // the input is reset or when another import is already processing.
    const work=importQueue.then(()=>importFiles(chosen,defaultName,privateOnly));
    importQueue=work.catch(()=>{});return work;
  }
  async function importFiles(files,defaultName,privateOnly){
    if (!active()||!files.length) return false;
    const imgs=files.filter(file=>file.type.startsWith('image/')||IMG_EXT.test(file.name));
    if(!imgs.length){toast(GcsI18n.t('local_import_failed',files.length));return false;}
    await loadFolders();await settingsReady;
    if(!active())return false;
    const current=activeFolder();
    // The explicit picker never uses or asks for file-system permission. Drag
    // and drop retains the existing external-folder workflow when authorized.
    const useBuiltin=privateOnly||!current||current.remote||current.builtin||!current.granted;
    const f=useBuiltin?(folders.find(folder=>folder.builtin)||localLibrary.folder()):current;
    let n=0,failed=files.length-imgs.length,lastError='';
    for(const file of imgs){
      if(!active())break;
      let name=file.name;
      if(!name||!IMG_EXT.test(name)){
        const ext=(file.type.split('/')[1]||'png').replace('jpeg','jpg').replace('svg+xml','svg');
        name=`${defaultName||GcsI18n.t('image_name')}_${timestamp()}${n?'_'+n:''}.${ext}`;
      }
      try{
        if(!IMG_EXT.test(name))throw new Error('local_invalid_image');
        await writeFile(f,name,file);n++;
      }catch(error){failed++;lastError=String(error?.message||error);}
    }
    if(!active())return false;
    if(n&&useBuiltin){
      settings.activeTab=GcsLocalLibrary.ID;
      await sset({activeTab:settings.activeTab});
    }
    const reason=['local_file_too_large','local_library_full','local_invalid_image'].includes(lastError)?GcsI18n.t(lastError):GcsI18n.t('local_storage_failed');
    if(failed)toast(n?GcsI18n.t('local_import_partial',n,failed):GcsI18n.t('local_import_error',reason));
    else if(n)toast(GcsI18n.t('saved_count',n,f.handle.name));
    if(n)updateHeroProgress('import',{count:n});
    render(true);return !!n;
  }
  function timestamp() {
    const d = new Date(), p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  fileUp.addEventListener('change', () => { addFiles(fileUp.files,undefined,true).catch(lifecycle.failure); fileUp.value = ''; });

  panel.addEventListener('dragover', (e) => { e.preventDefault(); panel.classList.add('drop'); });
  panel.addEventListener('dragleave', () => panel.classList.remove('drop'));
  panel.addEventListener('drop', (e) => {
    e.preventDefault();
    panel.classList.remove('drop');
    addFiles(e.dataTransfer.files).catch(lifecycle.failure);
  });

  // ---------- 打字叫出貼圖：輸入框打 ;關鍵字 ----------
  const acEl = $('.ac'), acGrid = $('.ac .acgrid'), acName = $('.ac .name'), acQ = $('.ac .q');
  let ac = null; // { node, start, end, el, query, results, index }

  function getTrigger() {
    const sel = document.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== 3) return null;
    const el = node.parentElement && node.parentElement.closest('[contenteditable="true"]');
    if (!el) return null;
    const before = node.textContent.slice(0, sel.anchorOffset);
    const m = before.match(/[;；]([^\s;；]{1,20})$/);
    if (!m) return null;
    return { node, start: sel.anchorOffset - m[0].length, end: sel.anchorOffset, el, query: m[1] };
  }

  function searchStickers(q) {
    const ql = q.toLowerCase();
    const recentRank = new Map(settings.recent.map((k, i) => [k, i]));
    const out = [];
    for (const f of folders) {
      const fname = f.handle.name.toLowerCase();
      for (const it of f.items) {
        const n = stripExt(it.name).toLowerCase();
        let score;
        if (n.startsWith(ql)) score = 0;
        else if (n.includes(ql)) score = 1;
        else if (fname.includes(ql)) score = 2;
        else continue;
        const k = keyOf(it);
        out.push({ it, score, r: recentRank.has(k) ? recentRank.get(k) : 999, p: isPinned(it) ? 0 : 1 });
      }
    }
    out.sort((a, b) => a.score - b.score || a.r - b.r || a.p - b.p
      || a.it.name.localeCompare(b.it.name, undefined, { numeric: true }));
    return out.slice(0, 16).map((x) => x.it);
  }

  let lastIndexAt = 0;
  async function updateAc() {
    if (!active()) return;
    const t = getTrigger();
    if (!t) { closeAc(); return; }
    if (Date.now() - lastIndexAt > 30000 || !folders.length) {
      lastIndexAt = Date.now();
      try { await ensureIndex(); } catch (error) { lifecycle.failure(error); return; }
    }
    if (!active()) return;
    const t2 = getTrigger(); // 等索引時可能又打了字
    if (!t2) { closeAc(); return; }
    const results = searchStickers(t2.query);
    if (!results.length) { closeAc(); return; }
    ac = { ...t2, results, index: 0 };
    drawAc();
  }

  function drawAc() {
    acQ.textContent = GcsI18n.t('search_query', ac.query);
    acGrid.innerHTML = '';
    ac.results.forEach((it, i) => {
      const item = document.createElement('div');
      item.className = 'item' + (i === ac.index ? ' cur' : '');
      const img = document.createElement('img');
      remoteLibrary.attach(img,it);
      img.alt = '';
      item.appendChild(img);
      item.addEventListener('mousedown', (e) => e.preventDefault());
      item.addEventListener('click', () => { ac.index = i; pickAc().catch(lifecycle.failure); });
      item.addEventListener('mouseenter', () => { ac.index = i; markAc(); });
      acGrid.appendChild(item);
    });
    markAc();
    // 放在游標上方
    let rect;
    try { rect = document.getSelection().getRangeAt(0).getBoundingClientRect(); } catch (e) { rect = null; }
    if (!rect || (!rect.width && !rect.height && !rect.top)) rect = ac.el.getBoundingClientRect();
    acEl.classList.add('show');
    const h = acEl.offsetHeight;
    const left = clamp(rect.left - 20, 8, innerWidth - 368);
    const top = rect.top - h - 8 >= 8 ? rect.top - h - 8 : rect.bottom + 8;
    acEl.style.left = left + 'px';
    acEl.style.top = top + 'px';
  }
  function markAc() {
    [...acGrid.children].forEach((el, i) => el.classList.toggle('cur', i === ac.index));
    const it = ac.results[ac.index];
    const f = folders.find((x) => x.id === it.fid);
    acName.textContent = `${stripExt(it.name)}${f ? `　·　${f.handle.name}` : ''}`;
  }
  function closeAc() {
    ac = null;
    acEl.classList.remove('show');
  }

  async function pickAc() {
    if (!active()) return;
    const st = ac;
    if (!st) return;
    closeAc();
    const it = st.results[st.index];
    // 刪掉打的 ;關鍵字
    try {
      const sel = document.getSelection();
      const r = document.createRange();
      r.setStart(st.node, st.start);
      r.setEnd(st.node, Math.min(st.end, st.node.length));
      sel.removeAllRanges();
      sel.addRange(r);
      document.execCommand('delete');
    } catch (e) { /* 刪不掉就留著 */ }
    lastEditable = st.el;
    await insertSticker(it);
  }

  document.addEventListener('input', (e) => {
    if (e.isComposing) return;
    const t = e.target;
    if (t && (t.isContentEditable || (t.closest && t.closest('[contenteditable="true"]')))) setTimeout(() => updateAc().catch(lifecycle.failure), 0);
  }, { capture: true, signal: lifecycle.signal });
  document.addEventListener('compositionend', () => setTimeout(() => updateAc().catch(lifecycle.failure), 0), { capture: true, signal: lifecycle.signal });
  document.addEventListener('selectionchange', () => { if (ac && !getTrigger()) closeAc(); }, { signal: lifecycle.signal });
  document.addEventListener('mousedown', (e) => {
    if (ac && !e.composedPath().includes(acEl)) closeAc();
    if (!importMenu.hidden && !e.composedPath().includes(importControl)) setImportMenu(false);
  }, { capture: true, signal: lifecycle.signal });

  // ---------- 鍵盤 ----------
  document.addEventListener('keydown', (e) => {
    if (!active() || e.isComposing || e.keyCode === 229) return;

    if (ac) {
      const n = ac.results.length;
      const moves = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 8, ArrowUp: -8 };
      let handled = true;
      if (e.key in moves) {
        ac.index = clamp(ac.index + moves[e.key], 0, n - 1);
        markAc();
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        pickAc().catch(lifecycle.failure);
      } else if (e.key === 'Escape') {
        closeAc();
      } else handled = false;
      if (handled) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    }

    if (!isOpen()) return;
    if (e.key === 'Escape' && !importMenu.hidden) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (importMenu.contains(root.activeElement)) importToggle.focus();
      setImportMenu(false);
      return;
    }
    if (e.key === 'Escape' && panel.classList.contains('hero')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      setHero(false);
      heroEntry.focus();
      return;
    }
    if (e.key === 'Escape' && (picking || panel.classList.contains('setting'))) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (picking) { setPicking(false); setSetting(true); } else setSetting(false);
    } else if (e.key === 'Escape' && selecting) {
      e.preventDefault();
      e.stopImmediatePropagation();
      setSelecting(false);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && lastDeleted && panel.matches(':hover')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      undoDelete().catch(lifecycle.failure);
    }
  }, { capture: true, signal: lifecycle.signal });

  // ---------- 按鈕 ----------
  async function onPanelClick(e) {
    if (!active()) return;
    const act = e.target.closest?.('[data-act]')?.dataset.act;
    if (act === 'import') { setImportMenu(importMenu.hidden); return; }
    if (!e.composedPath().includes(importControl) || act) setImportMenu(false);
    if (!act) return;
    const f = activeFolder();
    if (act === 'addfolder') addFolder().catch(lifecycle.failure);
    if (act === 'tgfolder') {
      toast(GcsI18n.t('choose_tg_root', telegramFolderName));
      addFolder().catch(lifecycle.failure);
    }
    if (act === 'refresh') render(true);
    if (act === 'pack-online') { closeAc(); await packUI.showOnline(); }
    if (act === 'pack-manage' && f && GcsPackOrigin) { closeAc(); await packUI.showManage(f); }
    if (act === 'telegram') {
      try {
        toast(GcsI18n.t('opening_tg'));
        const result = await lifecycle.call(done => chrome.runtime.sendMessage({ type: 'gcs-open-telegram' }, done));
        if (!result?.ok) toast(GcsI18n.t('open_failed_reload'));
      } catch (error) {
        lifecycle.failure(error);
        toast(GcsI18n.t('open_failed_refresh'));
      }
    }
    if (act === 'terms') {
      try {
        const result = await lifecycle.call(done => chrome.runtime.sendMessage({ type: 'gcs-open-terms' }, done));
        if (!result?.ok) toast(GcsI18n.t('terms_open_failed'));
      } catch (error) { lifecycle.failure(error); toast(GcsI18n.t('refresh_page')); }
    }
    if (act === 'hero') setHero(true);
    if (act === 'hero-back') {
      setHero(false);
      if (e.detail === 0) heroEntry.focus();
    }
    if (act === 'hero-daily' || act === 'hero-badges') {
      heroTab = act === 'hero-daily' ? 'daily' : 'badges';
      drawHero();
    }
    if (act === 'hero-switch') await updateHeroProgress('switch');
    if (act === 'hero-use') {
      const item = heroState?.day.target && itemByKey(heroState.day.target);
      if (item) { setHero(false); await insertSticker(item); }
    }
    if (act === 'settings') {
      if (e.detail > 0 && root.activeElement === heroEntry) heroEntry.blur();
      setSetting(!panel.classList.contains('setting'));
    }
    if (act === 'settings-done') setSetting(false);
    if (act === 'emoji-apply') {
      const g = firstGrapheme(emojiIn.value);
      if (!g) { toast(GcsI18n.t('emoji_required')); return; }
      emojiIn.value = '';
      await setFab({ fabIcon: { type: 'emoji', value: g } });
    }
    if (act === 'pickicon') {
      setSetting(false);
      setPicking(true);
      render();
    }
    if (act === 'pickcancel') { setPicking(false); setSetting(true); }
    if (act === 'fab-reset') await setFab({ fabIcon: { type: 'emoji', value: '😀' }, fabBg: 'blue', fabSize: 44 });
    if (act === 'grant' && f) {
      if (await checkPerm(f, true)) render(true);
      else toast(GcsI18n.t('permission_denied'));
    }
    if (act === 'removefolder' && f) removeFolder(f).catch(lifecycle.failure);
    // Must open the file picker synchronously within the user's click; awaiting
    // permission or opening a directory picker can consume user activation.
    if (act === 'upload') { fileUp.click(); return; }
    if (act === 'selmode') {
      if(f?.remote){toast(GcsI18n.t('pack_cloud_readonly'));return;}
      if (!f || !f.items.length) { toast(GcsI18n.t('no_stickers_delete')); return; }
      setSelecting(true);
    }
    if (act === 'selcancel') setSelecting(false);
    if (act === 'selall') {
      const items = [...grid.querySelectorAll('.item')];
      const all = items.length && items.every((el) => selected.has(el.dataset.name));
      items.forEach((el) => {
        if (all) selected.delete(el.dataset.name); else selected.add(el.dataset.name);
        el.classList.toggle('checked', !all);
      });
      updateSelbar();
    }
    if (act === 'seldelete' && selected.size && f && !f.remote) {
      if (confirm(GcsI18n.t('delete_confirm', f.handle.name, selected.size))) await deleteStickers(f, [...selected]);
    }
  }
  root.addEventListener('click', e => onPanelClick(e).catch(lifecycle.failure), { signal: lifecycle.signal });

  sget({ tgImportFolderName: '', tgImportCategoryName: '' }).then(data => {
    telegramFolderName = data.tgImportFolderName;
    telegramCategoryName = data.tgImportCategoryName;
    if (isOpen()) render(true);
  });
  let localRevisionTimer;
  lifecycle.onStop(()=>clearTimeout(localRevisionTimer));
  function onStorageChanged(changes, area) {
    if (!active()) return;
    if (area === 'local' && changes.heroProgress?.newValue) {
      acceptHeroState(changes.heroProgress.newValue);
    }
    if(area==='local'&&changes.gcsCloudCollectionRevision&&isOpen())render(true);
    if(area==='local'&&changes.gcsLocalLibraryRevision){
      // Batch many local imports into one re-index for other open chat tabs.
      lastIndexAt=0;clearTimeout(localRevisionTimer);
      localRevisionTimer=setTimeout(()=>{if(active()&&isOpen())render(true);},400);
    }
    if(area==='local'&&Object.entries(changes).some(([k,v])=>k.startsWith('gcsSyncState_')&&v.newValue?.status==='published'&&v.oldValue?.status!=='published')&&isOpen())render(true);
    if (area !== 'local' || (!changes.tgImportFolderName && !changes.tgImportCategoryName && !changes.tgImportUpdatedAt)) return;
    if (changes.tgImportFolderName) telegramFolderName = changes.tgImportFolderName.newValue || '';
    if (changes.tgImportCategoryName) telegramCategoryName = changes.tgImportCategoryName.newValue || '';
    if (isOpen()) render(true);
  }
  try {
    if (active()) chrome.storage.onChanged.addListener(onStorageChanged);
    lifecycle.onStop(()=>{try{chrome.storage.onChanged.removeListener(onStorageChanged);}catch{}});
  } catch (error) { lifecycle.failure(error); }

  // 啟動時先在背景建好索引（不跳授權），讓 ;關鍵字 可以直接用
  ensureIndex().then(() => { lastIndexAt = Date.now(); }).catch(lifecycle.failure);
})().catch(error => {
  if (!/Extension context invalidated/i.test(String(error?.message || error))) console.warn(GcsI18n.t('startup_failed'), error);
});
