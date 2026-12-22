'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {Manager}=require('../src/manager'),{Store}=require('../src/store');
const {reconnectDelay,protectRetiredClient,RecoveryLedger}=require('../src/reliability');
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
class Java extends EventEmitter{constructor(){super();this._client=new EventEmitter();this.username='Example';}setSettings(){}setControlState(){}quit(){this.emit('end','end');}}
class Bedrock extends EventEmitter{constructor(){super();this.username='Example';}queue(){}close(){this._closed=true;this.emit('close');this.removeAllListeners();}}
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'donut35-'));const store=new Store(dir),d=store.read();d.accounts=[{id:A,name:'A',email:'a@example.invalid',edition:'java',vpnSlot:1,reconnectLimit:3},{id:B,name:'B',email:'b@example.invalid',edition:'bedrock',vpnSlot:1,reconnectLimit:3}];store.write(d);const ledger=new RecoveryLedger(dir),bots=[],timers=[];const make=()=>new Manager(store,{recoveryLedger:ledger,createBot:()=>{const c=new Java();bots.push(c);return c;},createBedrock:()=>{const c=new Bedrock();bots.push(c);return c;},schedule:(fn,ms)=>{const task={fn,ms};timers.push(task);return task;},cancel:t=>{t.cancelled=true;}});const m=make();t.after(()=>{m.stopAll();fs.rmSync(dir,{recursive:true,force:true});});return {m,make,bots,timers,ledger,store};}
const err=code=>Object.assign(Error(code),{code});
test('Java reset and nested DNS error during retry retain recovery intent',t=>{const {m,bots,timers,ledger}=fixture(t);m.start(A);bots[0].emit('spawn');bots[0].emit('error',err('ECONNRESET'));assert.equal(m.sessions.get(A).status,'RECONNECT_WAIT');assert.equal(ledger.pending()[A].attempt,0);timers[0].fn();assert.equal(ledger.pending()[A].attempt,1);bots[1].emit('error',new Error('fetch failed',{cause:err('EAI_AGAIN')}));assert.equal(timers[1].ms,10000);timers[1].fn();bots[2].emit('spawn');assert.equal(m.sessions.get(A).status,'ONLINE');assert.equal(ledger.pending()[A].failures,0);});
test('checksum failure retires only the failed Bedrock session, late error after close cannot crash the worker',t=>{const {m,bots,timers}=fixture(t);m.start(A);m.start(B);bots[0].emit('spawn');bots[1].emit('spawn');bots[1].emit('error',Error('Checksum mismatch abc != def'));assert.equal(bots[1]._closed,true);assert.doesNotThrow(()=>bots[1].emit('error',Error('late native callback')));assert.equal(m.sessions.get(A).status,'ONLINE');assert.equal(m.sessions.get(B).status,'RECONNECT_WAIT');timers[0].fn();bots[2].emit('spawn');assert.equal(m.sessions.get(B).status,'ONLINE');});
test('active client errors are not swallowed by retired client protection',()=>{const c=new EventEmitter();let retired=false;protectRetiredClient(c,()=>retired);assert.throws(()=>c.emit('error',Error('active')),/active/);retired=true;assert.doesNotThrow(()=>c.emit('error',Error('late')));});
test('startup network exception keeps retrying on both editions without deleting profiles',t=>{const {m,bots,timers,store}=fixture(t);const java=m.createBot,bed=m.createBedrock;let j=0,b=0;m.createBot=o=>{if(j++<2)throw err('ETIMEDOUT');return java(o);};m.createBedrock=o=>{if(b++<1)throw Error('socket hang up');return bed(o);};m.update(A,{reconnectLimit:-1});m.update(B,{reconnectLimit:-1});m.start(A);m.start(B);assert.equal(m.sessions.get(A).status,'RECONNECT_WAIT');assert.equal(m.sessions.get(B).status,'RECONNECT_WAIT');timers[0].fn();timers[1].fn();assert.equal(m.sessions.get(A).status,'RECONNECT_WAIT');assert.equal(m.sessions.get(B).status,'CONNECTING');timers[2].fn();assert.equal(m.sessions.get(A).status,'CONNECTING');for(const c of bots)c.emit('spawn');assert.equal(m.sessions.get(A).status,'ONLINE');assert.equal(m.sessions.get(B).status,'ONLINE');assert.equal(store.read().accounts.length,2);});
test('unknown local client errors after an established connection retry with cooldown on both editions until spawn',t=>{const {m,bots,timers,ledger}=fixture(t);for(const id of [A,B])m.update(id,{reconnectLimit:-1});m.start(A);m.start(B);bots[0].emit('spawn');bots[1].emit('spawn');bots[0].emit('error',Error('Unexpected client processing failure'));bots[1].emit('error',Error('Unexpected local processing failure'));for(const id of [A,B])assert.equal(m.sessions.get(id).status,'RECONNECT_WAIT');assert.equal(timers[0].ms,5000);assert.equal(timers[1].ms,5000);timers[0].fn();timers[1].fn();bots[2].emit('error',Error('Unexpected client processing failure'));assert.equal(m.sessions.get(A).status,'RECONNECT_WAIT');assert.equal(timers[2].ms,10000);timers[2].fn();bots[4].emit('spawn');bots[3].emit('spawn');assert.equal(m.sessions.get(A).status,'ONLINE');assert.equal(m.sessions.get(B).status,'ONLINE');assert.equal(ledger.pending()[B].failures,0);assert.equal(ledger.pending()[A].failures,0);});
test('temporary selected tunnel outage pauses reconnect without consuming attempts and resumes on the same approved route',t=>{const {m,bots,timers,ledger}=fixture(t);m.update(B,{reconnectLimit:-1});let down=false;m.vpnGuard=()=>{if(down)throw Object.assign(Error('Selected VPN tunnel is down.'),{code:'VPN_ROUTE_TEMPORARY'});};m.start(B);bots[0].emit('spawn');down=true;m.pauseForRoute(B);assert.equal(bots[0]._closed,true);assert.equal(m.sessions.get(B).status,'RECONNECT_WAIT');assert.equal(ledger.pending()[B].attempt,0);m.pauseForRoute(B);assert.equal(timers.length,1);timers[0].fn();assert.equal(timers[1].ms,10000);assert.equal(bots.length,1);assert.equal(ledger.pending()[B].attempt,0);down=false;timers[1].fn();assert.equal(bots.length,2);bots[1].emit('spawn');assert.equal(m.sessions.get(B).status,'ONLINE');assert.equal(ledger.pending()[B].failures,0);});
test('temporary route wait can be cancelled by Stop and must not reconnect on an invalid route',t=>{const {m,bots,timers,ledger}=fixture(t);let fault=null;m.vpnGuard=()=>{if(fault)throw fault;};m.start(A);bots[0].emit('spawn');fault=Object.assign(Error('VPN down'),{code:'VPN_ROUTE_TEMPORARY'});m.pauseForRoute(A);timers[0].fn();m.stop(A);timers[1].fn();assert.equal(bots.length,1);assert.deepEqual(ledger.pending(),{});fault=null;m.start(A);bots[1].emit('spawn');m.pauseForRoute(A);fault=Error('Only approved endpoint');timers[2].fn();assert.equal(bots.length,2);assert.equal(m.sessions.has(A),false);assert.deepEqual(ledger.pending(),{});});
test('recorded recovery waits through temporary missing tunnel after worker restart',t=>{const {make,store,bots,timers,ledger}=fixture(t);const d=store.read();ledger.set(d.accounts[0],d.settings.java,0);const next=make();let down=true;next.vpnGuard=()=>{if(down)throw Object.assign(Error('No usable VPN route.'),{code:'VPN_ROUTE_TEMPORARY'});};next.restoreRetries();assert.equal(next.sessions.get(A).status,'RECONNECT_WAIT');assert.equal(bots.length,0);timers[0].fn();assert.equal(ledger.pending()[A].attempt,0);down=false;timers[1].fn();assert.equal(bots.length,1);bots[0].emit('spawn');assert.equal(next.sessions.get(A).status,'ONLINE');next.stopAll();});
test('a pending reconnect does not dial a changed endpoint',t=>{const {m,bots,timers,store,ledger}=fixture(t);m.start(A);bots[0].emit('spawn');bots[0].emit('error',err('ECONNRESET'));const d=store.read();d.settings.java.port++;store.write(d);timers[0].fn();assert.equal(bots.length,1);assert.deepEqual(ledger.pending(),{});});
test('corrupt retry journal cancels pending timer without creating another connection',t=>{const {m,bots,timers,ledger}=fixture(t);m.start(A);bots[0].emit('spawn');bots[0].emit('error',err('ECONNRESET'));fs.writeFileSync(ledger.file,'{');timers[0].fn();assert.equal(bots.length,1);assert.equal(m.sessions.has(A),false);fs.writeFileSync(ledger.file,'{}');});

test('production delays reach 30s and do not expire',()=>{
 assert.deepEqual([0,1,2,3,4,5,6,122,5000].map(reconnectDelay),[5000,10000,15000,20000,25000,30000,30000,30000,30000]);
});
for (const id of [A,B]) {
 const edition=id===A?'Java':'Bedrock';
 test(edition+' keeps a single retry chain past one hour and resets after spawn',t=>{
  const {m,bots,timers,store,ledger}=fixture(t);
  const d=store.read();d.settings.autoReconnect=false;
  for(const a of d.accounts)a.reconnectLimit=0;
  store.write(d);m.start(id);
  const reasons=['End of stream','You are already online','An internal server connection error occurred.',
   'Unknown message','Access denied','Internal Exception: io.netty.handler.timeout.ReadTimeoutException',
   'proxy request-join-cache login','Maintenance','Outdated client'];
  let elapsed=0;
  for(let i=0;i<130;i++){
   const c=bots[i],reason=reasons[i%reasons.length];
   if(id===A){c.emit('kicked',reason);c.emit('end','socketClosed');c.emit('kicked','late denial');}
   else{c.emit('kick',{message:reason,reason:i});c.emit('close');}
   assert.equal(timers.length,i+1);
   const delay=[5000,10000,15000,20000,25000][i]??30000;
   assert.equal(timers[i].ms,delay);
   assert.equal(ledger.pending()[id].attempt,i);
   elapsed+=delay;
   timers[i].fn();timers[i].fn();
   assert.equal(bots.length,i+2);
  }
  assert.equal(elapsed,3825000);
  bots.at(-1).emit('spawn');bots.at(-1).emit(id===A?'end':'close');
  assert.equal(timers.at(-1).ms,5000);
  m.stop(id);timers.at(-1).fn();
  assert.equal(bots.length,131);assert.deepEqual(ledger.pending(),{});
 });
 test(edition+' retries login closure, unknown errors and rejected authentication using the same profile',t=>{
  const {m,bots,timers}=fixture(t);m.start(id);
  const failures=[err('CERT_HAS_EXPIRED'),Error('401 Unauthorized'),Error('unknown protocol error'),Error('fetch failed',{cause:err('EAI_AGAIN')})];
  bots[0].emit(id===A?'end':'close');timers[0].fn();
  for(const e of failures){bots.at(-1).emit('error',e);assert.equal(m.sessions.get(id).status,'RECONNECT_WAIT');timers.at(-1).fn();}
  assert.equal(bots.length,6);assert.equal(m.sessions.get(id).attempt,5);
 });
 test(edition+' reconnects a stalled login or a silent connection without sending chat',t=>{
  const {m,bots,timers}=fixture(t);
  let now=0;m.now=()=>now;m.start(id);
  const check=()=>require('../src/session-health').inspect(m,m.sessions.get(id));
  now=90001;check();assert.equal(timers[0].ms,5000);
  timers[0].fn();bots[1].emit('spawn');now+=89000;
  (id===A?bots[1]._client:bots[1]).emit('packet',{},{name:'keep_alive'});
  now+=2000;check();assert.equal(m.sessions.get(id).status,'ONLINE');
  now+=90000;check();assert.equal(timers[1].ms,5000);
  assert.equal(m.stat(id).commands,0);
 });
}
test('service exit keeps started profiles, manual Stop removes only the chosen profile',t=>{
 const {m,make,bots,ledger}=fixture(t);m.start(A);m.start(B);bots[0].emit('spawn');bots[1].emit('spawn');
 m.stop(A);m.shutdown();assert.deepEqual(Object.keys(ledger.pending()),[B]);
 const next=make();next.restoreRetries();next.restoreRetries();
 assert.equal(next.sessions.size,1);assert.equal(next.sessions.get(B).status,'CONNECTING');
 assert.equal(bots.length,3);next.stopAll();assert.deepEqual(ledger.pending(),{});
});
test('restart waits for the remaining delay and preserves backoff across crashes',t=>{
 const {m,make,bots,timers,ledger}=fixture(t);m.now=()=>1000;m.start(A);
 bots[0].emit('end','unknown');m.shutdown();const next=make();next.now=()=>3000;next.restoreRetries();
 assert.equal(timers[1].ms,3000);timers[1].fn();bots[1].emit('end');
 assert.equal(timers[2].ms,10000);
 ledger.requestStop(A);timers[2].fn();assert.equal(next.sessions.size,0);assert.equal(bots.length,2);
 next.stopAll();
});
test('offline Stop and endpoint changes cancel recorded starts at boot',t=>{
 const {m,make,store,bots,ledger}=fixture(t);m.start(A);m.start(B);m.shutdown();
 ledger.requestStop(A);const d=store.read();d.settings.bedrock.port++;store.write(d);
 const next=make();next.restoreRetries();assert.equal(next.sessions.size,0);assert.equal(bots.length,2);
 assert.deepEqual(ledger.pending(),{});next.start(A);assert.equal(bots.length,3);next.stopAll();
});
test('route loss while logging in pauses the client until the selected route works',t=>{
 const {m,bots,timers}=fixture(t);m.start(A);let down=true;
 m.vpnGuard=()=>{if(down)throw Object.assign(Error('route down'),{code:'VPN_ROUTE_TEMPORARY'});};
 m.pauseForRoute(A);timers[0].fn();assert.equal(bots.length,1);
 down=false;timers[1].fn();assert.equal(bots.length,2);
});
test('late error and kick do not cancel or schedule duplicate retries',t=>{
 const {m,bots,timers}=fixture(t);m.start(A);bots[0].emit('error',err('ECONNRESET'));
 bots[0].emit('kicked','another reason');bots[0].emit('end','end');assert.equal(timers.length,1);
 timers[0].fn();bots[0].emit('kicked','late');assert.equal(m.sessions.get(A).status,'CONNECTING');
});
test('constructor failure, failed play status and packet violations use the same backoff',t=>{
 const {m,bots,timers}=fixture(t);const create=m.createBedrock;
 m.createBedrock=()=>{throw Error('unexpected');};m.start(B);m.createBedrock=create;
 timers[0].fn();bots[0].emit('play_status',{status:'failed_client'});timers[1].fn();
 bots[1].emit('packet_violation_warning',{});assert.deepEqual(timers.map(t=>t.ms),[5000,10000,15000]);
});
