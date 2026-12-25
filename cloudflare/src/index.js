import { createSync } from './sync.js';
import { guardRequest } from './abuse.js';
import { patrolStorage, storageStatus } from './storage-monitor.js';
const ID = /^[a-f0-9]{32}$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_COUNT = 200, MAX_FILE = 5 * 1024 * 1024, MAX_PACK = 100 * 1024 * 1024;
const EXT = { 'image/png': /\.(png|apng)$/i, 'image/gif': /\.gif$/i, 'image/jpeg': /\.(jpe?g|jfif)$/i, 'image/webp': /\.webp$/i, 'image/avif': /\.avif$/i };
const SAFE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
const err = (status, message) => { throw Object.assign(new Error(message), { status }); };
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { ...SAFE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extra } });
const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
const sha = async input => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', input)));
const random = size => hex(crypto.getRandomValues(new Uint8Array(size)));
const token = req => req.headers.get('Authorization')?.match(/^Bearer ([^\s]{16,256})$/)?.[1] || '';
const equal = (a, b) => { if (a.length !== b.length) return false; let diff = 0; for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i); return diff === 0; };
const db = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);
const key = (id, pos) => `packs/${id}/${pos}`;
const text = (value, max, required = true) => {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value) || (required && !value.trim())) err(400, 'invalid_text');
  return value.trim();
};
async function readBounded(req, max) {
  if (Number(req.headers.get('content-length')) > max) err(413, 'body_too_large');
  const reader = req.body?.getReader();
  if (!reader) err(400, 'missing_body');
  const chunks = []; let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) { await reader.cancel(); err(413, 'body_too_large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const out = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}
function matchesImage(bytes, mime) {
  const str = (off, len) => String.fromCharCode(...bytes.slice(off, off + len));
  if (mime === 'image/png') return bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((n,i) => bytes[i] === n);
  if (mime === 'image/gif') return ['GIF87a','GIF89a'].includes(str(0,6));
  if (mime === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (mime === 'image/webp') return str(0,4) === 'RIFF' && str(8,4) === 'WEBP';
  if (mime === 'image/avif') return str(4,4) === 'ftyp' && /^(avif|avis)$/.test(str(8,4));
  return false;
}
function validatePack(value) {
  if (!value || value.rightsConfirmed !== true || !Array.isArray(value.stickers) || !value.stickers.length || value.stickers.length > MAX_COUNT) err(400,'invalid_pack');
  const title = text(value.title, 80), author = text(value.author, 80, false), license = text(value.license, 250);
  let total = 0; const seen = new Set();
  const stickers = value.stickers.map(item => {
    if (!item || typeof item.mime !== 'string' || !Object.hasOwn(EXT, item.mime)) err(400, 'unsupported_image');
    const name = text(item.name, 180);
    if (name.startsWith('.') || /[/\\:*?"<>|]/.test(name) || !EXT[item.mime].test(name) || seen.has(name.toLowerCase())) err(400,'invalid_filename');
    if (!Number.isInteger(item.bytes) || item.bytes <= 0 || item.bytes > MAX_FILE || typeof item.sha256 !== 'string' || !HASH.test(item.sha256)) err(400,'invalid_image');
    seen.add(name.toLowerCase()); total += item.bytes;
    return { name, mime: item.mime, bytes: item.bytes, sha256: item.sha256 };
  });
  if (total > MAX_PACK) err(413, 'pack_too_large');
  return { title, author, license, stickers, total };
}
async function getPack(env, id) {
  return db(env,'SELECT * FROM packs WHERE id = ?',id).first();
}
async function owner(req, pack) {
  const bearer = token(req);
  if (!bearer || !equal(await sha(new TextEncoder().encode(bearer)), pack.owner_hash)) err(403,'forbidden');
}
async function getStickers(env, id) {
  return (await db(env,'SELECT position,name,mime,bytes,sha256,uploaded FROM stickers WHERE pack_id = ? ORDER BY position',id).all()).results;
}
async function manifest(env, pack) {
  const stickers = (await getStickers(env, pack.id)).map(({ uploaded, ...s }) => s);
  return { id: pack.id, title: pack.title, author: pack.author, license: pack.license, totalBytes: pack.total_bytes, publishedAt: pack.published_at, stickers };
}
async function removePack(env, id) {
  // Mark inaccessible before deleting objects. A failed R2 delete can be retried by cron.
  await db(env,'UPDATE packs SET status = ? WHERE id = ?','deleted',id).run();
  const pack = await getPack(env,id);
  if (!pack) return;
  if (pack.storage_version === 2) { await db(env,'DELETE FROM packs WHERE id = ?',id).run(); return; }
  const stickers = await getStickers(env,id);
  if (stickers.length) await env.STICKERS.delete(stickers.map(s => key(id,s.position)));
  await db(env,'DELETE FROM packs WHERE id = ?',id).run();
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function landing(pack) {
  const title = escapeHtml(pack.title);
  const imgs = pack.stickers.map(s => `<figure><img loading="lazy" src="/api/packs/${pack.id}/stickers/${s.position}" alt="${escapeHtml(s.name)}"><figcaption>${escapeHtml(s.name)}</figcaption></figure>`).join('');
  return new Response(`<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${title} · ImageHero</title><style>body{font:16px system-ui,sans-serif;margin:2rem auto;padding:0 1rem;max-width:760px;color:#182539;background:#f6f8fb}main{background:white;border-radius:18px;padding:24px}h1{margin-top:0}section{display:grid;grid-template-columns:repeat(auto-fill,minmax(100px,1fr));gap:12px}figure{margin:0;background:#f0f3f7;border-radius:12px;padding:8px}img{width:100%;aspect-ratio:1;object-fit:contain}figcaption{font-size:12px;overflow-wrap:anywhere}a{color:#1769d2}small{color:#526175}</style><main><small>ImageHero · 貼圖英雄</small><h1>${title}</h1><p>${escapeHtml(pack.author)} · ${pack.stickers.length} 張貼圖</p><p>${escapeHtml(pack.license)}</p><p>在貼圖英雄開啟「線上貼圖包」（新版位於設定），貼上本頁連結即可收藏整組。<a href="https://chromewebstore.google.com/detail/giabdmiaplhplbngilbdilanifkcbceb">取得擴充功能</a></p><section>${imgs}</section><details><summary>檢舉貼圖包</summary><p>請透過 <a href="https://chromewebstore.google.com/detail/giabdmiaplhplbngilbdilanifkcbceb" rel="noopener noreferrer">Chrome 商店支援</a> 聯繫，提供套件編號 <code>${escapeHtml(pack.id)}</code> 與問題說明。請勿在公開留言張貼個資、金鑰或私密圖片。</p></details></main></html>`, { headers: { ...SAFE_HEADERS, 'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" } });
}
const sync = createSync({ID,HASH,db,json,err,sha,random,token,equal,validatePack,readBounded,matchesImage,getPack,owner,manifest,landing,SAFE_HEADERS});
async function route(req, env) {
  const path = new URL(req.url).pathname;
  if (req.method === 'GET' && path === '/health') return json({ ok: true });
  await guardRequest(req,env,path);
  if (req.method === 'GET' && path === '/api/admin/storage') {
    const secret=env.MONITOR_KEY, bearer=token(req);
    if(typeof secret!=='string'||secret.length<32||!bearer||!equal(await sha(new TextEncoder().encode(bearer)),await sha(new TextEncoder().encode(secret))))err(403,'forbidden');
    return json(await storageStatus(env));
  }
  if(path.startsWith('/api/sync/')) return sync.route(req,env,path);
  if (req.method === 'POST' && path === '/api/packs') {
    const bearer = token(req);
    if (typeof env.PUBLISH_KEY !== 'string' || env.PUBLISH_KEY.length < 16) err(503,'publishing_disabled');
    if (!bearer || !equal(await sha(new TextEncoder().encode(bearer)), await sha(new TextEncoder().encode(env.PUBLISH_KEY)))) err(403,'forbidden');
    let value; try { value = JSON.parse(new TextDecoder().decode(await readBounded(req, 160 * 1024))); } catch (e) { if (e.status) throw e; err(400,'invalid_json'); }
    const p = validatePack(value), id = random(16), ownerToken = random(32), now = Date.now();
    const ownerHash = await sha(new TextEncoder().encode(ownerToken));
    const maxBytes = Number(env.MAX_STORAGE_BYTES || 1073741824);
    const maxPacks = Number(env.MAX_PACKS || 200);
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isInteger(maxPacks) || maxPacks <= 0) err(503,'invalid_service_limits');
    const result = await env.DB.batch([db(env,"INSERT INTO packs (id,title,author,license,owner_hash,status,created_at,total_bytes) SELECT ?,?,?,?,?,?,?,? WHERE (SELECT COALESCE(SUM(total_bytes),0) FROM packs WHERE storage_version=1) + (SELECT COALESCE(SUM(bytes),0) FROM sync_assets) + (SELECT COALESCE(SUM(bytes),0) FROM sync_legacy_garbage) + ? <= ? AND (SELECT COUNT(*) FROM packs) < ?",id,p.title,p.author,p.license,ownerHash,'draft',now,p.total,p.total,maxBytes,maxPacks),
      db(env,"INSERT INTO stickers (pack_id,position,name,mime,bytes,sha256) SELECT ?, CAST(key AS INTEGER), json_extract(value,'$.name'),json_extract(value,'$.mime'),json_extract(value,'$.bytes'),json_extract(value,'$.sha256') FROM json_each(?) WHERE EXISTS (SELECT 1 FROM packs WHERE id = ?)",id,JSON.stringify(p.stickers),id)]);
    if (!result[0].meta.changes) err(429,'service_quota_reached');
    return json({ id, ownerToken },201);
  }
  const m = path.match(/^\/api\/packs\/([a-f0-9]{32})(?:\/(publish|stickers\/(\d{1,3})))?$/);
  const page = path.match(/^\/p\/([a-f0-9]{32})\/?$/);
  if (!m && !page) err(404,'not_found');
  const id = (m || page)[1];
  if (!ID.test(id)) err(404,'not_found');
  const pack = await getPack(env,id);
  if (!pack) err(404,'not_found');
  if (req.method === 'GET') {
    // Do not disclose a held pack's contents or whether a moderation case exists.
    if(pack.moderation_hold_at!=null)err(404,'not_found');
    if (pack.status !== 'published') {
      if(pack.storage_version===2 && pack.status==='draft' && (page || !m?.[2])) {
        if(page) return new Response('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="robots" content="noindex,nofollow"><title>ImageHero</title><p>貼圖包同步中，請稍後重新整理。</p></html>',{status:202,headers:{...SAFE_HEADERS,'Content-Type':'text/html; charset=utf-8'}});
        return json({id,status:'pending'},202);
      }
      err(404,'not_found');
    }
    if (page) return landing(await manifest(env,pack));
    if (!m[2]) return json(await manifest(env,pack));
    if (m[3] !== undefined) {
      const s = await db(env,'SELECT * FROM stickers WHERE pack_id = ? AND position = ?',id,Number(m[3])).first();
      if (!s || (pack.storage_version!==2&&!s.uploaded)) err(404,'not_found');
      const object = pack.storage_version===2 ? await sync.image(env,s) : await env.STICKERS.get(key(id,s.position));
      if (!object) err(404,'not_found');
      return new Response(object.body, { headers: { ...SAFE_HEADERS, 'Content-Type':s.mime,'Content-Length':String(s.bytes),'Content-Security-Policy':"default-src 'none'; sandbox" } });
    }
  }
  if (!m) err(405,'method_not_allowed');
  await owner(req,pack);
  if (req.method === 'DELETE' && !m[2]) {
    // A deliberate revocation cannot be replayed as an expired public draft.
    // The ledger remains charged; scheduled expiry still permits exact resume.
    await db(env,'UPDATE sync_public_pack_usage SET revoked_at=? WHERE pack_id=?',Date.now(),id).run();
    await removePack(env,id);return json({ ok: true });
  }
  if(pack.moderation_hold_at!=null)err(409,'pack_unavailable');
  if (pack.storage_version===2) err(409,'use_sync_api');
  if (pack.status !== 'draft') err(409,'immutable_pack');
  if (req.method === 'PUT' && m[3] !== undefined) {
    const s = await db(env,'SELECT * FROM stickers WHERE pack_id = ? AND position = ?',id,Number(m[3])).first();
    if (!s) err(404,'not_found');
    const bytes = await readBounded(req,s.bytes);
    if (bytes.length !== s.bytes || !matchesImage(bytes,s.mime) || !equal(await sha(bytes),s.sha256)) err(400,'invalid_image_data');
    await env.STICKERS.put(key(id,s.position),bytes,{ httpMetadata:{ contentType:s.mime } });
    await db(env,'UPDATE stickers SET uploaded = 1 WHERE pack_id = ? AND position = ?',id,s.position).run();
    const latest = await getPack(env,id);
    if (!latest || latest.status === 'deleted') {
      await env.STICKERS.delete(key(id,s.position));
      err(409,'pack_deleted');
    }
    return json({ ok:true });
  }
  if (req.method === 'POST' && m[2] === 'publish') {
    const result = await db(env,"UPDATE packs SET status = 'published', published_at = ? WHERE id = ? AND status = 'draft' AND moderation_hold_at IS NULL AND NOT EXISTS (SELECT 1 FROM stickers WHERE pack_id = ? AND uploaded = 0)",Date.now(),id,id).run();
    if (!result.meta.changes) err(409,'incomplete_pack');
    return json(await manifest(env,await getPack(env,id)));
  }
  err(405,'method_not_allowed');
}
export default {
  async fetch(req,env) {
    try { return await route(req,env); }
    catch (e) { if (!e.status) console.error('ImageHero pack request failed', e.name); return json({ error:e.status ? e.message : 'server_error' },e.status || 500, e.retryAfter ? {'Retry-After':String(e.retryAfter)} : {}); }
  },
  async scheduled(event,env) {
    if(event.cron==='*/15 * * * *'){
      try { await patrolStorage(env,event.scheduledTime??Date.now()); }
      catch { console.error('ImageHero storage patrol failed'); throw new Error('storage_patrol_failed'); }
      return;
    }
    // The existing hourly trigger remains dedicated to cleanup.
    const { results } = await db(env,"SELECT id FROM packs WHERE status = 'deleted' OR (status = 'draft' AND moderation_hold_at IS NULL AND created_at < ?) LIMIT 4",Date.now()-24*60*60*1000).all();
    for (const { id } of results) { try { await removePack(env,id); } catch (e) { console.warn('Pack cleanup failed',e.name); } }
    await sync.gc(env);
  }
};
