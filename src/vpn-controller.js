'use strict';
const path=require('node:path'),http=require('node:http');const {Manager}=require('./manager');
const {RecoveryLedger}=require('./reliability');
const slots=[1,2,3,4,5];
function inactive(slot){try{return ['inactive','failed'].includes(require('node:child_process').execFileSync('systemctl',['show','-p','ActiveState','--value','dmvpn-worker@'+slot+'.service'],{encoding:'utf8',timeout:1500,stdio:['ignore','pipe','ignore']}).trim());}catch{return false;}}
function rpc(base,slot,op,p={}){return new Promise((resolve,reject)=>{const body=JSON.stringify({op,p});const req=http.request({socketPath:path.join(base,'vpn-workers',String(slot),'rpc.sock'),path:'/rpc',method:'POST',headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{let raw='';res.on('data',c=>{raw+=c;if(raw.length>8*1024*1024)req.destroy(Error('Worker response too large.'));});res.on('end',()=>{try{const r=JSON.parse(raw);if(!r.ok)throw Error(r.error);resolve(r.value);}catch(e){reject(e);}});});req.setTimeout(6500,()=>req.destroy(Error('VPN worker timed out.')));req.on('error',reject);req.end(body);});}
class VpnController {
 constructor(store,{call=rpc,managerDeps={},isInactive=inactive,admin=null}={}){this.admin=admin;this.isInactive=isInactive;this.store=store;this.local=new Manager(store,managerDeps);this.call=(slot,op,p)=>call(store.dir,slot,op,p);this.queue=Promise.resolve();this.last=new Map();this.sessions=new Map();this.generation=0;}
 serial(fn){const p=this.queue.then(fn);this.queue=p.catch(()=>{});return p;}
 account(id){return this.local.account(id);}
 async workerState(slot){try{const state=await this.call(slot,'state');this.last.set(slot,state);return state;}catch{return null;}}
 async collect(){return Promise.all(slots.map(slot=>this.workerState(slot)));}
 async current(a){if(!a.vpnSlot)return null;const w=await this.workerState(a.vpnSlot);if(!w){if(!this.isInactive(a.vpnSlot))throw Error('Selected worker unavailable; stop its worker service before editing.');return null;}return w.accounts.find(x=>x.id===a.id)||null;}
 add(input){return this.serial(()=>this.local.add(input));}
 update(id,input){return this.serial(async()=>{const a=this.account(id),slot=a.vpnSlot;let current=null;if(slot){const state=await this.workerState(slot);if(!state){if(!this.isInactive(slot))throw Error('Worker unavailable; stop its service before editing this profile.');}else current=state.accounts.find(x=>x.id===id);}if(current&&(current.status!=='STOPPED'||current.signIn.busy)&&(('vpnSlot'in input&&input.vpnSlot!==slot)||'proxy'in input||('bedrockInput'in input&&input.bedrockInput!==a.bedrockInput)))throw Error('Stop the bot and finish sign-in before changing its route.');if(input.proxy)throw Error('SOCKS5 is disabled in isolated VPN mode.');const result=this.local.update(id,input);if(current&&current.status!=='STOPPED')try{return await this.call(slot,'apply',{id,input});}catch{return {applied:false};}return result;});}
 remove(id){return this.serial(async()=>{const a=this.account(id);const p=await this.current(a);if(p&&(p.status!=='STOPPED'||p.signIn.busy))throw Error('Stop the bot and finish sign-in before removing.');return this.local.remove(id);});}
 settings(input){return this.serial(async()=>{const states=await this.collect();const old=this.store.read().settings;const targetChange=JSON.stringify(input.java)!==JSON.stringify(old.java)||input.bedrock&&JSON.stringify(input.bedrock)!==JSON.stringify(old.bedrock);if(targetChange&&states.some((s,i)=>s?s.accounts.some(a=>a.status!=='STOPPED'):!this.isInactive(i+1)&&this.store.read().accounts.some(a=>a.vpnSlot===i+1)))throw Error('Stop all bots before changing server endpoints.');if(this.admin){const V=require('./validation'),B=require('./bedrock');const j=input.java||{},b=input.bedrock||old.bedrock;const checked={java:{host:V.host(j.host),port:V.integer(j.port,1,65535,'Java port'),version:V.version(j.version||'')},bedrock:{host:V.host(b.host),port:V.integer(b.port,1,65535,'Bedrock port'),version:B.version(b.version)},autoReconnect:V.bool(input.autoReconnect)};if(!checked.java.version)throw Error('Set an explicit Java version.');await this.admin('targets',{owned:input.owned===true,settings:checked});input=checked;}this.local.settings(input);await Promise.allSettled(slots.map(slot=>this.call(slot,'settingsChanged')));});}
 manageVpn(op,params={}){if(!this.admin)throw Error('VPN dashboard setup service is unavailable.');if(!['status','upload','connect','disconnect'].includes(op))throw Error('Unsupported VPN operation.');return this.serial(async()=>{if(op==='disconnect'){this.generation++;try{await this.stopSlot(params.slot);}catch(e){if(!this.isInactive(params.slot)&&!['ECONNREFUSED','ENOENT'].includes(e.code))throw e;}}return this.admin(op,params);});}
 start(id){return this.serial(async()=>{const a=this.account(id);if(!slots.includes(a.vpnSlot))throw Error('Select and save a VPN before starting this bot.');if(this.local.jobs.get(id)?.busy)throw Error('Finish Microsoft sign-in before starting.');try{await this.call(a.vpnSlot,'start',{id});}catch(e){if(['ENOENT','ECONNREFUSED','EPIPE','EACCES','EPERM'].includes(e.code))throw Error('Selected VPN worker is not available. Check its service.');throw e;}});}
 stop(id){return this.serial(async()=>{const a=this.account(id);if(a.vpnSlot){
   try{await this.call(a.vpnSlot,'stop',{id});}
   catch(e){
    this.stopMarker(a);
    if(!this.isInactive(a.vpnSlot))throw Error('Stop saved. Worker unavailable to confirm disconnect.');
   }
  }});}
 stopMarker(a){
  const dir=path.join(this.store.dir,'vpn-workers',String(a.vpnSlot));
  new RecoveryLedger(dir).requestStop(a.id);
 }
 async stopSlot(slot){
  try{return await this.call(slot,'stopAll');}
  catch(e){
   for(const a of this.store.read().accounts)if(a.vpnSlot===slot)this.stopMarker(a);
   throw e;
  }
 }
 async stopAll(){this.generation++;return this.serial(async()=>{const results=await Promise.allSettled(slots.map(slot=>this.stopSlot(slot)));if(results.some((r,i)=>r.status==='rejected'&&!this.isInactive(i+1)&&this.store.read().accounts.some(a=>a.vpnSlot===i+1)))throw Error('One or more workers could not confirm stop. Stop the affected worker services on the VPS.');return results;});}
 async startMany(ids){const gen=this.generation,results=[];for(const id of new Set(ids)){if(gen!==this.generation)break;try{await this.start(id);results.push({id,ok:true});}catch(e){results.push({id,ok:false,error:e.message});}if(gen===this.generation)await new Promise(r=>setTimeout(r,1000));}return results;}
 signIn(id){return this.serial(async()=>{const a=this.account(id),p=await this.current(a);if(p&&p.status!=='STOPPED')throw Error('Stop the bot first.');this.local.signIn(id);});}
 async signInState(id,code=false){const a=this.account(id),local=this.local.signInState(id,code);if(local.busy||!a.vpnSlot)return local;try{const remote=await this.call(a.vpnSlot,'signInState',{id});return remote.busy||remote.status==='SIGNED_IN'||local.status==='IDLE'?remote:local;}catch{return local;}}
 async liveMenu(id){
  const a=this.account(id);
  if(!a.vpnSlot)return {gameMenu:null,status:'STOPPED'};
  return this.call(a.vpnSlot,'liveMenu',{id});
 }
 async getChat(id){const a=this.account(id);return a.vpnSlot?await this.call(a.vpnSlot,'chat',{id}):[];}
 async send(id,message){const a=this.account(id);if(!a.vpnSlot)throw Error('No VPN selected.');return this.call(a.vpnSlot,'send',{id,message});}
 async gameMenu(id,input){const a=this.account(id);if(!a.vpnSlot)throw Error('No VPN selected.');return this.call(a.vpnSlot,'menu',{id,input});}
 async playerView(id,radius){const a=this.account(id);if(!a.vpnSlot)throw Error('No VPN selected.');return this.call(a.vpnSlot,'view',{id,radius});}
 async assetActive(version){return (await this.collect()).some(s=>s?.versions.includes(version));}
 pendingProgress(a,settings){
  if(!a.vpnSlot)return false;
  try{
   const ledger=new RecoveryLedger(path.join(this.store.dir,'vpn-workers',String(a.vpnSlot)));
   const saved=ledger.pending()[a.id];
   return !ledger.stopped(a.id)&&ledger.matches(saved,a,settings[a.edition])?saved:null;
  }catch{return false;}
 }
 async snapshot(){const states=await this.collect(),base=this.local.snapshot();const found=new Map();for(const [i,s] of states.entries())if(s)for(const a of s.accounts)if(a.vpnSlot===i+1)found.set((i+1)+":"+a.id,a);base.accounts=base.accounts.map(a=>{const r=found.get(a.vpnSlot+":"+a.id);if(r){if(r.player&&r.player!==a.player)try{this.local.rememberPlayer(a.id,r.player);}catch{}return {...r,signIn:a.signIn.busy||r.signIn.status==='IDLE'&&a.signIn.status!=='IDLE'?a.signIn:r.signIn};}
   const saved=this.pendingProgress(a,base.settings);
   const last=this.last.get(a.vpnSlot)?.accounts.find(x=>x.id===a.id&&x.status!=='STOPPED');
   if(saved||(last&&!this.isInactive(a.vpnSlot))){
    const cached=last?.stats||{};
    const stats={...a.stats};
    for(const name of ['runOnlineMs','onlineMs','firstStartedAt','homeRetries','maintenancePending']){
     stats[name]=cached[name]??saved?.[name]??stats[name];
    }
    stats.recoveryStatus='Waiting for the worker';
    return {...a,status:'WORKER_UNAVAILABLE',stats};
   }
   return a;});base.vpnInterfaces=states.map((s,i)=>({name:'tun'+i,present:!!s&&(s.ready.java||s.ready.bedrock),addresses:s?.addresses||[],ready:s?.ready||{java:false,bedrock:false}}));base.events=[...base.events,...states.flatMap(s=>s?.events||[])].sort((a,b)=>b.time-a.time).slice(0,200).map(e=>({...e,seq:e.time*1000+(e.seq%1000)}));base.journalHealthy=base.journalHealthy&&states.every(s=>!s||s.journalHealthy);return base;}
}
module.exports={VpnController,rpc};
