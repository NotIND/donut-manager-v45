'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events');
const B=require('../src/bedrock'),{Manager}=require('../src/manager'),{Store}=require('../src/store');
const J='11111111-1111-4111-8111-111111111111',BID='22222222-2222-4222-8222-222222222222';
class FakeBedrock extends EventEmitter{constructor(o){super();this.options=o;this.username='Example Tag';this.profile={name:this.username,xuid:'1234'};this.entityId=1n;this.packets=[];this._closed=false;}queue(name,p){if(this._closed)throw Error('closed');this.packets.push([name,p]);}close(){if(this._closed)return;this._closed=true;this.emit('close');} }
class FakeJava extends EventEmitter{constructor(o){super();this.options=o;this._client=new EventEmitter();this.username='JavaExample';}setSettings(){}setControlState(){}quit(){this.emit('end','end');}}
function fixture(t,deps={}){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'donut-bedrock-'));const store=new Store(dir);const data=store.read();data.accounts=[{id:J,name:'Java',email:'test@example.invalid',edition:'java'},{id:BID,name:'Bedrock',email:'test@example.invalid',edition:'bedrock'}];data.settings.bedrock={host:'bedrock.example.invalid',port:19133,version:'1.26.60'};store.write(data);const bots=[],java=[],timers=[];const manager=new Manager(store,{createBedrock:o=>{const c=new FakeBedrock(o);bots.push(c);return c;},createBot:o=>{const c=new FakeJava(o);java.push(c);return c;},authenticateBedrock:async()=>({authenticated:true,profile:{name:'Example Tag'}}),schedule:(fn,ms)=>{const obj={fn,ms,cancelled:false};timers.push(obj);return obj;},cancel:obj=>obj.cancelled=true,delay:()=>3000,...deps});t.after(()=>{manager.stopAll();fs.rmSync(dir,{recursive:true,force:true});});return{manager,store,bots,java,timers};}
test('legacy Java database migrates without dropping accounts; settings retain separate destinations',t=>{const {manager:m,store}=fixture(t);let d=store.read();delete d.settings.bedrock;store.write(d);assert.equal(store.read().settings.bedrock.port,19132);assert.equal(store.read().accounts.length,2);m.settings({java:{host:'java.example.invalid',port:25565,version:'1.21.11'},autoReconnect:true,bedrock:{host:'bedrock.example.invalid',port:19133,version:'1.26.60'}});m.settings({java:{host:'java2.example.invalid',port:25565,version:''},autoReconnect:true});assert.equal(store.read().settings.bedrock.port,19133);});
test('both editions can connect independently; Bedrock uses explicit UDP version and configured backend',t=>{const {manager:m,bots,java}=fixture(t);m.start(J);m.start(BID);assert.equal(java.length,1);const b=bots[0];assert.equal(b.options.host,'bedrock.example.invalid');assert.equal(b.options.port,19133);assert.equal(b.options.version,'1.26.60');assert.equal(b.options.raknetBackend,require('../src/bedrock').backend());assert.equal(b.options.skipPing,true);assert.equal(b.options.offline,false);assert.match(b.options.profilesFolder,/bedrock$/);assert.match(java[0].options.profilesFolder,/java$/);assert.equal(m.snapshot().accounts[1].status,'CONNECTING');b.emit('spawn');java[0].emit('spawn');assert.equal(m.snapshot().accounts[0].status,'ONLINE');assert.equal(m.snapshot().accounts[1].status,'ONLINE');assert.equal(m.snapshot().accounts[1].player,'Example Tag');});
test('Bedrock radius initial request and live change serialize with max_radius; received packets are not loaded columns',t=>{const {manager:m,bots}=fixture(t);m.start(BID);const b=bots[0];b.queue('request_chunk_radius',{chunk_radius:12});assert.deepEqual(b.packets[0],['request_chunk_radius',{chunk_radius:12,max_radius:12}]);b.emit('spawn');m.update(BID,{viewDistance:24});assert.deepEqual(b.packets.at(-1),['request_chunk_radius',{chunk_radius:24,max_radius:24}]);b.emit('chunk_radius_update',{chunk_radius:8});b.emit('level_chunk',{});b.emit('level_chunk',{});const a=m.snapshot().accounts[1];assert.equal(a.serverViewDistance,8);assert.equal(a.sentViewDistance,24);assert.equal(a.simulationDistance,null);assert.equal(a.stats.receivedChunks,2);assert.equal(a.stats.loadedChunks,null);});
test('Bedrock slash commands use modern command_request; plain chat uses authored text',t=>{const {manager:m,bots}=fixture(t);m.start(BID);const b=bots[0];assert.throws(()=>m.send(BID,'/home farm'),/not online/);b.emit('spawn');assert.equal(m.send(BID,'/home farm').packet,'command_request');let [n,p]=b.packets.at(-1);assert.equal(n,'command_request');assert.equal(p.command,'/home farm');assert.equal(p.version,'latest');assert.equal(p.origin.type,'player');assert.equal(p.origin.player_entity_id,0n);m.send(BID,'hello');[n,p]=b.packets.at(-1);assert.equal(n,'text');assert.equal(p.category,'authored');assert.equal(p.source_name,'Example Tag');assert.equal(p.message,'hello');assert.equal(p.has_filtered_message,false);b.emit('text',{source_name:'Other',message:'reply'});assert.equal(m.chats.get(BID).at(-1).message,'Other: reply');});
test('Bedrock home command once on spawn, cancelled on stop and never sent to a stale connection',t=>{const {manager:m,bots,timers}=fixture(t);m.update(BID,{homeCommand:'/home farm',homeDelay:5});m.start(BID);bots[0].emit('spawn');bots[0].emit('spawn');assert.equal(timers.length,1);m.stop(BID);assert.equal(timers[0].cancelled,true);assert.equal(bots[0]._closed,true);m.start(BID);bots[1].emit('spawn');timers[0].fn();assert.equal(bots[0].packets.length,1);timers[1].fn();assert.equal(bots[1].packets.at(-1)[1].command,'/home farm');});
test('Bedrock reconnects past legacy cap and on explicit kicks',t=>{const {manager:m,bots,timers}=fixture(t);m.update(BID,{reconnectLimit:1});m.start(BID);bots[0].emit('spawn');bots[0].close();assert.equal(m.snapshot().accounts[1].status,'RECONNECT_WAIT');timers[0].fn();bots[1].emit('spawn');bots[1].close();assert.equal(m.snapshot().accounts[1].status,'RECONNECT_WAIT');assert.equal(timers.length,2);m.stop(BID);m.update(BID,{reconnectLimit:-1});m.start(BID);bots[2].emit('spawn');bots[2].emit('kick',{message:'Maintenance'});assert.equal(m.snapshot().accounts[1].status,'RECONNECT_WAIT');assert.equal(timers.length,3);assert.match(m.snapshot().accounts[1].stats.lastDisconnect,/Maintenance/);});
test('Bedrock auth failure is explicit and retries; late spawn after stop ignored',t=>{const {manager:m,bots,timers}=fixture(t);m.start(BID);bots[0].emit('error',Error('401 Unauthorized'));assert.equal(m.snapshot().accounts[1].status,'RECONNECT_WAIT');assert.match(m.events.find(e=>e.kind==='disconnect').message,/401/);assert.equal(timers.length,1);m.stop(BID);m.start(BID);m.stop(BID);bots[1].emit('spawn');assert.equal(m.snapshot().accounts[1].status,'STOPPED');});
test('Bedrock device-code job saves actual gamertag and never saves token in profile',async t=>{const {manager:m,store}=fixture(t,{authenticateBedrock:async(a,dir,cb)=>{assert.match(dir,/bedrock$/);cb({user_code:'ABCD-1234',expires_in:60});return {authenticated:true,profile:{name:'Real Gamertag'},token:'private-token'};}});m.signIn(BID);await new Promise(setImmediate);assert.equal(m.signInState(BID).status,'SIGNED_IN');assert.equal(store.read().accounts[1].player,'Real Gamertag');assert.doesNotMatch(JSON.stringify(store.read()),/private-token|ABCD-1234/);});
test('Bedrock edition validation, same email in distinct editions, no unsupported proxy/sneak/view controls',async t=>{const {manager:m,bots,store}=fixture(t);assert.throws(()=>m.add({edition:'wrong',name:'X',email:'other@example.invalid'}));assert.throws(()=>m.add({edition:'bedrock',name:'Duplicate',email:'test@example.invalid'}));const id=m.add({edition:'bedrock',name:'New',email:'other@example.invalid'});await new Promise(setImmediate);assert.equal(store.read().accounts.find(a=>a.id===id).edition,'bedrock');assert.throws(()=>m.update(BID,{sneak:true}),/Enable experimental/);assert.throws(()=>m.update(BID,{proxy:{host:'localhost',port:1080}}),/not supported/);m.start(BID);bots[0].emit('spawn');assert.throws(()=>m.playerView(BID),/Java-only/);});
test('Bedrock schema helpers reject unknown versions and extract only real profile name',()=>{assert.throws(()=>B.version('1.99.99'));assert.equal(B.playerName('x@example.invalid'),null);const token='x.'+Buffer.from(JSON.stringify({extraData:{displayName:'Tag With Spaces'}})).toString('base64url')+'.x';assert.equal(B.profileName({chain:[token]}),'Tag With Spaces');assert.equal(B.profileName({chain:['invalid']}),null);});
test('Bedrock recovery also uses 23–30 seconds and old delay cannot override it',t=>{const {manager:m,bots,timers}=fixture(t);m.update(BID,{homeCommand:'/home farm',homeDelay:1});m.start(BID);bots[0].emit('spawn');assert.ok(timers[0].ms>=23000&&timers[0].ms<=30000);assert.equal(timers[0].ms%1000,0);assert.equal(m.snapshot().accounts[1].homeDelayMin,23);assert.equal(m.snapshot().accounts[1].homeDelayMax,30);timers[0].fn();assert.equal(bots[0].packets.at(-1)[1].command,'/home farm');});
test('RakNet backend defaults to native on ordinary Linux and supports explicit selection',()=>{const old=process.env.DONUT_RAKNET_BACKEND;try{delete process.env.DONUT_RAKNET_BACKEND;if(process.platform==='linux'&&!process.env.TERMUX_VERSION&&!String(process.env.PREFIX||'').includes('com.termux'))assert.equal(B.backend(),'raknet-native');process.env.DONUT_RAKNET_BACKEND='jsp-raknet';assert.equal(B.backend(),'jsp-raknet');process.env.DONUT_RAKNET_BACKEND='raknet-native';assert.equal(B.backend(),'raknet-native');process.env.DONUT_RAKNET_BACKEND='invalid';assert.throws(()=>B.backend(),/Invalid/);}finally{if(old===undefined)delete process.env.DONUT_RAKNET_BACKEND;else process.env.DONUT_RAKNET_BACKEND=old;}});
test('manager receives a Bedrock form and manually submits the selected button',async t=>{const {manager:m,bots}=fixture(t);m.start(BID);const b=bots[0];b.emit('spawn');b.emit('modal_form_request',{form_id:17,data:JSON.stringify({type:'modal',title:'Teleport',button1:'Accept',button2:'Cancel'})});const v=m.snapshot().accounts.find(a=>a.id===BID).gameMenu;assert.equal(v.title,'Teleport');await m.gameMenu(BID,{token:v.token,action:'click',index:0});assert.deepEqual(b.packets.at(-1),['modal_form_response',{form_id:17,has_response_data:true,data:'true',has_cancel_reason:false}]);assert.equal(m.snapshot().accounts.find(a=>a.id===BID).gameMenu,null);});

// Reproduce upstream readPacket behavior: parse errors are emitted, then the packet is dropped.
function wireDecoder(b){b.deserializer={parsePacketBuffer(){throw Error('Read error for undefined : Invalid tag: 83 > 20');}};b.readPacket=function(bytes){try{this.deserializer.parsePacketBuffer(bytes);}catch(e){this.emit('error',e);}};B.instrumentDecoder(b,b.options.version);return b;}
test('packet IDs handle varints and reject malformed headers',()=>{assert.equal(B.packetId(Buffer.from([49,255])),49);assert.equal(B.packetId(Buffer.from([0xb1,8])),49);assert.equal(B.packetId(Buffer.from([0x80])),null);assert.equal(B.packetId(Buffer.from([0x80,0x80,0x80,0x80,0x10])),null);assert.equal(B.packetId(null),null);});
test('one invalid inventory packet does not disconnect; old slots and cursor are invalidated',async t=>{const {manager:m,bots,timers}=fixture(t);m.start(BID);const b=wireDecoder(bots[0]);b.serializer={createPacketBuffer:()=>Buffer.from([1])};b.emit('spawn');b.emit('container_open',{window_id:1,window_type:'container'});const item={network_id:1,count:1,stack_id:17};b.emit('inventory_content',{window_id:1,container:{container_id:'container'},input:[item]});const old=m.sessions.get(BID),menu=m.snapshot().accounts[1].gameMenu;assert.equal(menu.slots[0].disabled,false);b.readPacket(Buffer.from([49,0]));assert.equal(m.snapshot().accounts[1].status,'ONLINE');assert.equal(b._closed,false);assert.equal(old.bedCursor,null);assert.equal(m.snapshot().accounts[1].gameMenu.slots.length,0);await assert.rejects(m.gameMenu(BID,{token:menu.token,rev:menu.rev,action:'click',index:0}),/changed/);b.emit('inventory_content',{window_id:1,container:{container_id:'container'},input:[item]});assert.equal(m.snapshot().accounts[1].gameMenu.slots[0].disabled,true);b.emit('inventory_slot',{window_id:'ui',slot:0,item:{network_id:0}});assert.equal(m.snapshot().accounts[1].gameMenu.slots[0].disabled,false);assert.equal(timers.length,0);assert.ok(m.events.some(e=>e.message.includes('invalid tag 83 > 20')&&e.message.includes('packet 49')));});
test('repeated inventory decoder failures reconnect only affected session; no unlimited error masking',t=>{const {manager:m,bots,java,timers}=fixture(t);m.start(J);java[0].emit('spawn');m.start(BID);const b=wireDecoder(bots[0]);b.emit('spawn');for(let i=0;i<3;i++)b.readPacket(Buffer.from([50,0]));assert.equal(m.snapshot().accounts[1].status,'RECONNECT_WAIT');assert.equal(m.snapshot().accounts[0].status,'ONLINE');assert.equal(timers.length,1);assert.match(m.snapshot().accounts[1].stats.lastDisconnect,/Repeated inventory decode failures/);});
test('unknown decoder packet, login-time failure and explicit violation all schedule fresh sessions',t=>{const {manager:m,bots,timers}=fixture(t);m.start(BID);wireDecoder(bots[0]).readPacket(Buffer.from([49,0]));assert.equal(m.snapshot().accounts[1].status,'RECONNECT_WAIT');m.stop(BID);m.start(BID);bots[1].emit('spawn');wireDecoder(bots[1]).readPacket(Buffer.from([5,0]));assert.equal(m.snapshot().accounts[1].status,'RECONNECT_WAIT');m.stop(BID);m.start(BID);bots[2].emit('spawn');bots[2].emit('packet_violation_warning',{});assert.equal(m.snapshot().accounts[1].status,'RECONNECT_WAIT');assert.equal(timers.length,3);});
test('unattributed error is not suppressed and still shows actual tag error',t=>{const {manager:m,bots}=fixture(t);m.start(BID);bots[0].emit('spawn');bots[0].emit('error',Error('Read error for undefined : Invalid tag: 83 > 20'));assert.equal(m.snapshot().accounts[1].status,'RECONNECT_WAIT');assert.match(m.snapshot().accounts[1].stats.lastDisconnect,/invalid tag 83 > 20.*unknown/);});
test('command and form preflight detect broken serializers without sending',async t=>{const {manager:m,bots}=fixture(t);m.start(BID);const b=bots[0];b.emit('spawn');b.serializer={createPacketBuffer(){throw Error('codec mismatch');}};const count=b.packets.length;assert.throws(()=>m.send(BID,'/settings'),/submission failed/);b.emit('modal_form_request',{form_id:17,data:JSON.stringify({type:'form',title:'Settings',buttons:[{text:'Option'}]})});const menu=m.snapshot().accounts[1].gameMenu;await assert.rejects(m.gameMenu(BID,{token:menu.token,action:'click',index:0}),/codec mismatch/);assert.equal(b.packets.length,count);assert.equal(m.snapshot().accounts[1].gameMenu.token,menu.token);});
test('headless packet 56 filter avoids decoder flood after spawn but not before or on other versions',()=>{for(const version of ['1.26.45','1.26.60','1.26.20']){const c=new EventEmitter();let reads=0;c.readPacket=()=>{reads++;};B.instrumentDecoder(c,version);c.readPacket(Buffer.from([56,10]));assert.equal(reads,1);c.emit('spawn');for(let i=0;i<300000;i++)c.readPacket(Buffer.from([56,10]));assert.equal(reads,version==='1.26.20'?300001:1);for(const id of [5,49,50,100])c.readPacket(Buffer.from([id,10]));assert.equal(reads,version==='1.26.20'?300005:5);c.emit('close');c.readPacket(Buffer.from([56,10]));assert.equal(reads,version==='1.26.20'?300006:6);}});
test('saving home after spawn schedules once; disabling cancels stale callback; subsequent change waits for next spawn',t=>{const {manager:m,bots,timers}=fixture(t);m.start(BID);bots[0].emit('spawn');assert.equal(m.stat(BID).recoveryStatus,'Disabled');m.update(BID,{homeCommand:'/home 3'});assert.equal(timers.length,1);assert.match(m.stat(BID).recoveryStatus,/Scheduled/);m.update(BID,{homeCommand:''});m.update(BID,{homeCommand:'/home 4'});assert.equal(timers.length,2);timers[0].fn();assert.equal(bots[0].packets.length,1);timers[1].fn();assert.equal(bots[0].packets.at(-1)[1].command,'/home 4');m.update(BID,{homeCommand:'/home 5'});assert.equal(timers.length,2);assert.equal(m.stat(BID).recoveryStatus,'Saved for next connection');});
test('experimental Bedrock sneak persists and is applied to the session, while server kick schedules a retry',t=>{const {manager:m,bots,store,timers}=fixture(t);m.update(BID,{bedrockInput:true,sneak:true});assert.equal(store.read().accounts[1].sneak,true);m.start(BID);const s=m.sessions.get(BID);assert.equal(s.inputController.state.sneak,true);bots[0].emit('spawn');m.update(BID,{sneak:false});assert.equal(s.inputController.state.sneak,false);assert.throws(()=>m.update(BID,{bedrockInput:false}),/Stop the bot/);bots[0].emit('kick',{message:'Access denied',reason:'not_allowed'});assert.equal(m.snapshot().accounts[1].status,'RECONNECT_WAIT');assert.equal(timers.length,1);});

function chestMenu(c){
 c.serializer={createPacketBuffer:()=>Buffer.from([1])};
 c.emit('container_open',{window_id:1,window_type:'container'});
 c.emit('inventory_content',{window_id:1,container:{container_id:'container'},input:[{network_id:1,count:1,stack_id:17}]});
}
test('Bedrock missing close echo expires and /settings can open another menu',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {manager:m,bots}=fixture(t);m.start(BID);const c=bots[0];c.emit('spawn');chestMenu(c);
 await m.gameMenu(BID,{...m.liveMenu(BID).gameMenu,action:'close'});
 assert.throws(()=>m.send(BID,'/settings'),/acknowledge/);
 t.mock.timers.tick(3000);assert.equal(m.liveMenu(BID).gameMenu,null);
 m.send(BID,'/settings');c.emit('modal_form_request',{form_id:42,data:'{"type":"form","title":"Settings","buttons":[]}'});
 assert.equal(m.liveMenu(BID).gameMenu.title,'Settings');
 assert.equal(c.packets.filter(([n])=>n==='command_request').length,1);
});
test('Bedrock replacement window survives a stale close timeout',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {manager:m,bots}=fixture(t);m.start(BID);const c=bots[0];c.emit('spawn');chestMenu(c);
 const old=m.liveMenu(BID).gameMenu;
 await m.gameMenu(BID,{...old,action:'close'});chestMenu(c);t.mock.timers.tick(5000);
 const live=m.liveMenu(BID).gameMenu;assert.notEqual(live.token,old.token);assert.ok(live.allowClose);
});
test('Bedrock unsynchronized cursor triggers one reconnect and no duplicate item request',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {manager:m,bots,timers}=fixture(t);m.start(BID);const c=bots[0];c.emit('spawn');chestMenu(c);
 await m.gameMenu(BID,{...m.liveMenu(BID).gameMenu,action:'click',index:0});
 t.mock.timers.tick(8000);
 assert.equal(timers.length,1);assert.equal(m.sessions.get(BID).status,'RECONNECT_WAIT');
 assert.equal(c.packets.filter(([n])=>n==='item_stack_request').length,1);
});
test('Bedrock holds sneak through /home, GUI submit, teleport, respawn and dimension change',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const {manager:m,bots}=fixture(t);m.update(BID,{bedrockInput:true,sneak:true});m.start(BID);
 const c=bots[0],pos={x:3,y:64,z:9};c.serializer={createPacketBuffer:()=>Buffer.from([42])};
 c.emit('start_game',{runtime_entity_id:1n,player_position:pos});c.emit('spawn');
 const latest=()=>c.packets.filter(([name])=>name==='player_auth_input').at(-1)[1];
 t.mock.timers.tick(100);assert.ok(latest().input_data.includes('sneaking'));
 m.send(BID,'/home');
 c.emit('modal_form_request',{form_id:1,data:'{"type":"form","buttons":[{"text":"Farm"}]}'});
 await m.gameMenu(BID,{...m.liveMenu(BID).gameMenu,action:'click',index:0});
 t.mock.timers.tick(350);t.mock.timers.tick(50);
 assert.ok(c.packets.filter(([n,p])=>n==='player_auth_input'&&p.input_data.includes('start_sneaking')).length>=2);
 for(const [name,p] of [['move_player',{mode:'teleport',runtime_id:1n}],['change_dimension',{}],['respawn',{state:1}]]){
  c.emit(name,{...p,position:pos});t.mock.timers.tick(50);
  assert.ok(latest().input_data.includes('start_sneaking'));assert.deepEqual(latest().position,pos);
 }
 m.update(BID,{sneak:false});t.mock.timers.tick(50);
 assert.ok(latest().input_data.includes('stop_sneaking'));assert.equal(c.packets.filter(([n])=>n==='command_request').length,1);
});
test('Bedrock command uses the signed-in UUID and will not overtake queued GUI actions',t=>{
 const {manager:m,bots}=fixture(t);m.start(BID);const c=bots[0];c.emit('spawn');
 const direct=[];c.write=(...args)=>direct.push(args);c.profile.uuid=BID;c.sendQ=[];
 m.send(BID,'/home');assert.equal(direct.length,1);assert.equal(direct[0][1].origin.uuid,BID);
 c.sendQ.push('previous');m.send(BID,'/settings');assert.equal(direct.length,1);assert.equal(c.packets.at(-1)[1].command,'/settings');
});
test('Bedrock closed transport rejects commands, replaces the session and never replays them',t=>{
 const {manager:m,bots,timers}=fixture(t);m.start(BID);const c=bots[0];c.emit('spawn');c.connection={connected:false};
 assert.throws(()=>m.send(BID,'/home'),/lost/);assert.equal(timers.length,1);
 timers[0].fn();bots[1].emit('spawn');assert.equal(bots.flatMap(b=>b.packets).filter(([n])=>n==='command_request').length,0);
});
test('scheduled home waits for the previous menu to close and submits once',async t=>{
 const {manager:m,bots,timers}=fixture(t);m.update(BID,{homeCommand:'/home farm'});m.start(BID);
 const c=bots[0];c.emit('spawn');chestMenu(c);
 await m.gameMenu(BID,{...m.liveMenu(BID).gameMenu,action:'close'});
 timers[0].fn();assert.equal(timers[1].ms,500);
 c.emit('container_close',{window_id:1,server:false});
 timers[1].fn();timers[1].fn();
 assert.deepEqual(c.packets.filter(([n])=>n==='command_request').map(([,p])=>p.command),['/home farm']);
});
test('outbound queue stuck despite incoming Bedrock packets triggers recovery',t=>{
 let now=0;
 const {manager:m,bots,timers}=fixture(t,{now:()=>now});
 m.start(BID);const c=bots[0];c.emit('spawn');c.sendQ=[];
 c.queue=()=>c.sendQ.push(Buffer.from([1]));
 m.send(BID,'/settings');now=6000;c.emit('packet',{});
 require('../src/session-health').inspect(m,m.sessions.get(BID));
 assert.equal(m.sessions.get(BID).status,'RECONNECT_WAIT');assert.equal(timers.length,1);
});
