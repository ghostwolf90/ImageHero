import test from 'node:test';
import assert from 'node:assert/strict';
import { retryPublication } from '../src/publish-retry.mjs';
const error=(message,status,retryAfter=0)=>Object.assign(new Error(message),{status,retryAfter});
test('batch retry respects edge Retry-After and avoids repeating permanent quota failures',async()=>{
  let attempts=0;const delays=[];
  const result=await retryPublication(async()=>{
    attempts++;
    if(attempts===1)throw error('rate_limited',429,75);
    if(attempts===2)throw new Error('network unavailable');
    return 'published';
  },{sleep:async ms=>delays.push(ms)});
  assert.equal(result,'published');
  assert.equal(attempts,3);
  assert.deepEqual(delays,[75000,2000]);
  let permanent=0;
  await assert.rejects(retryPublication(async()=>{permanent++;throw error('service_quota_reached',429);},{sleep:async()=>{}}),/service_quota_reached/);
  assert.equal(permanent,1);
});
test('batch retry is bounded when network remains unavailable',async()=>{
  let attempts=0;
  await assert.rejects(retryPublication(async()=>{attempts++;throw new Error('offline');},{sleep:async()=>{},maxAttempts:3}),/offline/);
  assert.equal(attempts,3);
});
