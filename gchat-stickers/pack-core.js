globalThis.GcsPackCore = (() => {
  const idPattern = /^[a-f0-9]{32}$/;
  const hashPattern = /^[a-f0-9]{64}$/;
  const MIME = { png:'image/png',apng:'image/png',gif:'image/gif',jpg:'image/jpeg',jpeg:'image/jpeg',jfif:'image/jpeg',webp:'image/webp',avif:'image/avif' };
  const MAX_FILE = 5 * 1024 * 1024, MAX_PACK = 100 * 1024 * 1024, MAX_COUNT = 200;
  const mime = name => { const ext = name.split('.').pop().toLowerCase(); return Object.hasOwn(MIME,ext) ? MIME[ext] : ''; };
  const validName = name => typeof name === 'string' && name.length <= 180 && !name.startsWith('.') && !/[/\\:*?"<>|\u0000-\u001f\u007f]/.test(name) && !!mime(name);
  const sha = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),v => v.toString(16).padStart(2,'0')).join('');
  const packLink = id => idPattern.test(id) && globalThis.GcsPackOrigin ? globalThis.GcsPackOrigin + '/p/' + id : '';
  function parseLink(value) {
    try {
      const url = new URL(value);
      if (url.origin !== globalThis.GcsPackOrigin || url.username || url.password || url.search || url.hash) return '';
      return url.pathname.match(/^\/p\/([a-f0-9]{32})\/?$/)?.[1] || '';
    } catch { return ''; }
  }
  const marker = id => 'IH_' + id + '_';
  const parseMarker = value => String(value || '').match(/\bIH_([a-f0-9]{32})_/i)?.[1]?.toLowerCase() || '';
  const validManifest = p => !!p && idPattern.test(p.id) && typeof p.title === 'string' && p.title.length <= 80 && typeof p.author === 'string' && p.author.length <= 80 && typeof p.license === 'string' && p.license.length <= 250 && Array.isArray(p.stickers) && p.stickers.length > 0 && p.stickers.length <= MAX_COUNT && p.totalBytes === p.stickers.reduce((n,s)=>n+(s?.bytes||0),0) && p.totalBytes <= MAX_PACK && p.stickers.every((s,i) => s?.position === i && validName(s.name) && s.mime === mime(s.name) && Number.isInteger(s.bytes) && s.bytes > 0 && s.bytes <= MAX_FILE && hashPattern.test(s.sha256)) && new Set(p.stickers.map(s=>s.name.toLowerCase())).size === p.stickers.length;
  function encode(bytes) {
    let str = '';
    for (let i=0;i<bytes.length;i+=32768) str += String.fromCharCode(...bytes.subarray(i,i+32768));
    return btoa(str);
  }
  const decode = s => Uint8Array.from(atob(s), c=>c.charCodeAt(0));
  const safeFolder = title => String(title).replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g,'_').replace(/^[. ]+|[. ]+$/g,'').slice(0,65) || 'ImageHero';
  // Ownership is by immutable pack ID, not title or sticker count. A local
  // association is only complete if every original file still matches the manifest.
  async function packOwnership(pack,folders){
    for(const f of folders){
      if(f.remote||!f.granted||!f.handle?.getFileHandle)continue;
      const metas=f.packAssociations||[f.packMeta].filter(Boolean);
      const match=metas.some(m=>m?.id===pack.id&&['pending','complete'].includes(m.status)&&
        pack.stickers.every(s=>m.files&&Object.hasOwn(m.files,s.name)&&m.files[s.name]===s.sha256));
      if(!match)continue;
      try{
        let full=true;
        for(const s of pack.stickers){
          const file=await (await f.handle.getFileHandle(s.name)).getFile();
          if(file.size!==s.bytes||await sha(await file.arrayBuffer())!==s.sha256){full=false;break;}
        }
        if(full)return 'local';
      }catch{/* Missing files/permissions do not count as a complete collection. */}
    }
    return folders.some(f=>f.remote&&f.packMeta?.id===pack.id)?'cloud':'none';
  }
  const SHARE_ATTESTATION='Publisher confirms lawful reproduction, upload and redistribution via an unlisted link under Sticker Hero Terms v1.6.';
  return { packOwnership, SHARE_ATTESTATION, idPattern, hashPattern, MAX_FILE, MAX_PACK, MAX_COUNT, mime, validName, sha, packLink, parseLink, marker, parseMarker, validManifest, encode, decode, safeFolder };
})();
