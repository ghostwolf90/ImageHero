import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../../gchat-stickers/'+name,import.meta.url),'utf8');
const key = 'gcsTermsAcceptance';
function harness({heldRead=false}={}) {
  const listeners = new Set(), warnings = [], nodes = [], messages = [];
  let value, pendingGet, response = {ok:true,data:[]}, reloads=0;
  function el(tag) {
    return {tag,dataset:{},style:{},children:[],append(...items){this.children.push(...items);},
      attachShadow(){this.shadow=el('shadow');return this.shadow;},
      addEventListener(name,fn){this[name]=fn;},
      remove(){const i=nodes.indexOf(this);if(i>=0)nodes.splice(i,1);}};
  }
  const document = {
    documentElement:{append(node){nodes.push(node);}},
    querySelector(selector){return selector==='[data-gcs-reload-notice]'?nodes.find(n=>Object.hasOwn(n.dataset,'gcsReloadNotice')):null;},
    createElement:el
  };
  const chrome={
    runtime:{id:'test-extension',sendMessage(msg,done){messages.push(msg);if(done)done(response);else return Promise.resolve(response);}},
    storage:{local:{get(k,done){const captured={[k]:value};if(heldRead)pendingGet=()=>done(captured);else done(captured);}},
      onChanged:{addListener(fn){listeners.add(fn);},removeListener(fn){listeners.delete(fn);}}}
  };
  const ctx=vm.createContext({chrome,document,location:{reload(){reloads++;}},AbortController,
    setInterval:()=>1,clearInterval(){},GcsI18n:{t:key=>key},GcsPackCore:{},
    console:{warn(...args){warnings.push(args);}}});
  vm.runInContext(read('terms-policy.js'),ctx);
  vm.runInContext(read('pack-sync-client.js'),ctx);
  const terms=ctx.GcsTerms;
  const accepted=(version=terms.version)=>({version,acceptedAt:'2026-12-25T00:00:00Z'});
  function emit(next){const previous=value;value=next;for(const fn of [...listeners])fn({[key]:{oldValue:previous,newValue:next}},'local');}
  return {ctx,terms,accepted,emit,listeners,warnings,nodes,messages,setValue:v=>{value=v;},setResponse:r=>{response=r;},release:()=>pendingGet(),reloads:()=>reloads};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('consent denial from background stops stale page, does not warn, and never refreshes automatically',async()=>{
  const h=harness(),life=h.terms.createPageLifecycle();
  h.setValue(h.accepted());
  assert.equal(await h.terms.waitForConsent(life),true);
  h.ctx.GcsSyncClient.bindLifecycle(life);
  h.setResponse({ok:false,error:'consent_required'});
  await assert.rejects(h.ctx.GcsSyncClient.call('collection-list'),/consent_required/);
  assert.equal(life.signal.aborted,true);
  assert.equal(h.warnings.length,0);
  assert.equal(h.listeners.size,0);
  assert.equal(h.nodes.length,1);
  assert.equal(h.nodes[0].shadow.children[0].textContent,'consent_reload_notice');
  assert.equal(h.reloads(),0);
  await assert.rejects(h.ctx.GcsSyncClient.call('collection-list'),/extension_disabled/);
  assert.equal(h.messages.length,1);
  h.nodes[0].shadow.children[0].click();
  assert.equal(h.reloads(),1);
});

test('revoking or changing accepted terms in another tab stops previously activated UI',async()=>{
  const h=harness(),life=h.terms.createPageLifecycle();
  h.setValue(h.accepted());
  assert.equal(await h.terms.waitForConsent(life),true);
  h.emit(h.accepted());
  assert.equal(life.check(),true);
  h.emit(h.accepted('9.9'));
  assert.equal(life.check(),false);
  assert.equal(h.warnings.length,0);
  assert.equal(h.listeners.size,0);
});

test('outdated acceptance waits for explicit agreement and stale storage snapshot cannot activate',async()=>{
  const h=harness({heldRead:true}),life=h.terms.createPageLifecycle();
  h.setValue(h.accepted());
  let resolved=false;
  const waiting=h.terms.waitForConsent(life).then(v=>{resolved=v;return v;});
  h.emit(h.accepted('1.5'));
  h.release();
  await tick();
  assert.equal(resolved,false);
  assert.equal(h.nodes.length,1);
  h.emit(h.accepted());
  assert.equal(await waiting,true);
  assert.equal(h.nodes.length,0);
  assert.equal(life.check(),true);
  h.emit(undefined);
  assert.equal(life.check(),false);
});

test('callback RPC consent denial stops without warning; unexpected failures remain logged',async()=>{
  const h=harness(),life=h.terms.createPageLifecycle();
  life.failure(new Error('unexpected_failure'));
  assert.equal(h.warnings.length,1);
  const result=await life.call(done=>done({ok:false,error:'consent_required'}));
  assert.equal(result.error,'consent_required');
  assert.equal(life.check(),false);
  assert.equal(h.warnings.length,1);
  assert.equal(h.nodes.length,1);
});
