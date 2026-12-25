const cloudShare=document.querySelector('#cloud-share');
const cloudText=(key,...v)=>GcsI18n.t('pack_'+key,...v);
function initCloudSync(){
  if(!GcsPackOrigin)return;
  document.querySelector('#cloud-sync-options').hidden=false;
  document.querySelector('#cloud-share-label').textContent=cloudText('tg_share');
  document.querySelector('#cloud-share-hint').textContent=cloudText('sync_notice');
}
// Find exactly one output for each selected Telegram sticker; never share other images
// in a user-chosen mixed category.
async function queueTelegramPack(target,pack,canonicalName){
  const files=[];
  for(const sticker of pack.stickers){
    const id=String(sticker.file_unique_id).replace(/[^a-zA-Z0-9_-]/g,'');
    const expected=stickerFilename(canonicalName,id,(sticker.is_animated||sticker.is_video)?'gif':'png');
    let handle,name=expected;
    try{handle=await target.getFileHandle(expected);}catch(e){
      if(e.name!=='NotFoundError')throw e;
      for await(const [candidate,fh] of target.entries()){
        if(fh.kind==='file'&&belongsToPack(candidate,canonicalName,new Set([id]))){handle=fh;name=candidate;break;}
      }
    }
    if(!handle)throw new Error('staging_incomplete');
    files.push({name,handle});
  }
  const job=await GcsSyncClient.enqueue({items:files,title:String(pack.title||canonicalName).slice(0,80),license:GcsPackCore.SHARE_ATTESTATION,rightsConfirmed:true,
    progress:(n,total)=>report(cloudText('preparing',n,total))});
  await GcsSyncClient.writeMarker(target,job);
  return job;
}
'use strict';

const form = document.querySelector('#import-form');
const rightsConfirm = document.querySelector('#rights-confirm');
const packInput = document.querySelector('#pack');
const tokenInput = document.querySelector('#token');
const rememberToken = document.querySelector('#remember-token');
const saveTokenButton = document.querySelector('#save-token');
const clearTokenButton = document.querySelector('#clear-token');
const tokenStatus = document.querySelector('#token-status');
const TOKEN_KEY = 'tgBotToken';
const folderName = document.querySelector('#folder-name');
const categoryInput = document.querySelector('#category');
const categories = document.querySelector('#categories');
const chooseButton = document.querySelector('#choose-folder');
const importButton = document.querySelector('#import-button');
const cancelButton = document.querySelector('#cancel-button');
const progressArea = document.querySelector('#progress-area');
const progress = document.querySelector('#progress');
const status = document.querySelector('#status');
const errors = document.querySelector('#errors');
const API = 'https://api.telegram.org';
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 256;
const MAX_SOURCE_SIDE = 4096;
const FRAME_RATE = 25;

let directory = null;
let controller = null;
let savingToken = false;

function packName(value) {
  let name = value.trim();
  if (/^(https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\//i.test(name)) {
    const url = new URL(/^https?:\/\//i.test(name) ? name : 'https://' + name);
    const match = /^\/addstickers\/([a-z0-9_]+)\/?$/i.exec(url.pathname);
    if (!match) throw new Error(GcsI18n.t('pack_link_invalid'));
    name = match[1];
  }
  if (!/^[a-z0-9_]{1,64}$/i.test(name)) throw new Error(GcsI18n.t('pack_name_invalid'));
  return name;
}

function filenamePart(value) {
  return String(value || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 48);
}

// File System Access 的 Handle 存在擴充功能自己的 IndexedDB。
function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('telegram-import', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('settings');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error(GcsI18n.t('folder_settings_read')));
  });
}

async function telegramSetting(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('settings', value === undefined ? 'readonly' : 'readwrite');
    const store = transaction.objectStore('settings');
    const request = value === undefined ? store.get(key) : value === null ? store.delete(key) : store.put(value, key);
    transaction.oncomplete = () => { db.close(); resolve(request.result); };
    transaction.onerror = () => { db.close(); reject(new Error(GcsI18n.t('tg_settings_save'))); };
    transaction.onabort = () => { db.close(); reject(new Error(GcsI18n.t('tg_settings_cancel'))); };
  });
}

function readToken() {
  const token = tokenInput.value.trim();
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error(GcsI18n.t('token_invalid'));
  return token;
}

function setTokenControlsDisabled(disabled) {
  tokenInput.disabled = rememberToken.disabled = saveTokenButton.disabled = clearTokenButton.disabled = disabled;
}

async function persistToken(token, remember) {
  // 本機 Token 存於擴充功能專屬的 IndexedDB，聊天頁的 content script 無法直接讀取。
  await telegramSetting(TOKEN_KEY, remember ? token : null);
  await chrome.storage.session.set({ [TOKEN_KEY]: token });
  tokenStatus.textContent = remember ? GcsI18n.t('token_remembered') : GcsI18n.t('token_session');
}

async function updateToken(action) {
  if (controller || savingToken) return;
  savingToken = true;
  setTokenControlsDisabled(true);
  importButton.disabled = true;
  try {
    if (action === 'clear') {
      await telegramSetting(TOKEN_KEY, null);
      await chrome.storage.session.remove(TOKEN_KEY);
      tokenInput.value = '';
      rememberToken.checked = false;
      tokenStatus.textContent = GcsI18n.t('token_cleared');
    } else if (action === 'forget') {
      await telegramSetting(TOKEN_KEY, null);
      const token = tokenInput.value.trim();
      if (/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) await chrome.storage.session.set({ [TOKEN_KEY]: token });
      tokenStatus.textContent = GcsI18n.t('token_forgotten');
    } else {
      await persistToken(readToken(), rememberToken.checked);
    }
  } catch (error) {
    tokenStatus.textContent = String(error.message || '').replace(/\d+:[A-Za-z0-9_-]{20,}/g, GcsI18n.t('redacted'));
  } finally {
    savingToken = false;
    setTokenControlsDisabled(false);
    importButton.disabled = false;
  }
}

function report(message) {
  progressArea.hidden = false;
  status.textContent = message;
}

async function chooseFolder() {
  const chosen = await window.showDirectoryPicker({ id: 'gcs-telegram-stickers', mode: 'readwrite' });
  directory = chosen;
  folderName.textContent = chosen.name;
  await telegramSetting('folder', chosen);
  await chrome.storage.local.set({ tgImportFolderName: chosen.name });
  await refreshCategories();
}

async function categoryFolders() {
  const result = [];
  if (!directory) return result;
  for await (const [name, handle] of directory.entries()) {
    if (handle.kind === 'directory' && !name.startsWith('.')) result.push(handle);
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

async function refreshCategories() {
  categories.replaceChildren();
  if (!directory || await directory.queryPermission({ mode: 'read' }) !== 'granted') return;
  for (const folder of await categoryFolders()) {
    const option = document.createElement('option');
    option.value = folder.name;
    categories.append(option);
  }
}

function validateCategory(value) {
  const name = value.trim();
  if (!name || name.startsWith('.') || /[\\/:*?"<>|\u0000-\u001f]/.test(name) || name.length > 80) {
    throw new Error(GcsI18n.t('category_invalid'));
  }
  return name;
}

function stickerFilename(name, id, extension) {
  return `TG_${name}_${id}.${extension}`;
}

function belongsToPack(filename, packName, stickerIds) {
  // 舊版名稱同時含貼圖包標題與短名稱；依官方短名稱及貼圖唯一 ID 比對。
  if (!filename.startsWith('TG_') || !/\.(gif|png)$/i.test(filename)) return false;
  const marker = '_' + packName + '_';
  const stem = filename.replace(/\.(gif|png)$/i, '');
  const index = stem.lastIndexOf(marker);
  if (index >= 0 && stickerIds.has(stem.slice(index + marker.length))) return true;
  const prefix = 'TG_' + packName + '_';
  return stem.startsWith(prefix) && stickerIds.has(stem.slice(prefix.length));
}

async function resolveCategory(pack, name, requested) {
  if (requested.trim()) return directory.getDirectoryHandle(validateCategory(requested), { create: true });
  const folders = await categoryFolders();
  const stickerIds = new Set(pack.stickers.map(sticker => String(sticker.file_unique_id)));
  let best = null;
  let bestCount = 0;
  for (const folder of folders) {
    let count = 0;
    for await (const [filename, handle] of folder.entries()) {
      if (handle.kind === 'file' && belongsToPack(filename, name, stickerIds) && (await handle.getFile()).size > 0) count++;
    }
    if (count > bestCount) { bestCount = count; best = folder; }
  }
  if (best) return best;
  const title = filenamePart(pack.title || name).replace(/^\.+/, '');
  const category = validateCategory(title && title !== name ? `${title.slice(0, Math.min(30, 77 - name.length))} (${name})` : name);
  return directory.getDirectoryHandle(category, { create: true });
}

async function existingStickers(folder, name, stickerIds) {
  const result = new Set();
  for await (const [filename, handle] of folder.entries()) {
    if (handle.kind !== 'file' || !belongsToPack(filename, name, stickerIds)) continue;
    const stem = filename.replace(/\.(gif|png)$/i, '');
    const marker = '_' + name + '_';
    const index = stem.lastIndexOf(marker);
    const id = index >= 0 ? stem.slice(index + marker.length) : stem.slice(('TG_' + name + '_').length);
    if ((await handle.getFile()).size > 0) result.add(id);
  }
  return result;
}

async function ensureFolder() {
  if (!directory) {
    await chooseFolder();
    return;
  }
  if (await directory.queryPermission({ mode: 'readwrite' }) !== 'granted' &&
      await directory.requestPermission({ mode: 'readwrite' }) !== 'granted') {
    throw new Error(GcsI18n.t('folder_rw_required'));
  }
}

async function telegramCall(token, method, data, signal, retry = true) {
  // 只請求 Telegram 官方 HTTPS Bot API，不將 Token 傳往聊天頁或其他網站。
  let response;
  try {
    response = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data), signal, redirect: 'error', cache: 'no-store',
      credentials: 'omit', referrerPolicy: 'no-referrer'
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new Error(GcsI18n.t('tg_connection_failed'));
  }
  if (response.status === 401) throw new Error(GcsI18n.t('token_unauthorized'));
  if (response.status === 429 && retry) {
    const wait = Number((await response.json()).parameters?.retry_after);
    if (wait > 0 && wait <= 60) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, wait * 1000);
        signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
      });
      return telegramCall(token, method, data, signal, false);
    }
  }
  if (!response.ok) throw new Error(method === 'getStickerSet' && response.status === 400 ? GcsI18n.t('pack_not_found') : GcsI18n.t('tg_http_error', response.status));
  const result = await response.json();
  if (!result.ok) throw new Error(GcsI18n.t('tg_response_error'));
  return result.result;
}

async function downloadSticker(token, sticker, signal) {
  const file = await telegramCall(token, 'getFile', { file_id: sticker.file_id }, signal);
  const path = file.file_path;
  if (typeof path !== 'string' || !/^[a-zA-Z0-9_/-]+\.[a-zA-Z0-9]+$/.test(path) ||
      path.startsWith('/') || path.split('/').some(part => !part)) {
    throw new Error(GcsI18n.t('tg_file_path_invalid'));
  }
  if (file.file_size > MAX_FILE_BYTES) throw new Error(GcsI18n.t('file_too_large'));
  let response;
  try {
    response = await fetch(`${API}/file/bot${token}/${path}`, {
      signal, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer'
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new Error(GcsI18n.t('download_failed'));
  }
  if (!response.ok) throw new Error(GcsI18n.t('download_http', response.status));
  return readLimited(response.body, MAX_FILE_BYTES);
}

async function readLimited(stream, maxBytes) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(GcsI18n.t('data_too_large'));
      }
      chunks.push(value);
    }
    return new Blob(chunks).arrayBuffer();
  } finally {
    reader.releaseLock();
  }
}

function scaledSize(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || width > MAX_SOURCE_SIDE || height > MAX_SOURCE_SIDE) {
    throw new Error(GcsI18n.t('unsupported_dimensions', width, height));
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

function eventOnce(target, event, signal, timeout = 10000) {
  return new Promise((resolve, reject) => {
    let timer;
    function cleanup() {
      clearTimeout(timer);
      target.removeEventListener(event, success);
      target.removeEventListener('error', fail);
      signal.removeEventListener('abort', abort);
    }
    function success() { cleanup(); resolve(); }
    function fail() { cleanup(); reject(new Error(GcsI18n.t('video_decode'))); }
    function abort() { cleanup(); reject(signal.reason); }
    timer = setTimeout(fail, timeout);
    target.addEventListener(event, success, { once: true });
    target.addEventListener('error', fail, { once: true });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

function gifFromFrames(frames, width, height, delays) {
  return new Blob([window.__gcsEncodeGif(frames, width, height, delays)], { type: 'image/gif' });
}

async function videoToGif(bytes, signal) {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }));
  try {
    const loaded = eventOnce(video, 'loadeddata', signal);
    video.src = url;
    await loaded;
    const [width, height] = scaledSize(video.videoWidth, video.videoHeight);
    const duration = Number.isFinite(video.duration) ? Math.min(video.duration, 3.1) : 3;
    if (duration <= 0) throw new Error(GcsI18n.t('video_duration'));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const count = Math.max(1, Math.ceil(duration * FRAME_RATE));
    const frames = [];
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      const time = i / count * duration;
      if (Math.abs(video.currentTime - time) > 0.001) {
        const seeked = eventOnce(video, 'seeked', signal);
        video.currentTime = time;
        await seeked;
      }
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(video, 0, 0, width, height);
      frames.push(new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer));
    }
    return gifFromFrames(frames, width, height, frames.map(() => duration * 1000 / count));
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

async function tgsToGif(bytes, signal) {
  const compressed = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const json = await readLimited(compressed, MAX_FILE_BYTES);
  const animationData = JSON.parse(new TextDecoder().decode(json));
  const { w, h, ip, op, fr } = animationData;
  const [width, height] = scaledSize(w, h);
  const duration = (op - ip) / fr;
  if (!Number.isFinite(duration) || duration <= 0 || duration > 3.1 || !Number.isFinite(fr) || fr <= 0 || fr > 120) {
    throw new Error(GcsI18n.t('tgs_duration'));
  }
  // Telegram TGS 為純向量動畫；拒絕外部影像、字型及分段資源。
  if ((animationData.assets || []).some(asset => asset.p || asset.u) || animationData.fonts || animationData.segments) {
    throw new Error(GcsI18n.t('tgs_resources'));
  }
  const container = document.createElement('div');
  container.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:${height}px;`;
  document.body.append(container);
  let animation;
  try {
    animation = window.lottie.loadAnimation({
      container, renderer: 'canvas', loop: false, autoplay: false, animationData,
      rendererSettings: { clearCanvas: true, dpr: 1 }
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(GcsI18n.t('tgs_timeout'))), 10000);
      animation.addEventListener('DOMLoaded', () => { clearTimeout(timer); resolve(); });
      animation.addEventListener('data_failed', () => { clearTimeout(timer); reject(new Error(GcsI18n.t('tgs_decode_failed'))); });
    });
    const canvas = container.querySelector('canvas');
    if (!canvas) throw new Error(GcsI18n.t('tgs_canvas'));
    const ctx = canvas.getContext('2d');
    const count = Math.max(1, Math.ceil(duration * FRAME_RATE));
    const frames = [];
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      animation.goToAndStop(i / count * (op - ip), true);
      frames.push(new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer));
    }
    return gifFromFrames(frames, width, height, frames.map(() => duration * 1000 / count));
  } finally {
    animation?.destroy();
    container.remove();
  }
}

async function staticToPng(bytes) {
  const image = await createImageBitmap(new Blob([bytes]));
  try {
    const [width, height] = scaledSize(image.width, image.height);
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d').drawImage(image, 0, 0, width, height);
    return canvas.convertToBlob({ type: 'image/png' });
  } finally {
    image.close();
  }
}

async function saveSticker(folder, name, blob) {
  const handle = await folder.getFileHandle(name, { create: true });
  const writer = await handle.createWritable();
  try {
    await writer.write(blob);
    await writer.close();
  } catch (error) {
    try { await writer.abort(); } catch (_) { /* already closed */ }
    throw error;
  }
}

async function importPack(event) {
  event.preventDefault();
  if (!(await GcsTerms.hasConsent())) {
    location.replace(chrome.runtime.getURL('terms.html') + '?next=telegram');
    return;
  }
  if (controller || savingToken) return;
  if (!rightsConfirm.checked) { report(GcsI18n.t('rights_required')); return; }
  const cloudApproved=!!GcsPackOrigin&&cloudShare.checked;
  errors.replaceChildren();
  report(GcsI18n.t('import_preparing'));
  progress.value = 0;
  progress.max = 1;
  controller = new AbortController();
  const signal = controller.signal;
  importButton.disabled = chooseButton.disabled = packInput.disabled = categoryInput.disabled = rightsConfirm.disabled = true;
  setTokenControlsDisabled(true);
  cloudShare.disabled=true;
  cancelButton.hidden = false;
  let added = 0, skipped = 0, failed = 0;
  try {
    const name = packName(packInput.value);
    const token = readToken();
    await ensureFolder();
    const pack = await telegramCall(token, 'getStickerSet', { name }, signal);
    await persistToken(token, rememberToken.checked);
    if (!Array.isArray(pack.stickers) || !pack.stickers.length) throw new Error(GcsI18n.t('pack_empty'));
    const canonicalName = name.toLowerCase();
    const target = await resolveCategory(pack, canonicalName, categoryInput.value);
    const stickerIds = new Set(pack.stickers.map(sticker => String(sticker.file_unique_id)));
    const existing = await existingStickers(target, canonicalName, stickerIds);
    progress.max = pack.stickers.length;
    for (const [i, sticker] of pack.stickers.entries()) {
      signal.throwIfAborted();
      report(GcsI18n.t('import_progress', target.name, i + 1, pack.stickers.length));
      try {
        const animated = sticker.is_animated || sticker.is_video;
        const id = String(sticker.file_unique_id).replace(/[^a-zA-Z0-9_-]/g, '');
        if (!id) throw new Error(GcsI18n.t('invalid_sticker_id'));
        const outputName = stickerFilename(canonicalName, id, animated ? 'gif' : 'png');
        if (existing.has(id)) {
          skipped++;
          continue;
        }
        const bytes = await downloadSticker(token, sticker, signal);
        const blob = sticker.is_animated ? await tgsToGif(bytes, signal) :
          sticker.is_video ? await videoToGif(bytes, signal) : await staticToPng(bytes);
        signal.throwIfAborted();
        await saveSticker(target, outputName, blob);
        existing.add(id);
        added++;
      } catch (error) {
        if (signal.aborted) throw error;
        failed++;
        const item = document.createElement('li');
        // 不將可能含 Token 或檔案 URL 的瀏覽器錯誤詳情寫進畫面。
        const message = String(error.message || '').replace(/\d+:[A-Za-z0-9_-]{20,}/g, GcsI18n.t('redacted'));
        item.textContent = GcsI18n.t('import_item_error', i + 1, message);
        errors.append(item);
      } finally {
        progress.value = i + 1;
      }
    }
    await chrome.storage.local.set({ tgImportFolderName: directory.name, tgImportCategoryName: target.name, tgImportUpdatedAt: Date.now() });
    await refreshCategories();
    categoryInput.value = '';
    report(GcsI18n.t('import_complete', directory.name, target.name, added, skipped, failed));
    if(cloudApproved&&failed===0){
      try{await queueTelegramPack(target,pack,canonicalName);report(GcsI18n.t('import_complete',directory.name,target.name,added,skipped,failed)+' · '+cloudText('sync_queued'));}
      catch(e){report(GcsI18n.t('import_complete',directory.name,target.name,added,skipped,failed)+' · '+cloudText('error',e.message));}
    }
  } catch (error) {
    report(signal.aborted ? GcsI18n.t('import_stopped', added, skipped, failed) :
      GcsI18n.t('import_failed', String(error.message || '').replace(/\d+:[A-Za-z0-9_-]{20,}/g, GcsI18n.t('redacted'))));
  } finally {
    if (added) {
      // 任務計數只採用成功寫入的新圖片，包含中途停止前已完成的部分。
      chrome.runtime.sendMessage({ type: 'gcs-hero', event: 'import', count: added }).catch(() => {});
    }
    controller = null;
    importButton.disabled = chooseButton.disabled = packInput.disabled = categoryInput.disabled = rightsConfirm.disabled = false;
    rightsConfirm.checked = false;
    cloudShare.disabled=false;
    cloudShare.checked=false;
    setTokenControlsDisabled(false);
    cancelButton.hidden = true;
  }
}

async function initializeTelegram() {
  if (!(await GcsTerms.hasConsent())) {
    location.replace(chrome.runtime.getURL('terms.html') + '?next=telegram');
    return;
  }
  try {
    await initCloudSync();
    const [remembered, session] = await Promise.all([
      telegramSetting(TOKEN_KEY), chrome.storage.session.get(TOKEN_KEY)
    ]);
    rememberToken.checked = Boolean(remembered);
    tokenInput.value = session[TOKEN_KEY] || remembered || '';
    if (tokenInput.value) tokenStatus.textContent = remembered ? GcsI18n.t('token_already') : GcsI18n.t('token_loaded');
  } catch (error) {
    tokenStatus.textContent = GcsI18n.t('token_read_failed');
  }
  document.querySelector('#telegram-main').hidden = false;
  saveTokenButton.addEventListener('click', () => updateToken('save'));
  clearTokenButton.addEventListener('click', () => updateToken('clear'));
  rememberToken.addEventListener('change', () => {
    if (!rememberToken.checked) updateToken('forget');
    else tokenStatus.textContent = GcsI18n.t('token_save_hint');
  });
  chooseButton.addEventListener('click', async () => {
    try { await chooseFolder(); }
    catch (error) { if (error.name !== 'AbortError') report(error.message); }
  });
  form.addEventListener('submit', importPack);
  cancelButton.addEventListener('click', () => controller?.abort());
  telegramSetting('folder').then(handle => {
    if (handle && !directory) {
      directory = handle;
      folderName.textContent = handle.name;
      chrome.storage.local.set({ tgImportFolderName: handle.name }).catch(() => {});
      refreshCategories().catch(() => {});
    }
  }).catch(() => {});
}
initializeTelegram().catch(() => {});
