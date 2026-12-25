// Used by the local operator CLI only. Retry transient transport and
// edge-throttling errors without retrying permanent application quota failures.
export async function retryPublication(request,{sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),log=()=>{},maxAttempts=6}={}){
  for(let attempt=1;;attempt++){
    try{return await request();}
    catch(error){
      const temporary=!error.status||[408,500,502,503,504].includes(error.status)||
        (error.status===429&&error.message==='rate_limited')||
        (error.status===409&&['asset_unavailable','incomplete_pack'].includes(error.message));
      if(!temporary||attempt>=maxAttempts)throw error;
      const delay=Math.max(Math.min(300000,1000*2**(attempt-1)),Math.min(3600000,(error.retryAfter||0)*1000),error.message==='rate_limited'?60000:0);
      log(error,delay,attempt);
      await sleep(delay);
    }
  }
}
