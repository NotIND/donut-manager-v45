'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {EventEmitter}=require('node:events');
const {Manager}=require('../src/manager');
const {Store}=require('../src/store');
const {RecoveryLedger}=require('../src/reliability');
const Health=require('../src/session-health');
const {classify,eligible}=require('../src/maintenance');
const id='11111111-1111-4111-8111-111111111111';
const blocked='§cThis server is currently under maintenance! Please try again later.';
const open='§aMaintenance has ended!';
const pos={x:10,y:64,z:1};

function fixture(t,edition='java',homeCommand='/home farm'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dm-maintenance-'));
 const store=new Store(root),ledger=new RecoveryLedger(root),data=store.read();
 data.accounts=[{id,edition,name:'Private',email:'test@example.invalid',homeCommand,sneak:true,bedrockInput:edition==='bedrock'}];
 store.write(data);
 const timers=[],clients=[],sent=[],managers=[];
 let now=100000;
 const schedule=(fn,ms)=>{const task={fn,ms,due:now+ms,active:true};timers.push(task);return task;};
 function create(){
  const c=new EventEmitter();clients.push(c);c.username='Example';c._client=new EventEmitter();
  c._client.write=()=>{};c.setControlState=(name,value)=>{c[name]=value;};
  c.setSettings=()=>{};c.entity={position:{...pos}};c.entityId=42n;
  c.quit=()=>c.emit('end','end');c.close=()=>{c._closed=true;c.emit('close');};
  c.chat=message=>{sent.push(message);c._client.write('chat_command',{});};
  c.queue=(name,p)=>{if(name==='command_request')sent.push(p.command);};
  c.serializer={createPacketBuffer:()=>Buffer.from([1])};
  return c;
 }
 const make=()=>{
  const m=new Manager(store,{recoveryLedger:ledger,createBot:create,createBedrock:create,
    schedule,cancel:task=>{task.active=false;},now:()=>now});
  managers.push(m);return m;
 };
 let m=make();m.start(id);
 const client=()=>clients.at(-1);
 const session=()=>m.sessions.get(id);
 const profile=()=>m.snapshot().accounts[0];
 const pending=()=>timers.filter(t=>t.active);
 const advance=ms=>{now+=ms;if(session()?.status==='ONLINE')session().lastPacketAt=now;};
 function next(expected){
  assert.equal(pending().length,1,'exactly one recovery or login timer');
  const timer=pending()[0];if(expected!=null)assert.equal(timer.ms,expected);
  timer.active=false;advance(Math.max(0,timer.due-now));timer.fn();return timer;
 }
 function spawn(){
  const c=client();
  if(edition==='bedrock')c.emit('start_game',{runtime_entity_id:42n,player_position:{...pos}});
  c.emit('spawn');return c;
 }
 function message(text){
  if(edition==='java')client().emit('messagestr',text,'system');
  else client().emit('text',{type:'system',message:text});
 }
 function move(x){
  const c=client(),point={...pos,x};
  if(edition==='bedrock')c.emit('move_player',{runtime_id:42n,mode:'teleport',position:point});
  else{c.entity.position=point;c.emit('forcedMove');}
 }
 function kick(text='Network timeout'){
  if(edition==='java')client().emit('kicked',text);
  else client().emit('kick',{message:text});
 }
 function restart(){m.shutdown();m=make();m.restoreRetries();}
 t.after(()=>{for(const manager of managers)manager.shutdown();fs.rmSync(root,{recursive:true,force:true});});
 return {ledger,store,clients,client,session,profile,next,pending,spawn,message,move,kick,restart,sent,advance,get m(){return m;}};
}

test('maintenance matcher accepts formatted and structured notices, ignores spoofed messages and warmups',()=>{
 for(const msg of [blocked,'SERVER IS IN MAINTENANCE','ᴍᴀɪɴᴛᴇɴᴀɴᴄᴇ','The target server is restarting',
  {text:'Server ',extra:[{text:'under maintenance'}]},'server_under_maintenance'])assert.equal(classify(msg),'blocked',JSON.stringify(msg));
 for(const msg of [open,'The server is back online','Server is no longer in maintenance','Maintenance complete.'])assert.equal(classify(msg),'open',msg);
 assert.equal(classify('Maintenance starts in 10 minutes'),'notice');
 for(const msg of ['<Steve> Server in maintenance','Alex: Maintenance ended','Teleporting in 5 seconds…','/home farm'])assert.equal(classify(msg),'');
 for(const command of ['/home','/HOME 2','/warp farm','/homes base_3'])assert.ok(eligible(command));
 for(const command of ['/pay player 100','/login password','/home delete','/homes remove','/home 1 /pay','/msg maintenance'])assert.ok(!eligible(command));
});
for(const edition of ['java','bedrock']){
 test(edition+' stays at the farm when maintenance does not disconnect it',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.move(200);
  f.advance(3600000);f.message(blocked);f.message(open);
  assert.equal(f.profile().status,'ONLINE');assert.equal(f.pending().length,0);
  assert.deepEqual(f.sent,['/home farm']);assert.equal(f.clients.length,1);
 });
 test(edition+' handles login, rejection for over an hour and home teleport on the same connection',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.move(200);
  f.kick('Down for maintenance');f.next(5000);f.spawn();f.next();
  for(let i=0;i<125;i++){
   f.message(blocked);f.message(blocked);
   assert.equal(f.profile().stats.maintenancePending,true);
   assert.equal(f.profile().status,'ONLINE');
   f.next(30000);
  }
  assert.equal(f.profile().stats.homeRetries,125);
  f.message('Teleporting in 5 seconds');f.move(11);
  assert.equal(f.pending().length,1);
  f.move(500);assert.equal(f.pending().length,0);
  assert.equal(f.profile().stats.homePhase,'done');
  assert.equal(f.profile().stats.maintenancePending,false);
  assert.equal(f.clients.length,2);assert.equal(f.sent.length,127);
  assert.ok(f.sent.every(x=>x==='/home farm'));
 });
 test(edition+' advances one retry on an end notice, accepts server success and ignores a stale timer',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.message(blocked);
  const stale=f.pending()[0];f.message(open);f.message(open);stale.fn();assert.equal(f.sent.length,1);
  f.next(5000);f.message('You have been teleported to your home!');
  assert.equal(f.pending().length,0);assert.equal(f.sent.length,2);
  assert.equal(f.profile().stats.homePhase,'done');
 });
 test(edition+' counts one hour, pauses offline, resumes and only resets the run on manual Start',t=>{
  const f=fixture(t,edition,'');f.spawn();f.advance(3600000);
  assert.equal(f.profile().stats.runOnlineMs,3600000);
  f.kick();assert.equal(f.profile().stats.runOnlineMs,3600000);
  f.next(5000);f.advance(18000);f.spawn();assert.equal(f.profile().stats.runOnlineMs,3600000);
  f.advance(7000);f.client().emit('spawn');
  assert.equal(f.profile().stats.runOnlineMs,3607000);assert.equal(f.profile().stats.offlineMs,23000);
  f.m.stop(id);f.advance(1234);f.m.start(id);f.spawn();
  assert.equal(f.profile().stats.runOnlineMs,0);assert.equal(f.profile().stats.onlineMs,3607000);
 });
 test(edition+' preserves the live timer and unresolved maintenance across worker restart and backup',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.message(blocked);
  const stale=f.pending()[0];f.advance(7100);
  const before=f.profile().stats.runOnlineMs;
  f.restart();f.advance(3600000);f.spawn();stale.fn();
  assert.equal(f.profile().stats.maintenancePending,true);assert.equal(f.profile().stats.runOnlineMs,before);
  f.next();f.move(400);
  assert.equal(f.profile().stats.maintenancePending,false);
  assert.doesNotMatch(fs.readFileSync(f.ledger.file,'utf8'),/farm|command|example|position|\b400\b/i);
 });
 test(edition+' ignores other players and stops retries on an edited destination',t=>{
  const f=fixture(t,edition);const bot=f.spawn();f.next();
  if(edition==='java')bot.emit('messagestr',blocked,'chat',null,'player');
  else bot.emit('text',{type:'chat',source_name:'Someone',message:blocked});
  assert.equal(f.pending().length,0);f.message(blocked);const stale=f.pending()[0];
  f.m.update(id,{homeCommand:'/home new'});stale.fn();
  assert.equal(f.pending().length,0);assert.deepEqual(f.sent,['/home farm']);
  assert.equal(f.profile().stats.maintenancePending,false);
 });
 test(edition+' disabling recovery, Stop and a manual home never replay a stale retry',t=>{
  for(const what of ['disable','stop','manual']){
   const f=fixture(t,edition);f.spawn();f.next();f.message(blocked);const stale=f.pending()[0];
   if(what==='disable')f.m.update(id,{homeCommand:''});
   if(what==='stop')f.m.stop(id);
   if(what==='manual')f.m.send(id,'/home different');
   stale.fn();assert.equal(f.pending().length,0);
   assert.equal(f.sent.length,what==='manual'?2:1);
   assert.equal(f.profile().stats.maintenancePending,false);
  }
 });
 test(edition+' old session events and timers cannot target the replacement client',t=>{
  const f=fixture(t,edition);const old=f.spawn();f.next();f.message(blocked);
  const stale=f.pending()[0];f.kick();f.next(5000);f.spawn();stale.fn();
  old.emit('messagestr',open,'system');old.emit('text',{message:open});
  assert.equal(f.sent.length,1);f.next();f.message('Home not found');
  assert.equal(f.pending().length,0);assert.equal(f.sent.length,2);
  assert.equal(f.profile().stats.homePhase,'attention');
 });
}
test('silent response uses bounded verification, a late server end notice can resume it',t=>{
 const f=fixture(t);f.spawn();f.next();f.message(blocked);f.next(30000);
 for(const wait of [30000,60000,120000,30000])f.next(wait);
 assert.equal(f.sent.length,5);assert.equal(f.pending().length,0);
 f.message(open);f.next(5000);f.move(500);assert.equal(f.pending().length,0);
});
test('unknown recovery commands stay one-shot even if the server reports maintenance',t=>{
 const f=fixture(t,'java','/pay Example 50');f.spawn();f.next();f.message(blocked);f.message(open);
 assert.equal(f.pending().length,0);assert.equal(f.sent.length,1);
});
test('Bedrock command output, titles and self movement work without experimental input',t=>{
 const f=fixture(t,'bedrock');f.m.stop(id);f.m.update(id,{bedrockInput:false});f.m.start(id);
 const c=f.spawn();f.next();c.emit('command_output',{output:[{message_id:'error',parameters:[blocked]}]});
 c.emit('set_title',{text:'Maintenance is over'});f.next(5000);
 c.emit('move_player',{runtime_id:555n,position:{...pos,x:999}});
 assert.equal(f.pending().length,1);f.move(200);assert.equal(f.pending().length,0);
});
test('Java action bar reads NBT and detects a previously failed maintenance login',t=>{
 const f=fixture(t);f.kick('Server is under maintenance');f.next(5000);
 const c=f.spawn();f.next();assert.equal(f.profile().stats.homePhase,'verifying');
 c._client.emit('packet',{text:{type:'string',value:blocked}},{name:'set_action_bar_text'});
 assert.equal(f.profile().stats.homePhase,'waiting');f.next(30000);
 f.message('Teleported to home farm!');assert.equal(f.pending().length,0);
});
test('timer checkpoint excludes downtime and does not double count the current connection',t=>{
 const f=fixture(t,'java','');f.spawn();f.advance(31000);
 Health.inspect(f.m,f.session());assert.equal(f.ledger.pending()[id].runOnlineMs,31000);
 f.advance(29000);Health.inspect(f.m,f.session());
 assert.equal(f.profile().stats.runOnlineMs,60000);assert.equal(f.ledger.pending()[id].runOnlineMs,31000);
 f.restart();f.spawn();assert.equal(f.profile().stats.runOnlineMs,60000);
 f.advance(15000);f.kick();assert.equal(f.ledger.pending()[id].runOnlineMs,75000);
});
test('GUI selection remains manual and no duplicate click or command is submitted',t=>{
 const f=fixture(t,'bedrock','/home');const c=f.spawn();f.next();f.message(blocked);f.next(30000);
 c.emit('modal_form_request',{form_id:7,data:'{"type":"form","title":"Homes","buttons":[{"text":"Choose a home"}]}'});
 f.next(30000);assert.equal(f.profile().stats.homePhase,'menu');assert.equal(f.pending().length,0);
 assert.equal(f.sent.length,2);assert.equal(f.profile().gameMenu.title,'Homes');
});
test('maintenance wording distinguishes notices and ongoing work from reopening',()=>{
 for(const s of ['Maintenance is not over','Maintenance ends in 10 minutes','Maintenance still active','Maintenance is not yet complete'])assert.equal(classify(s),'blocked',s);
 for(const s of ['This server will be in maintenance','Maintenance scheduled for 8pm','Maintenance begins in 30 seconds'])assert.equal(classify(s),'notice',s);
 for(const s of ['§aMaintenance complete','Maintenance finished','The realm has reopened','This server is now back online'])assert.equal(classify(s),'open',s);
});
test('a late successful teleport during a maintenance delay cancels the outstanding request',t=>{
 const f=fixture(t);f.spawn();f.next();f.message(blocked);
 const stale=f.pending()[0];f.move(900);stale.fn();
 assert.equal(f.sent.length,1);assert.equal(f.pending().length,0);assert.equal(f.profile().stats.homePhase,'done');
});
test('an announcement near a disconnect arms verification after login, with no forced logout',t=>{
 const f=fixture(t);f.spawn();f.next();f.move(800);f.message('Maintenance starts in 1 minute');
 assert.equal(f.pending().length,0);assert.equal(f.profile().status,'ONLINE');
 f.kick('Connection reset');f.next(5000);f.spawn();f.next();
 assert.equal(f.profile().stats.homePhase,'verifying');
 f.message('You have been teleported to your home');
 assert.equal(f.pending().length,0);
});
test('maintenance before spawn arms verification and retry-soon wording still signals an outage',t=>{
 const f=fixture(t);
 f.message('The server is in maintenance. Please try again soon.');
 f.spawn();f.next();assert.equal(f.profile().stats.maintenancePending,true);
 f.message(open);f.next(5000);f.message('You have been teleported.');
 assert.equal(f.sent.length,2);assert.equal(f.pending().length,0);
});
test('maintenance affecting one bot never submits a command on a second account',t=>{
 const f=fixture(t);
 const store=f.store.read(),second='22222222-2222-4222-8222-222222222222';
 store.accounts.push({...store.accounts[0],email:'second@example.invalid',id:second,homeCommand:'/home other'});
 f.store.write(store);
 f.spawn();f.next();
 const first=f.client();f.m.start(second);f.client().emit('spawn');f.next();
 first.emit('messagestr',blocked,'system');f.next(30000);
 assert.deepEqual(f.sent,['/home farm','/home other','/home farm']);
 assert.equal(f.m.stat(second).maintenancePending,false);
});
