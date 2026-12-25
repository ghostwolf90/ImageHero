// ImageHero v1 writes a flat, uncompressed ZIP. Read only this layout, never
// extract paths or execute content from an archive.
globalThis.HeroArchive = (() => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8',{fatal:true});
  const table = Uint32Array.from({length:256}, (_,n) => {
    for (let i=0;i<8;i++) n = (n>>>1) ^ (n&1 ? 0xedb88320 : 0);
    return n;
  });
  function crc(bytes) {
    let value = -1;
    for (const byte of bytes) value = table[(value^byte)&255] ^ (value>>>8);
    return ~value >>> 0;
  }
  function zip(entries) {
    const parts = [], directory = [];
    let offset = 0;
    for (const {path,blob,checksum} of entries) {
      const name = encoder.encode(path);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0,0x04034b50,true);
      local.setUint16(4,20,true);
      local.setUint16(12,33,true);
      local.setUint32(14,checksum,true);
      local.setUint32(18,blob.size,true);
      local.setUint32(22,blob.size,true);
      local.setUint16(26,name.length,true);
      const central = new DataView(new ArrayBuffer(46));
      central.setUint32(0,0x02014b50,true);
      central.setUint16(4,20,true);
      new Uint8Array(central.buffer,6,26).set(new Uint8Array(local.buffer,4));
      central.setUint32(42,offset,true);
      parts.push(local,name,blob);
      directory.push(central,name);
      offset += 30 + name.length + blob.size;
    }
    const index = new Blob(directory);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0,0x06054b50,true);
    end.setUint16(8,entries.length,true);
    end.setUint16(10,entries.length,true);
    end.setUint32(12,index.size,true);
    end.setUint32(16,offset,true);
    return new Blob([...parts,index,end],{type:'application/zip'});
  }
  function check(ok) {
    if (!ok) throw new Error('invalid_backup');
  }
  async function unpack(file) {
    let offset = 0;
    async function next(path,limit) {
      const header = new DataView(await file.slice(offset,offset+30).arrayBuffer());
      const size = header.getUint32(18,true);
      check(header.getUint32(0,true)===0x04034b50 && header.getUint32(6,true)===0 &&
        size>0 && size<=limit && header.getUint32(22,true)===size && !header.getUint16(28,true));
      offset += 30;
      const end = offset + header.getUint16(26,true);
      check(await file.slice(offset,end).text()===path);
      const blob = file.slice(end,end+size);
      offset = end+size;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      check(bytes.length===size && crc(bytes)===header.getUint32(14,true));
      return {bytes,blob};
    }
    const meta = JSON.parse(decoder.decode((await next('ImageHero.json',16*1024*1024)).bytes));
    check(meta.format==='ImageHero/1' && Array.isArray(meta.images) && meta.images.length<=2000);
    const keys = new Set();
    let total = 0;
    for (const [i,row] of meta.images.entries()) {
      check(typeof row.fid==='string' && typeof row.name==='string' && row.name.length<=255 &&
        typeof row.label==='string' && row.label.length<=512 && row.fid.length<=1024);
      row.key = row.fid+'/'+row.name;
      check(!keys.has(row.key));
      keys.add(row.key);
      const {bytes,blob} = await next('images/'+i,20*1024*1024);
      total += bytes.length;
      check(total<=512*1024*1024 && await GcsPackCore.sha(bytes)===row.hash);
      row.blob = blob;
    }
    const end = new DataView(await file.slice(-22).arrayBuffer());
    check(end.getUint32(0,true)===0x06054b50 && end.getUint16(10,true)===keys.size+1 &&
      end.getUint32(16,true)===offset && offset+end.getUint32(12,true)+22===file.size);
    return meta;
  }

  // Only the encrypted envelope contains ownership records. Bind it to the
  // configured service, so a backup cannot redirect a deletion credential.
  async function credentials(password,envelope,records) {
    const salt = records ? crypto.getRandomValues(new Uint8Array(16)) : GcsPackCore.decode(envelope.salt);
    const iv = records ? crypto.getRandomValues(new Uint8Array(12)) : GcsPackCore.decode(envelope.iv);
    check(salt.length===16 && iv.length===12 && password.length>=12);
    const material = await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveKey']);
    const key = await crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},
      material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const params = {name:'AES-GCM',iv,additionalData:encoder.encode('ImageHero/1/'+GcsPackOrigin)};
    if (records) {
      const data = await crypto.subtle.encrypt(params,key,encoder.encode(JSON.stringify(records)));
      return {salt:GcsPackCore.encode(salt),iv:GcsPackCore.encode(iv),data:GcsPackCore.encode(new Uint8Array(data))};
    }
    const plain = await crypto.subtle.decrypt(params,key,GcsPackCore.decode(envelope.data));
    return JSON.parse(decoder.decode(plain));
  }
  return {zip,unpack,credentials,crc,check};
})();
