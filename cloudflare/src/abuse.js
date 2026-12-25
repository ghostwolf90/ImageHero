// Network prefix from Cloudflare's edge-managed header, never X-Forwarded-For.
// Group IPv6 /64 so rotating interface addresses does not reset the limits.
export function networkPrefix(req) {
  const raw=(req.headers.get('CF-Connecting-IP')||'').trim().toLowerCase();
  const v4=raw.split('.');
  if(v4.length===4&&v4.every(x=>/^\d{1,3}$/.test(x)&&Number(x)<=255))return 'v4:'+v4.map(Number).join('.');
  try {
    if(!raw.includes(':')||raw.includes('%'))return 'unknown';
    const normalized=new URL('http://['+raw+']/').hostname.slice(1,-1);
    const [left,right]=normalized.split('::'), a=left?left.split(':'):[], b=right?right.split(':'):[];
    const parts=right===undefined?a:[...a,...Array(8-a.length-b.length).fill('0'),...b];
    if(parts.length!==8)return 'unknown';
    if(parts.slice(0,5).every(x=>parseInt(x,16)===0)&&parseInt(parts[5],16)===65535){
      const a=parseInt(parts[6],16),b=parseInt(parts[7],16);return 'v4:'+[(a>>8)&255,a&255,(b>>8)&255,b&255].join('.');
    }
    return 'v6:'+parts.slice(0,4).map(x=>parseInt(x,16).toString(16)).join(':')+'/64';
  }catch{return 'unknown';}
}
export const dayStart=now=>Math.floor(now/86400000)*86400000;
export const publicEnabled=env=>env.PUBLIC_ENROLLMENT==='true';
export function publicLimits(env) {
  const vals={
    devices:Number(env.MAX_PUBLIC_DEVICES??90),
    enrollIP:Number(env.MAX_PUBLIC_ENROLL_IP_DAY??5),
    enrollDay:Number(env.MAX_PUBLIC_ENROLL_DAY??25),
    livePacks:Number(env.MAX_PUBLIC_DEVICE_PACKS??10),
    liveBytes:Number(env.MAX_PUBLIC_DEVICE_BYTES??157286400),
    totalPacks:Number(env.MAX_PUBLIC_PACKS??150),
    storageBytes:Number(env.MAX_PUBLIC_STORAGE_BYTES??805306368),
    deviceDay:Number(env.MAX_PUBLIC_PACKS_DEVICE_DAY??3),
    ipDay:Number(env.MAX_PUBLIC_PACKS_IP_DAY??10),
    totalDay:Number(env.MAX_PUBLIC_PACKS_DAY??25),
    bytesDay:Number(env.MAX_PUBLIC_BYTES_DAY??268435456)
  };
  if(Object.values(vals).some(n=>!Number.isSafeInteger(n)||n<=0))throw Object.assign(new Error('invalid_service_limits'),{status:503});
  return vals;
}
// HMAC + UTC day: no plaintext IPs in D1; keys cannot be correlated across days.
// Reuse the existing server-only secret as key material with a distinct purpose.
export async function dailyNetworkHash(req,env,now) {
  if(typeof env.PUBLISH_KEY!=='string'||env.PUBLISH_KEY.length<16)throw Object.assign(new Error('publishing_disabled'),{status:503});
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',enc.encode(env.PUBLISH_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const bytes=new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode('imagehero-abuse-v1:'+dayStart(now)+':'+networkPrefix(req))));
  return Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
}
export async function checkRate(env,binding,key) {
  const limiter=env[binding];
  // Legacy/test environments with public enrollment disabled keep working.
  // Never silently enable anonymous publishing without the edge protection.
  if(!limiter){if(publicEnabled(env))throw Object.assign(new Error('rate_limit_unavailable'),{status:503});return;}
  if(!(await limiter.limit({key})).success)throw Object.assign(new Error('rate_limited'),{status:429,retryAfter:60});
}
export async function guardRequest(req,env,path) {
  const ip=networkPrefix(req);
  if(req.method==='GET'||req.method==='HEAD')return checkRate(env,'READ_LIMIT','ip:'+ip);
  // Limit invalid and unauthenticated requests before JSON parsing or database access.
  await checkRate(env,'WRITE_LIMIT','ip:'+ip);
  if(path==='/api/sync/device/auto'||path==='/api/sync/device'&&req.method==='POST')await checkRate(env,'ENROLL_LIMIT','ip:'+ip);
}
