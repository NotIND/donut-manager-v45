'use strict';
const crypto=require('node:crypto');const path=require('node:path');const fs=require('node:fs');const os=require('node:os');const V=require('./validation');
const {reasonText,redact,Journal,loadedColumns,networkCodes,networkHint}=require('./diagnostics');
const B=require('./bedrock');
const BedInput=require('./bedrock-input');
const GameMenu=require('./game-menu');
const {reconnectDelay,protectRetiredClient}=require('./reliability');
const Health=require('./session-health');
const {HomeRecovery,eligible}=require('./maintenance');
const nameFor=(a,n)=>a.edition==='bedrock'?B.playerName(n):validIGN(n);
const {worldSnapshot}=require('./world-view');
const validIGN=n=>typeof n==='string'&&/^[A-Za-z0-9_]{1,16}$/.test(n)?n:null;
const clean=n=>Number.isFinite(n)?Math.round(n*10)/10:null;
const view=a=>Number.isInteger(a.viewDistance)&&a.viewDistance>=2&&a.viewDistance<=32?a.viewDistance:12;
// User-specified reference only; never substitutes for server packet telemetry.
const referenceSimulationDistance=host=>/(^|\.)donutsmp\.net$/i.test(String(host||'').replace(/\.$/,''))?7:null;
const HOME_DELAY_MIN=23,HOME_DELAY_MAX=30;
const recovery=a=>({homeCommand:typeof a.homeCommand==='string'?a.homeCommand:'',homeDelayMin:HOME_DELAY_MIN,homeDelayMax:HOME_DELAY_MAX,reconnectLimit:-1});
function officialUrl(d){try{const u=new URL(d.verification_uri||d.verificationUri||d.verification_url);if(u.protocol==='https:'&&['microsoft.com','www.microsoft.com'].includes(u.hostname)&&!u.username&&!u.password&&!u.port&&['/link','/devicelogin'].includes(u.pathname))return u.origin+u.pathname;}catch{}return 'https://www.microsoft.com/link';}
async function auth(a,dir,callback){const {Authflow,Titles}=require('prismarine-auth');fs.mkdirSync(dir,{recursive:true,mode:0o700});return new Authflow(a.email,dir,{authTitle:Titles.MinecraftNintendoSwitch,deviceType:'Nintendo',flow:'live'},callback).getMinecraftJavaToken({fetchProfile:true});}
async function connectProxy(proxy,target){const {SocksClient}=require('socks');const {socket}=await SocksClient.createConnection({proxy:{host:proxy.host,port:proxy.port,type:5,...(proxy.username?{userId:proxy.username,password:proxy.password}:{})},command:'connect',destination:{host:target.host,port:target.port},timeout:15000});return socket;}
function cpuList(){try{return os.cpus()||[];}catch{return [];}}
function cpuTimes(){let idle=0,total=0;for(const {times} of cpuList()){idle+=times.idle;total+=Object.values(times).reduce((a,b)=>a+b,0);}return {idle,total};}
const VPN_SLOT_CAPACITY=5;
function validVpnSlot(n){return Number.isInteger(n)&&n>=1&&n<=5?n:null;}
class Manager {
 constructor(store,deps={}){this.store=store;this.ledger=deps.recoveryLedger||null;this.vpnGuard=deps.vpnGuard||null;this.createBot=deps.createBot||((o)=>require('mineflayer').createBot(o));this.authenticate=deps.authenticate||auth;this.authenticateBedrock=deps.authenticateBedrock||B.authenticate;this.createBedrock=deps.createBedrock||B.create;this.connectProxy=deps.connectProxy||connectProxy;this.delay=deps.delay||reconnectDelay;this.schedule=deps.schedule||setTimeout;this.cancel=deps.cancel||clearTimeout;this.sessions=new Map();this.jobs=new Map();this.chats=new Map();this.journal=new Journal(store.dir);this.events=this.journal.load();this.metrics=new Map();this.serial=Math.max(0,...this.events.map(e=>e.seq));this.now=deps.now||Date.now;this.generation=0;this.cpu=cpuTimes();this.cpuPct=null;this.lastSample=0;this.lastViewSample=-Infinity;}
 log(id,message,kind='info'){const item={seq:++this.serial,id,kind,time:Date.now(),message:redact(message)};this.events.unshift(item);this.events.length=Math.min(200,this.events.length);this.journal.append(item);}
 chat(id,kind,message){const item={seq:++this.serial,time:Date.now(),kind,message:String(message).slice(0,4096)};const list=this.chats.get(id)||[];list.push(item);if(list.length>200)list.shift();this.chats.set(id,list);}
 stat(id){if(!this.metrics.has(id))this.metrics.set(id,{connections:0,disconnects:0,retries:0,onlineMs:0,runOnlineMs:0,homeRetries:0,maintenancePending:false,firstStartedAt:null,lastDisconnect:null,teleports:0,deaths:0,commands:0,chatErrors:0,recoveryStatus:"Not scheduled",runRetries:0});return this.metrics.get(id);}
 account(id,data=this.store.read()){const a=data.accounts.find(a=>a.id===id);if(!a)throw new Error('Profile not found.');return a;}
 safeReason(id,value){let a;try{a=this.account(id);}catch{}return redact(reasonText(value),[a?.email,a?.proxy?.username,a?.proxy?.password]);}
 recordRetry(s){
  if(!this.ledger)return;
  const d=this.store.read(),a=this.account(s.id,d);
  const stat=this.stat(s.id),extra=s.since==null?0:Math.max(0,this.now()-s.since);
  this.ledger.set(a,d.settings[a.edition],s.attempt,s.failures,s.retryAt??null,{
   onlineMs:stat.onlineMs+extra,runOnlineMs:stat.runOnlineMs+extra,firstStartedAt:stat.firstStartedAt,
   maintenancePending:stat.maintenancePending,homeRetries:stat.homeRetries
  });
  s.lastSavedAt=this.now();
 }
 checkpoint(s){
  if(!this.ledger||this.sessions.get(s.id)!==s||s.stopping)return;
  try{this.recordRetry(s);}catch{
   if(!s.saveError)this.log(s.id,'Could not save the live online timer. Check disk space.','warning');
   s.saveError=true;
  }
 }
 clearRetry(id){if(this.ledger)this.ledger.clear(id);}
 restoreRetries(){
  if(!this.ledger)return;
  const d=this.store.read();
  for(const [id,record] of Object.entries(this.ledger.pending())){
   if(this.sessions.has(id))continue;
   const a=d.accounts.find(x=>x.id===id);
   if(!a||this.ledger.stopped(id)||!this.ledger.matches(record,a,d.settings[a.edition])){
    this.clearRetry(id);
    continue;
   }
   const stat=this.stat(id);
   const count=n=>Number.isSafeInteger(n)&&n>=0?n:0;
   stat.onlineMs=count(record.onlineMs);
   stat.runOnlineMs=Math.min(stat.onlineMs,count(record.runOnlineMs));
   stat.firstStartedAt=Number.isSafeInteger(record.firstStartedAt)?record.firstStartedAt:null;
   stat.maintenancePending=record.maintenancePending===true&&eligible(a.homeCommand||'');
   stat.homeRetries=count(record.homeRetries);
   const s={id,edition:a.edition,attempt:record.attempt,failures:record.failures??record.attempt,status:'RECONNECT_WAIT',client:null};
   this.sessions.set(id,s);
   const wait=Math.max(0,Math.min(30000,(record.retryAt??0)-this.now()));
   if(wait)this.scheduleReconnect(s,wait);
   else this.retry(s);
  }
 }
 begin(s,a){
  s.holdSneak=a.sneak===true;
  const stat=this.stat(s.id);
  if(!s.attempt){stat.runOnlineMs=0;stat.maintenancePending=false;stat.homeRetries=0;}
  if(stat.firstStartedAt===null)stat.firstStartedAt=this.now();
  s.home=new HomeRecovery(this,s);
  if(this.ledger){
   if(s.attempt===0)this.ledger.allowStart(s.id);
   else if(this.ledger.stopped(s.id))throw Error('Stopped from dashboard.');
   this.recordRetry(s);
  }
  this.sessions.set(s.id,s);
  if(s.attempt)stat.retries++;
  stat.runRetries=s.attempt;
  stat.recoveryStatus='Waiting for spawn';
  return ()=>this.sessions.get(s.id)===s&&!s.stopping&&s.status!=='RECONNECT_WAIT';
 }
 online(s){
  s.status='ONLINE';
  s.spawned=true;
  s.failures=0;
  s.retryAt=null;
  s.since=s.lastPacketAt=this.now();
  this.stat(s.id).connections++;
  this.recordRetry(s);
 }
 drop(s,message){
  if(this.sessions.get(s.id)!==s||s.stopping||s.status==='RECONNECT_WAIT')return;
  const c=s.client;
  this.closed(s,message);
  try{if(s.edition==='bedrock')c?.close();else c?.quit();}catch{}
  if(s.edition!=='bedrock')try{c?._client?.socket?.destroy();}catch{}
 }
 accountOnline(s){if(s.since!=null){const stat=this.stat(s.id),elapsed=Math.max(0,this.now()-s.since);stat.onlineMs+=elapsed;stat.runOnlineMs+=elapsed;s.since=null;}}
 authDir(id){return path.join(this.store.dir,'auth',id,this.account(id).edition);}
 settings(input){const d=this.store.read();const j=input.java||{};d.settings={java:{host:V.host(j.host),port:V.integer(j.port,1,65535,'Port'),version:V.version(j.version||'')},bedrock:input.bedrock?{host:V.host(input.bedrock.host),port:V.integer(input.bedrock.port,1,65535,'Bedrock port'),version:B.version(input.bedrock.version)}:d.settings.bedrock,autoReconnect:V.bool(input.autoReconnect)};this.store.write(d);}
 add(input){const d=this.store.read();const email=V.text(input.email,254,'email');if(!/^[^\s@]+@[^\s@]+$/.test(email))throw new Error('Enter a Microsoft account email.');const edition=input.edition??'java';if(!['java','bedrock'].includes(edition))throw Error('Invalid edition.');if(d.accounts.some(a=>a.edition===edition&&a.email.toLowerCase()===email.toLowerCase()))throw new Error('This account already has a profile.');const a={id:crypto.randomUUID(),edition,name:V.text(input.name,32,'name'),email,sneak:false,viewDistance:12,homeCommand:"",reconnectLimit:-1};d.accounts.push(a);this.store.write(d);this.signIn(a.id);return a.id;}
 remove(id){if(this.sessions.has(id)||this.jobs.get(id)?.busy)throw new Error('Stop the bot and finish sign-in first.');const d=this.store.read();this.account(id,d);d.accounts=d.accounts.filter(a=>a.id!==id);this.store.write(d);this.jobs.delete(id);this.chats.delete(id);this.metrics.delete(id);/* auth cache remains locally for explicit manual cleanup */}
 update(id,input){const d=this.store.read();const a=this.account(id,d),s=this.sessions.get(id),oldHome=recovery(a).homeCommand;if('vpnSlot' in input){if(this.vpnGuard&&s&&input.vpnSlot!==a.vpnSlot)throw Error('Stop this bot before changing its VPN selection.');if(input.vpnSlot===null)delete a.vpnSlot;else{if(!Number.isInteger(input.vpnSlot)||input.vpnSlot<1||input.vpnSlot>5)throw Error('Choose VPN slot 1–5 or no slot.');if(a.vpnSlot!==input.vpnSlot&&d.accounts.filter(other=>other.id!==id&&other.vpnSlot===input.vpnSlot).length>=VPN_SLOT_CAPACITY)throw Error('VPN '+input.vpnSlot+' is full (maximum 5 assigned profiles). Choose another slot or unassign a profile.');a.vpnSlot=input.vpnSlot;}}if(a.edition==='bedrock'&&'proxy'in input&&input.proxy!==null)throw Error('Bedrock SOCKS5 is not supported.');if(a.edition==='bedrock'&&('bedrockInput'in input||'sneak'in input)){if(('bedrockInput'in input&&input.bedrockInput===true||'sneak'in input&&input.sneak===true)&&!BedInput.SUPPORTED.has(d.settings.bedrock.version))throw Error('Experimental Bedrock input is supported only on 1.26.60.');if('bedrockInput'in input&&s&&input.bedrockInput!==a.bedrockInput)throw Error('Stop the bot before changing Bedrock input mode.');if('bedrockInput'in input)a.bedrockInput=V.bool(input.bedrockInput);if(input.sneak===true&&!a.bedrockInput)throw Error('Enable experimental Bedrock input before hold sneak.');if(!a.bedrockInput)a.sneak=false;}if('simulationDistance'in input)throw new Error('Simulation distance is server-controlled.');if('name'in input)a.name=V.text(input.name,32,'name');if('viewDistance'in input)a.viewDistance=V.integer(input.viewDistance,2,32,'View distance');if('sneak'in input)a.sneak=V.bool(input.sneak);if('homeCommand'in input){const m=input.homeCommand;a.homeCommand=m===''?'':V.text(m,256,'home command');if(a.homeCommand&&!/^\/\S/.test(a.homeCommand))throw Error('Enter a slash command or leave it empty.');}if('homeDelay'in input){V.integer(input.homeDelay,1,60,'Legacy command delay');delete a.homeDelay;}if('reconnectLimit'in input)a.reconnectLimit=V.integer(input.reconnectLimit,-1,1000,'Reconnect limit');if('proxy'in input){if(s||this.jobs.get(id)?.busy)throw new Error('Stop this bot and finish sign-in before editing proxy.');const p=V.proxy(input.proxy);if(p)a.proxy=p;else delete a.proxy;}
  this.store.write(d);return this.applyPreference(id,input,oldHome);}
 applyPreference(id,input,oldHome){const a=this.account(id),s=this.sessions.get(id);if('homeCommand' in input){
   const next=recovery(a).homeCommand,stat=this.stat(id);
   if(!next){if(s)this.cancelHome(s);stat.maintenancePending=false;stat.recoveryStatus='Disabled';}
   else if(s?.status==='ONLINE'){
    if(!s.homeAttempted&&s.homeTimer==null)this.queueHome(s);
    else if(s.homeAttempted&&next!==(oldHome??s.lastHomeCommand)){
     s.home.cancel();stat.recoveryStatus='Saved for next connection';
    }
   }else stat.recoveryStatus='Saved for next connection';
   if(s)s.lastHomeCommand=next;
  }if(s?.status==='ONLINE'){if('sneak' in input)s.holdSneak=a.sneak===true;try{if(a.edition==='bedrock'){if('viewDistance'in input)this.bedrockRadius(s,view(a));if('sneak'in input&&s.inputController)s.inputController.setSneak(a.sneak);}else{if('viewDistance'in input)s.client.setSettings({viewDistance:view(a)});if('sneak'in input)s.client.setControlState('sneak',a.sneak);}}catch{this.log(id,'Preference saved; live application failed. It will be applied on next spawn.','warning');return {applied:false};}}return {applied:true};}
 rememberPlayer(id,name){const d=this.store.read(),a=this.account(id,d),player=nameFor(a,name);if(!player)return;if(a.player!==player){a.player=player;this.store.write(d);}}
 signInState(id,code=false){const j=this.jobs.get(id),s=this.sessions.get(id),a=this.account(id),player=nameFor(a,s?.client?.username)||nameFor(a,a.player);if(!j)return {status:s?.status==='ONLINE'||player?'SIGNED_IN':'IDLE',busy:false,player};const status=s?.status==='ONLINE'&&!j.busy?'SIGNED_IN':j.status==='CODE'&&Date.now()>=j.expiresAt?'EXPIRED':j.status;return {status,busy:j.busy,player:nameFor(a,j.player)||player,...(code&&status==='CODE'?{code:j.code,expiresAt:j.expiresAt,url:j.url}:{})};}
 setCode(id,j,d){if(this.jobs.get(id)!==j||!j.busy||typeof d?.user_code!=='string'||!/^[a-z0-9-]{4,32}$/i.test(d.user_code))return;j.status='CODE';j.code=d.user_code;j.url=officialUrl(d);const exp=Number(d.expires_in);j.expiresAt=Date.now()+1000*(Number.isFinite(exp)&&exp>0?Math.min(1800,exp):900);}
 finish(id,j,status,player){if(this.jobs.get(id)!==j)return;j.status=status;j.busy=false;delete j.code;delete j.url;delete j.expiresAt;if(nameFor(this.account(id),player)){j.player=player;try{this.rememberPlayer(id,player);}catch{this.log(id,'Could not save Minecraft profile name.','warning');}}}
 signIn(id){const a=this.account(id);if(this.sessions.has(id))throw new Error('Stop the bot first.');if(this.jobs.get(id)?.busy)return;const j={status:'PENDING',busy:true,source:'profile'};this.jobs.set(id,j);Promise.resolve().then(()=>(a.edition==='bedrock'?this.authenticateBedrock:this.authenticate)(a,this.authDir(id),d=>this.setCode(id,j,d))).then(r=>{if(a.edition==='bedrock'?!r?.authenticated||!B.playerName(r.profile?.name):!r?.token||!r.profile?.id||!r.profile?.name||r.profile.error)throw Error('No licensed Minecraft profile');this.finish(id,j,'SIGNED_IN',r.profile.name);this.log(id,'Microsoft sign-in complete.');}).catch(e=>{this.finish(id,j,'FAILED');this.log(id,a.edition==='bedrock'?B.errorReason(e):'Microsoft sign-in failed. Verify your licensed Java account.','warning');});}
 start(id,attempt=0,failures=0){const d=this.store.read(),a=this.account(id,d),target=d.settings.java;if(this.vpnGuard){if(this.sessions.has(id))throw Error('Already running or waiting.');if(this.sessions.size>=5)throw Error('Maximum five running/waiting accounts across both editions.');this.vpnGuard(a,a.edition==='bedrock'?d.settings.bedrock:target);}if(a.edition==='bedrock')return this.startBedrock(a,d.settings.bedrock,attempt,failures);if(this.sessions.has(id))throw new Error('Already running or waiting.');if(this.jobs.get(id)?.busy)throw new Error('Finish Microsoft sign-in first.');const p=a.proxy?V.proxy(a.proxy):null;if(p&&!target.version)throw new Error('Save an explicit Minecraft version before using SOCKS5.');const s={id,edition:'java',failures,host:target.host,status:'CONNECTING',attempt,client:null,spawned:false,sim:null,serverView:null};const current=this.begin(s,a),stat=this.stat(id);this.log(id,'Connecting to configured Java server.');
  try{const options={host:target.host,port:target.port,username:a.email,auth:'microsoft',profilesFolder:this.authDir(id),viewDistance:view(a),hideErrors:true,onMsaCode:data=>{if(!current())return;let j=this.jobs.get(id);if(!j?.busy||j.source!=='bot'){j={status:'PENDING',busy:true,source:'bot'};this.jobs.set(id,j);}this.setCode(id,j,data);this.log(id,'Open Microsoft sign-in for this profile.');}};if(target.version)options.version=target.version;
   if(p)options.connect=client=>{if(!current())return;this.connectProxy(p,target).then(socket=>{if(!current()){socket.destroy();return;}try{client.setSocket(socket);client.emit('connect');socket.resume();}catch(e){socket.destroy();throw e;}}).catch(()=>{if(!current())return;this.drop(s,'Proxy connection failed. Waiting to retry through the configured proxy.');});};
   const c=this.createBot(options);s.client=c;Health.watch(this,s,current);s.home.attach(c,current);
   s.afterMenu=()=>Health.afterMove(this,s);
   s.onStall=msg=>this.drop(s,msg);
   protectRetiredClient(c,()=>!current());GameMenu.attach(s,c,current,msg=>{this.log(id,msg);this.chat(id,'incoming','[Menu] '+msg);});
   // Observe local writes only: the server can still reject or ignore a command.
   const wire=c._client;if(wire&&typeof wire.setSocket==='function'){const attach=wire.setSocket;wire.setSocket=function(socket){if(!current()){socket.destroy();return;}return attach.apply(this,arguments);};}if(wire&&typeof wire.write==='function'){const original=wire.write;wire.write=function(name,params){const writable=this.serializer?.writable!==false&&this.ended!==true;const result=original.apply(this,arguments);if(current()&&writable){if(name==='chat_command'||name==='chat_command_signed'||name==='chat_message'||name==='chat'){if(s.sending)s.sending.packet=name;}if(name==='settings'&&Number.isInteger(params?.viewDistance))s.wireView=params.viewDistance;}return result;};}
   const packet=(data,meta)=>{if(!current())return;const name=meta?.name;let sim=s.sim,sv=s.serverView;if(name==='login'){sim=V.reportDistance(data.simulationDistance);sv=V.reportDistance(data.viewDistance);}else if(name==='simulation_distance'){sim=V.reportDistance(data.distance??data.simulationDistance);}else if(name==='update_view_distance'){sv=V.reportDistance(data.viewDistance??data.distance);}if(sim!==s.sim){s.sim=sim;this.log(id,'Server simulation distance: '+(sim??'not reported'));}if(sv!==s.serverView){s.serverView=sv;this.log(id,'Server view distance: '+(sv??'not reported'));}};
   c._client?.on('packet',packet);
   c.once('login',()=>{if(!current())return;s.authenticated=true;let j=this.jobs.get(id);if(!j||j.source==='bot'){if(!j){j={source:'bot',busy:false};this.jobs.set(id,j);}this.finish(id,j,'SIGNED_IN',c.username);}else{try{this.rememberPlayer(id,c.username);}catch{}}});
   c.on('spawn',()=>{if(!current())return;const first=!s.spawned;if(first){this.online(s);try{this.rememberPlayer(id,c.username);}catch{this.log(id,'Could not save Minecraft profile name.','warning');}const j=this.jobs.get(id);if(j?.source==='bot')this.finish(id,j,'SIGNED_IN',c.username);this.log(id,'Bot online.');}const latest=this.account(id);try{c.setSettings({viewDistance:view(latest)});}catch{this.log(id,'Could not apply view distance.','warning');}Health.syncSneak(this,s);if(first)this.queueHome(s);});
   c.on('messagestr',message=>{if(current())this.chat(id,'incoming',message);});
   c.on('forcedMove',()=>{if(current()&&s.spawned){stat.teleports++;Health.afterMove(this,s);if(s.lastCorrectionLog==null||this.now()-s.lastCorrectionLog>=15000){s.lastCorrectionLog=this.now();this.log(id,'Server position correction received (count '+stat.teleports+'); not necessarily a teleport.');}}});
   c.on('death',()=>{if(current()){stat.deaths++;this.log(id,'Bot died; check its AFK location.','warning');}});
   c.on('kicked',reason=>{if(current())this.drop(s,'Server kick: '+this.safeReason(id,reason));});
   c.on('error',e=>{
    if(!current())return;
    if(s.sending)s.sending.error=true;
    const detail=networkHint(e)||this.safeReason(id,e?.message||e?.code||'Unknown error');
    this.drop(s,'Java client error: '+detail);
   });
   c.once('end',reason=>{if(current())this.closed(s,'Connection closed: '+this.safeReason(id,reason));});
  }catch(e){
   this.drop(s,'Java startup failure: '+(networkHint(e)||this.safeReason(id,e.message)));
  }
 }
 bedrockRadius(s,n){if(s.status!=='ONLINE'||s.client?._closed)throw Error('Bedrock bot not ready.');s.client.queue('request_chunk_radius',B.radiusPacket(n));s.wireView=n;}
 startBedrock(a,target,attempt,failures){const id=a.id;if(this.sessions.has(id))throw Error('Already running or waiting.');if(this.jobs.get(id)?.busy)throw Error('Finish Microsoft sign-in first.');if(a.proxy)throw Error('Bedrock UDP cannot use this TCP proxy.');const s={id,failures,edition:'bedrock',host:target.host,status:'CONNECTING',attempt,client:null,spawned:false,sim:null,serverView:null,receivedChunks:0};const current=this.begin(s,a),stat=this.stat(id);this.log(id,'Connecting to configured Bedrock UDP server.');
  const code=data=>{if(!current())return;let j=this.jobs.get(id);if(!j?.busy||j.source!=='bot'){j={status:'PENDING',busy:true,source:'bot'};this.jobs.set(id,j);}this.setCode(id,j,data);this.log(id,'Open Microsoft sign-in for this Bedrock profile.');};
  let c;try{c=this.createBedrock(B.optionsFor(a,target,this.authDir(id),code));s.client=c;Health.watch(this,s,current);s.home.attach(c,current);
   s.afterMenu=()=>Health.afterMove(this,s);
   s.onStall=msg=>this.drop(s,msg);
   protectRetiredClient(c,()=>!current());if(a.bedrockInput){s.inputController=BedInput.attach(c,target.version,{current,onError:message=>this.drop(s,message)});s.inputController?.setSneak(a.sneak);if(!s.inputController)this.log(id,'Experimental Bedrock input unavailable for selected version.','warning');}GameMenu.attach(s,c,current,msg=>{this.log(id,msg);this.chat(id,'incoming','[Menu] '+msg);});c.viewDistance=view(a);const queue=c.queue;c.queue=function(name,params){if(c._closed)return;if(name==='request_chunk_radius'&&Number.isInteger(params?.chunk_radius)){params=B.radiusPacket(params.chunk_radius);const result=queue.call(this,name,params);if(current())s.wireView=params.chunk_radius;return result;}return queue.call(this,name,params);}; }catch(e){this.drop(s,'Bedrock startup failed. '+B.errorReason(e));return;}
  const fail=message=>{if(current())this.drop(s,message);}
  c.on('session',()=>{if(!current())return;s.authenticated=true;const j=this.jobs.get(id);if(j?.source==='bot')this.finish(id,j,'SIGNED_IN',c.username);else try{this.rememberPlayer(id,c.username);}catch{} });
  c.on('spawn',()=>{if(!current()||s.spawned)return;this.online(s);Health.syncSneak(this,s);try{this.rememberPlayer(id,c.username);}catch{}const j=this.jobs.get(id);if(j?.source==='bot')this.finish(id,j,'SIGNED_IN',c.username);this.log(id,'Bedrock bot online.');try{this.bedrockRadius(s,view(this.account(id)));}catch{this.log(id,'Bedrock chunk radius request failed.','warning');}this.queueHome(s);});
  c.on('play_status',p=>{if(current()&&typeof p?.status==='string'&&p.status.startsWith('failed'))fail('Bedrock login rejected: '+p.status+'. Check version and server access.');});
  c.on('chunk_radius_update',p=>{if(!current())return;s.serverView=V.reportDistance(p?.chunk_radius);});
  c.on('level_chunk',()=>{if(current())s.receivedChunks++;});
  c.on('start_game',p=>{if(current())s.dimension=typeof p?.dimension==='string'?p.dimension:null;});
  c.on('update_attributes',p=>{if(!current()||String(p?.runtime_entity_id)!==String(c.entityId))return;for(const x of p.attributes||[]){if(x.name==='minecraft:health'){if(c.health>0&&x.current===0)stat.deaths++;c.health=clean(x.current);}if(x.name==='minecraft:player.hunger')c.food=clean(x.current);}});
  c.on('text',p=>{if(current()&&typeof p?.message==='string')this.chat(id,'incoming',(p.source_name?p.source_name+': ':'')+p.message+(Array.isArray(p.parameters)?' '+p.parameters.join(' '):''));});
  c.on('command_output',p=>{if(!current())return;for(const m of (p?.output||[]).slice(0,30))if(typeof m?.message_id==='string')this.chat(id,'incoming',m.message_id+(Array.isArray(m.parameters)?' '+m.parameters.join(' '):''));});
  c.on('packet_violation_warning',()=>fail('Bedrock server reported a packet violation.'));
  c.on('kick',p=>{if(current())fail('Bedrock server kick: '+this.safeReason(id,p?.message||p?.reason||p));});
  c.on('error',e=>{
   if(!current())return;const d=B.decoderFailure(e),inventory=B.inventoryDecodeFailure(e),detail=B.errorReason(e);
   console.error('[Bedrock diagnostic]',id,this.safeReason(id,e?.message||e?.code||'Unknown error'),networkCodes(e).join(', '));
   if(d)console.error('[BEDROCK-PACKET]',id,'version='+d.version,'id='+d.id,'bytes='+d.bytes,'tag='+d.tag+'>'+d.max);
   // Upstream already discards an undecodable packet. A single inventory packet
   // need not terminate an authenticated session, but its mirror is now unsafe.
   if(s.spawned&&inventory&&!c._closed){
    const now=this.now();s.inventoryDecodeErrors=(s.inventoryDecodeErrors||[]).filter(t=>now-t<60000);s.inventoryDecodeErrors.push(now);
    GameMenu.invalidateInventory(s);
    if(s.inventoryDecodeErrors.length<=2){this.log(id,detail+' Inventory state invalidated; waiting for a fresh server update.','warning');return;}
    fail(detail+' Repeated inventory decode failures; reconnecting with fresh inventory.');return;
   }
   fail(detail);
  });
  c.once('close',()=>{if(current())this.closed(s,'Bedrock connection closed.');});
 }
 sendBedrock(s,m){if(m.startsWith('/')&&s.bedContainer?.closing)throw Error('Wait for the server to acknowledge the menu close before sending another command.');const stat=this.stat(s.id);if(s.client._closed||!s.spawned)throw Error('Bedrock client not ready.');let name,params;try{[name,params]=B.chatPacket(m,s.client);if(s.client.serializer?.createPacketBuffer){const bytes=s.client.serializer.createPacketBuffer({name,params});if(!Buffer.isBuffer(bytes)||!bytes.length)throw Error('Packet could not be encoded.');}const c=s.client;
   // Write interactive packets immediately when doing so cannot overtake a queued action.
   if(typeof c.write==='function'&&(!c.sendQ||!c.sendQ.length))c.write(name,params);
   else {
    c.queue(name,params);
    if(Array.isArray(c.sendQ)&&c.sendQ.length&&!c.sendQ.includes(s.watchedPacket)){
     s.watchedPacket=c.sendQ.at(-1);
     s.queuedAt=this.now();
    }
   }}catch(e){stat.chatErrors++;this.log(s.id,'Bedrock chat serialization failed. Check protocol version.','warning');throw Error('Bedrock chat submission failed.');}if(this.sessions.get(s.id)!==s||s.status!=='ONLINE'||s.client?._closed)throw Error('Connection closed while sending.');if(m.startsWith('/')){stat.commands++;Health.afterMove(this,s);}this.chat(s.id,'outgoing',m);this.log(s.id,'Bedrock packet submitted locally: '+name+' (not server-confirmed).');return {status:'submitted',packet:name};}
 queueHome(s){s.home.start(crypto.randomInt(HOME_DELAY_MIN,HOME_DELAY_MAX+1));}
 cancelHome(s,preserve=false){
  if(s.homeTimer!=null)this.stat(s.id).recoveryStatus='Cancelled';
  s.home?.cancel(preserve);
 }
 closed(s,message){
  if(this.sessions.get(s.id)!==s||s.stopping||s.status==='RECONNECT_WAIT')return;
  s.status='RECONNECT_WAIT';
  const j=this.jobs.get(s.id);
  if(j?.busy&&j.source==='bot')this.finish(s.id,j,'FAILED');
  s.home?.observeDisconnect(message);
  Health.cleanup(s);
  this.accountOnline(s);
  const stat=this.stat(s.id);
  stat.disconnects++;
  stat.lastDisconnect=redact(message);
  this.log(s.id,message,'disconnect');
  s.watchedPacket=s.client=s.gameForm=s.javaDialog=s.bedContainer=s.bedPending=s.bedCursor=null;
  s.sim=s.serverView=s.wireView=s.since=null;
  this.scheduleReconnect(s,this.delay(s.failures));
 }
 scheduleReconnect(s,ms){
  if(this.sessions.get(s.id)!==s||s.stopping)return;
  s.status='RECONNECT_WAIT';
  s.retryAt=this.now()+ms;
  this.recordRetry(s);
  const token=s.retryToken={};
  s.timer=this.schedule(()=>{
   if(s.retryToken!==token||this.sessions.get(s.id)!==s||s.stopping)return;
   s.retryToken=null;
   s.timer=null;
   this.retry(s);
  },ms);
 }
 retry(s){
  const {id}=s;
  let a,d,record;
  try{
   d=this.store.read();
   a=this.account(id,d);
   if(this.ledger)record=this.ledger.pending()[id];
  }catch{
   this.sessions.delete(id);
   this.log(id,'Cannot verify saved profile or recovery journal. Check local storage.','warning');
   return;
  }
  if(this.ledger&&(this.ledger.stopped(id)||!this.ledger.matches(record,a,d.settings[a.edition]))){
   this.stop(id);
   return;
  }
  this.sessions.delete(id);
  try{
   this.start(id,s.attempt+1,Math.min(5,s.failures+1));
  }catch(e){
   if(this.sessions.has(id))throw e;
   if(e?.code==='VPN_ROUTE_TEMPORARY'){
    this.sessions.set(id,s);
    s.failures=Math.min(5,s.failures+1);
    this.scheduleReconnect(s,this.delay(s.failures));
   }else{
    this.clearRetry(id);
    this.log(id,'Cannot start with the saved configuration. '+this.safeReason(id,e.message),'warning');
   }
  }
 }
 pauseForRoute(id){
  const s=this.sessions.get(id);
  if(s)this.drop(s,'Selected VPN unavailable. Waiting for the same route.');
 }
 stop(id,preserve=false){
  if(!preserve&&this.ledger){
   try{this.clearRetry(id);}
   catch{
    try{this.ledger.requestStop(id);}catch{}
    this.log(id,'Recovery journal failed. Check storage before restarting services.','warning');
   }
  }
  const s=this.sessions.get(id);if(!s||s.stopping)return;
  if(preserve)this.checkpoint(s);
  s.stopping=true;s.status='STOPPING';this.cancelHome(s,preserve);
  if(!preserve)this.stat(id).maintenancePending=false;
  s.retryToken=null;Health.cleanup(s);this.accountOnline(s);
  if(s.timer)this.cancel(s.timer);s.retryAt=null;
  const j=this.jobs.get(id);if(j?.busy&&j.source==='bot')this.finish(id,j,'FAILED');
  const c=s.client,wire=c?._client,socket=wire?.socket;
  const finish=()=>{if(this.sessions.get(id)!==s)return;this.sessions.delete(id);s.client=null;this.log(id,preserve?'Service shutdown. Start request saved.':'Stopped manually. Local connection closed.');};
  if(s.edition==='bedrock'){if(!c){finish();return;}c.once('close',finish);try{c.close();}catch{this.log(id,'Bedrock close failed; restart manager if session remains stopping.','warning');}if(c._closed)finish();return;}
  if(socket&&!socket.closed)socket.once('close',finish);
  try{if(typeof c?.quit==='function')c.quit('Stopped from dashboard');else c?.end?.('Stopped from dashboard');}catch(e){this.log(id,'Graceful disconnect failed; closing socket.','warning');}
  if(socket&&!socket.closed){try{socket.destroy();}catch(e){this.log(id,'Socket close failed; check service logs.','warning');}if(socket.closed)finish();}else finish();
 }
 stopAll(){this.generation++;for(const id of [...this.sessions.keys()])this.stop(id);if(this.ledger)for(const id of Object.keys(this.ledger.pending()))this.clearRetry(id);}
 shutdown(){this.generation++;for(const id of [...this.sessions.keys()])this.stop(id,true);}
 async startMany(ids){const gen=this.generation;const results=[];for(const id of new Set(ids)){if(gen!==this.generation)break;try{this.start(id);results.push({id,ok:true});}catch(e){results.push({id,ok:false,error:e.message});}await new Promise(r=>setTimeout(r,1000));}return results;}
 send(id,message,automatic=false){
  const s=this.sessions.get(id);Health.ready(this,s);const m=V.text(message,256,'chat message');
  if(!automatic&&eligible(m)&&s.home&&(s.homeTimer!=null||s.home.fresh()||this.stat(id).maintenancePending)){
   s.home.cancel();s.homeAttempted=true;
   this.stat(id).recoveryStatus='Manual destination selected';
  }
  if(s.edition==='bedrock')return this.sendBedrock(s,m);const wire=s.client._client,stat=this.stat(id);if(wire?.ended===true||wire?.serializer?.writable===false||wire?.state&&wire.state!=='play')throw Error('Client is not ready to send chat.');const tracked={packet:null,error:false};s.sending=tracked;try{s.client.chat(m);}catch(e){stat.chatErrors++;this.log(id,'Chat submission failed: '+this.safeReason(id,e?.message),'warning');throw Error('Chat submission failed. See Activity for details.');}finally{s.sending=null;}
  if(tracked.error||this.sessions.get(id)!==s||s.status!=='ONLINE'){stat.chatErrors++;throw Error('Connection failed while submitting chat. Check Activity.');}
  if(m.startsWith('/')){stat.commands++;Health.afterMove(this,s);}
  // Do not persist command text, passwords, or chat contents. A local packet
  // write is not a server acknowledgement. Never auto-resend a command.
  const status=tracked.packet?'submitted':'unverified';this.chat(id,'outgoing',m);this.log(id,tracked.packet?'Chat packet submitted locally: '+tracked.packet+' (not server-confirmed).':'Chat handed to client; no packet write observed.','info');return {status,packet:tracked.packet};}
 async gameMenu(id,input){
  this.account(id);
  const s=this.sessions.get(id);
  Health.ready(this,s);
  const result=await GameMenu.act(s,input);
  Health.afterMove(this,s);
  return result;
 }
 liveMenu(id){
  this.account(id);
  const s=this.sessions.get(id);
  return {gameMenu:GameMenu.snapshot(s),status:s?.status||'STOPPED'};
 }
 profile(a,host){const s=this.sessions.get(a.id),c=s?.status==='ONLINE'?s.client:null,stat=this.stat(a.id);const extra=s?.since!=null?Math.max(0,this.now()-s.since):0;const onlineMs=stat.onlineMs+extra,runOnlineMs=stat.runOnlineMs+extra;const offlineMs=stat.firstStartedAt===null?null:Math.max(0,this.now()-stat.firstStartedAt-onlineMs);return {id:a.id,edition:a.edition,name:a.name,email:a.email,vpnSlot:validVpnSlot(a.vpnSlot),viewDistance:view(a),...recovery(a),bedrockInput:a.bedrockInput===true,sneak:a.sneak===true,proxy:a.proxy?{host:a.proxy.host,port:a.proxy.port,authenticated:!!a.proxy.username}:null,status:s?.status||'STOPPED',gameMenu:GameMenu.snapshot(s),player:nameFor(a,c?.username)||nameFor(a,a.player),referenceSimulationDistance:a.edition==='java'?referenceSimulationDistance(s?.host??host):null,simulationDistance:s?.sim??null,serverViewDistance:s?.serverView??V.reportDistance(c?.game?.serverViewDistance),sentViewDistance:s?.wireView??null,since:s?.since??null,retryAt:s?.retryAt??null,attempt:s?.attempt||0,signIn:this.signInState(a.id),stats:{health:clean(c?.health),food:clean(c?.food),ping:clean(c?.player?.ping),loadedChunks:a.edition==='bedrock'?null:loadedColumns(c),receivedChunks:a.edition==='bedrock'&&c?s.receivedChunks:null,dimension:c?.game?.dimension||s?.dimension||null,...stat,onlineMs,runOnlineMs,offlineMs,homePhase:s?.home?.phase||'idle',homeNextAt:s?.home?.nextAt??null}};}
 playerView(id,radius=16){const s=this.sessions.get(id);if(s?.status!=='ONLINE'||!s.client)throw Error('Bot is not online.');if(s.edition==='bedrock')throw Error('Textured player view is Java-only. Bedrock world decoding is not implemented.');const now=this.now();if(s.viewCache&&s.viewRadius===radius&&now-s.viewCache.time<2000)return s.viewCache;if(now-this.lastViewSample<750)throw Error('View sampling busy; retry shortly.');this.lastViewSample=now;s.viewRadius=radius;return s.viewCache=worldSnapshot(s.client,now,radius);}
 resources(){const now=Date.now();if(now-this.lastSample>=1000){const t=cpuTimes(),total=t.total-this.cpu.total;this.cpuPct=total>0?Math.max(0,Math.min(100,100*(1-(t.idle-this.cpu.idle)/total))):null;this.cpu=t;this.lastSample=now;}return {cpu:clean(this.cpuPct),ramUsed:os.totalmem()-os.freemem(),ramTotal:os.totalmem(),processRam:process.memoryUsage().rss,cores:cpuList().length,uptime:process.uptime(),platform:process.platform};}
 snapshot(){const d=this.store.read();return {accounts:d.accounts.map(a=>this.profile(a,d.settings[a.edition].host)),settings:{...d.settings,autoReconnect:true},resources:this.resources(),events:this.events,journalHealthy:!this.journal.failed,now:Date.now()};}
}
module.exports={Manager,officialUrl,view};
