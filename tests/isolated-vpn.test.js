'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{once,EventEmitter}=require('node:events');
const {Store}=require('../src/store'),{worker,guard}=require('../src/vpn-worker'),{VpnController,rpc}=require('../src/vpn-controller');
const approved={java:{host:'192.0.2.10',port:25565},bedrock:{host:'192.0.2.10',port:19132}};
const settings={java:{...approved.java,version:'1.21.11'},bedrock:{...approved.bedrock,version:'1.26.60'},autoReconnect:true};
const id=i=>`${String(i).padStart(8,'0')}-1111-4111-8111-111111111111`;
const routeDeps={interfaces:()=>({tun0:[{address:'10.8.0.2',internal:false}]}),run:()=>JSON.stringify([{dev:'tun0'}])};
class FakeJava extends EventEmitter{constructor(o){super();this.options=o;this._client=new EventEmitter();this.username='JavaTest';}setSettings(){}setControlState(){}quit(){this.emit('end','end');}}
class FakeBedrock extends EventEmitter{constructor(o){super();this.options=o;this.username='Bedrock Test';this.packets=[];}queue(n,p){this.packets.push([n,p]);}close(){this._closed=true;this.emit('close');}}
async function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'isolated-vpn-')),store=new Store(dir);const d=store.read();d.settings=settings;d.accounts=Array.from({length:7},(_,i)=>({id:id(i+1),name:'Test '+(i+1),email:`x${i}@example.invalid`,edition:i===1?'bedrock':'java',...(i===0?{vpnSlot:1}:i===1?{vpnSlot:2}:{})}));store.write(d);const created=[],workers=[];for(const slot of [1,2]){const w=worker({slot,base:dir,approved,managerDeps:{routeDeps,createBot:o=>{const b=new FakeJava(o);created.push({slot,bot:b});return b;},createBedrock:o=>{const b=new FakeBedrock(o);created.push({slot,bot:b});return b;}}});workers.push(w);w.server.listen(path.join(dir,'vpn-workers',String(slot),'rpc.sock'));await once(w.server,'listening');}t.after(async()=>{for(const w of workers){w.m.stopAll();await new Promise(r=>w.server.close(r));}fs.rmSync(dir,{recursive:true,force:true});});return {controller:new VpnController(store,{isInactive:s=>s>=3}),store,created,workers};}
test('actual Unix RPC dispatches Java and Bedrock to separate selected workers',async t=>{const {controller:c,created,store}=await fixture(t);await c.start(id(1));await c.start(id(2));assert.deepEqual(created.map(x=>x.slot),[1,2]);assert.equal(created[0].bot.options.host,approved.java.host);assert.equal(created[1].bot.options.port,19132);created[0].bot.emit('spawn');created[1].bot.emit('spawn');const snap=await c.snapshot();assert.equal(snap.accounts[0].status,'ONLINE');assert.equal(snap.accounts[1].status,'ONLINE');assert.equal(snap.accounts[1].player,'Bedrock Test');assert.equal(store.read().accounts[1].player,'Bedrock Test');await assert.rejects(c.update(id(1),{vpnSlot:2}),/Stop the bot/);await c.stopAll();});
test('unassigned accounts, unavailable worker and sixth slot assignment are blocked',async t=>{const {controller:c,created}=await fixture(t);await assert.rejects(c.start(id(3)),/Select and save/);await c.update(id(3),{vpnSlot:3});await assert.rejects(c.start(id(3)),/not available/);await c.update(id(3),{vpnSlot:1});for(const i of [4,5,6])await c.update(id(i),{vpnSlot:1});await assert.rejects(c.update(id(7),{vpnSlot:1}),/full/);assert.equal(created.length,0);});
test('guard denies wrong slot, missing tunnel, non-approved target and wrong outgoing route',()=>{const a={vpnSlot:2,edition:'java'};assert.equal(guard(2,a,settings.java,approved,routeDeps),true);assert.throws(()=>guard(1,a,settings.java,approved,routeDeps),/Incorrect/);assert.throws(()=>guard(2,a,{...settings.java,host:'donutsmp.net'},approved,routeDeps),/approved/);assert.throws(()=>guard(2,a,settings.java,approved,{...routeDeps,interfaces:()=>({})}),/down/);assert.throws(()=>guard(2,a,settings.java,approved,{...routeDeps,run:()=>JSON.stringify([{dev:'eth0'}])}),/route/);assert.throws(()=>guard(2,{...a,proxy:{}},settings.java,approved,routeDeps),/SOCKS5/);});
test('worker only reads assigned profiles and central database handles updates',async t=>{const {controller:c,store,workers}=await fixture(t);assert.throws(()=>workers[0].invoke('start',{id:id(2)}),/Profile not found/);await c.update(id(1),{name:'Renamed'});assert.equal(workers[0].m.account(id(1)).name,'Renamed');assert.equal(store.read().accounts[0].name,'Renamed');});

test('domain worker checks every pinned IPv4 and keeps the original Java handshake hostname',()=>{const {javaOptions}=require('../src/vpn-worker');const host='mc.example.net',addresses=['8.8.4.4','8.8.8.8'],cfg={java:{host,port:25565,addresses}},target={host,port:25565,version:'1.21.11'},a={vpnSlot:1,edition:'java'},seen=[];assert.equal(guard(1,a,target,cfg,{...routeDeps,run:args=>{seen.push(args.at(-1));return JSON.stringify([{dev:'tun0'}]);}}),true);assert.deepEqual(seen,addresses);assert.throws(()=>guard(1,a,target,cfg,{...routeDeps,run:args=>JSON.stringify([{dev:args.at(-1)===addresses[1]?'eth0':'tun0'}])}),/route/);assert.deepEqual(javaOptions(target,cfg.java),{...target,host:addresses[0],fakeHost:host});assert.throws(()=>javaOptions(target,{host,port:25565}),/No pinned/);});

test('namespace proof permits only the root-owned identity for the selected slot',()=>{
 const {verifyNamespace}=require('../src/vpn-worker');
 const make=(value='4:123',uid=0,mode=0o100644)=>({statSync:(p,opts)=>{
  if(p==='/proc/self/ns/net'){assert.equal(opts.bigint,true);return {dev:4n,ino:123n};}
  assert.equal(p,'/run/dmvpn-worker-check/1');return {uid,mode,isFile:()=>true};
 },readFileSync:()=>value+'\n'});
 assert.equal(verifyNamespace(1,make()),true);
 assert.throws(()=>verifyNamespace(1,make('4:456')),/does not match/);
 assert.throws(()=>verifyNamespace(1,make('4:123',1000)),/Invalid namespace/);
 assert.throws(()=>verifyNamespace(1,make('4:123',0,0o100666)),/Invalid namespace/);
});

test('simultaneous Bedrock settings forms across two actual worker RPC sockets remain account-scoped',async t=>{const {controller:c,store,created,workers}=await fixture(t);const data=store.read();data.accounts[0].edition='bedrock';store.write(data);await c.start(id(1));await c.start(id(2));const [a,b]=created.map(x=>x.bot);a.emit('spawn');b.emit('spawn');await c.send(id(1),'/settings');await c.send(id(2),'/settings');assert.equal(a.packets.at(-1)[1].command,'/settings');assert.equal(b.packets.at(-1)[1].command,'/settings');for(const [bot,title] of [[a,'Settings A'],[b,'Settings B']])bot.emit('modal_form_request',{form_id:7,data:JSON.stringify({type:'form',title,buttons:[{text:'Toggle'}]})});const snap=await c.snapshot();const [one,two]=snap.accounts;assert.equal(one.gameMenu.title,'Settings A');assert.equal(two.gameMenu.title,'Settings B');assert.notEqual(one.gameMenu.token,two.gameMenu.token);await assert.rejects(c.gameMenu(id(2),{token:one.gameMenu.token,action:'click',index:0}),/changed/);await c.gameMenu(id(2),{token:two.gameMenu.token,action:'click',index:0});assert.equal(b.packets.at(-1)[0],'modal_form_response');assert.equal(a.packets.at(-1)[0],'command_request');assert.equal((await c.snapshot()).accounts[0].gameMenu.title,'Settings A');assert.equal((await c.snapshot()).accounts[1].gameMenu,null);});
test('stale snapshot from an old slot cannot override current account menu or identity',async t=>{const {controller:c,store}=await fixture(t);const a=c.local.snapshot().accounts[0];const stale={...a,vpnSlot:2,player:'WrongPlayer',status:'ONLINE',gameMenu:{token:'stale'}};const current={...a,vpnSlot:1,player:'CorrectPlayer',status:'ONLINE',gameMenu:{token:'current'}};const state=accounts=>({accounts,events:[],ready:{java:true,bedrock:true},versions:[],journalHealthy:true});c.collect=async()=>[state([current]),state([stale]),null,null,null];const snap=await c.snapshot();assert.equal(snap.accounts[0].gameMenu.token,'current');assert.equal(snap.accounts[0].player,'CorrectPlayer');});
test('worker applies saved home recovery and live sneak to the assigned Bedrock account only',async t=>{const {controller:c,created,workers,store}=await fixture(t);await c.update(id(2),{bedrockInput:true,sneak:true});await c.start(id(2));const bot=created[0].bot;bot.emit('spawn');const session=workers[1].m.sessions.get(id(2));assert.equal(session.inputController.state.sneak,true);assert.equal(workers[1].m.stat(id(2)).recoveryStatus,'Disabled');await c.update(id(2),{homeCommand:'/home 3',sneak:false});assert.equal(session.inputController.state.sneak,false);assert.match(workers[1].m.stat(id(2)).recoveryStatus,/Scheduled/);assert.equal(store.read().accounts[1].homeCommand,'/home 3');assert.ok(session.homeTimer);await assert.rejects(c.update(id(2),{bedrockInput:false}),/Stop the bot/);await c.update(id(2),{homeCommand:''});assert.equal(session.homeTimer,null);assert.equal(workers[1].m.stat(id(2)).recoveryStatus,'Disabled');});
test('worker route monitor never connects outside the selected tunnel',async t=>{const {workers,created,controller:c}=await fixture(t);await c.start(id(1));created[0].bot.emit('spawn');const w=workers[0],orig=routeDeps.interfaces;try{routeDeps.interfaces=()=>({});w.checkRoutes();assert.equal(w.m.sessions.get(id(1)).status,'RECONNECT_WAIT');w.checkRoutes();assert.equal(w.m.sessions.get(id(1)).status,'RECONNECT_WAIT');routeDeps.interfaces=orig;const run=routeDeps.run;try{routeDeps.run=()=>JSON.stringify([{dev:'eth0'}]);w.checkRoutes();assert.equal(w.m.sessions.get(id(1)).status,'RECONNECT_WAIT');assert.equal(created.length,1);}finally{routeDeps.run=run;}}finally{routeDeps.interfaces=orig;}});
test('a saved session remains stoppable when its worker is down',async t=>{
 const {RecoveryLedger}=require('../src/reliability');
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'dm-absent-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const store=new Store(base);
 const a={id:id(1),vpnSlot:1,name:'Example',edition:'java',email:'test@example.invalid'};
 store.write({accounts:[a],settings});
 const ledger=new RecoveryLedger(path.join(base,'vpn-workers','1'));
 fs.mkdirSync(ledger.dir,{recursive:true});ledger.set(a,settings.java,0,0,null,{runOnlineMs:3600000,onlineMs:3600000,firstStartedAt:1});
 const c=new VpnController(store,{call:async()=>{throw Error('worker is offline');},isInactive:()=>true});
 assert.equal((await c.snapshot()).accounts[0].status,'WORKER_UNAVAILABLE');
 assert.equal((await c.snapshot()).accounts[0].stats.runOnlineMs,3600000);
 await c.stop(a.id);assert.ok(ledger.stopped(a.id));
 assert.equal((await c.snapshot()).accounts[0].status,'STOPPED');
 const w=worker({slot:1,base,approved,managerDeps:{routeDeps}});
 w.m.restoreRetries();assert.equal(w.m.sessions.size,0);
});
test('display cache shares identical addresses but cannot authorize a connection',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'dm-readiness-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const store=new Store(base);store.write({accounts:[{id:id(1),name:'Test',email:'test@example.invalid',edition:'java',vpnSlot:1}],settings});
 let lookups=0,dev='tun0';
 const w=worker({slot:1,base,approved,managerDeps:{routeDeps:{...routeDeps,run(){lookups++;return JSON.stringify([{dev}]);}}}});
 assert.equal(w.invoke('state').ready.java,true);assert.equal(w.invoke('state').ready.bedrock,true);assert.equal(lookups,1);
 dev='eth0';assert.throws(()=>w.invoke('start',{id:id(1)}),/route/);assert.equal(lookups,2);assert.equal(w.m.sessions.size,0);
});
