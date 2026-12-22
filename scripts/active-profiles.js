'use strict';
// Versions 4.2/4.3 did not persist healthy sessions. Snapshot IDs before
// maintenance, restricted to the assigned worker and configured target.
const {Store}=require('../src/store');
const {RecoveryLedger}=require('../src/reliability');
const {rpc}=require('../src/vpn-controller');
const path=require('node:path'),fs=require('node:fs');
const [action,dir,...args]=process.argv.slice(2);
const data=new Store(dir).read();
async function main(){
 if(action==='capture-timers'){
  const timers=[];
  for(const slot of args.map(Number)){
   const state=await rpc(dir,slot,'state');
   for(const a of state.accounts){
    if(!['ONLINE','CONNECTING','RECONNECT_WAIT'].includes(a.status))continue;
    if(!data.accounts.some(x=>x.id===a.id&&x.vpnSlot===slot))continue;
    const {onlineMs,firstStartedAt}=a.stats||{};
    if(Number.isSafeInteger(onlineMs)&&onlineMs>=0&&Number.isSafeInteger(firstStartedAt))
     timers.push({id:a.id,slot,onlineMs,firstStartedAt});
   }
  }
  console.log(JSON.stringify(timers));
 }else if(action==='seed-timers'){
  // 4.4 kept its total only in memory. Only extend an existing, still-authorized record.
  for(const row of JSON.parse(args[0])){
   if(![1,2,3,4,5].includes(row.slot)||!Number.isSafeInteger(row.onlineMs)||row.onlineMs<0||
      !Number.isSafeInteger(row.firstStartedAt))continue;
   const a=data.accounts.find(x=>x.id===row.id&&x.vpnSlot===row.slot);
   if(!a)continue;
   const t=data.settings[a.edition];
   const ledger=new RecoveryLedger(path.join(dir,'vpn-workers',String(row.slot)));
   const r=ledger.pending()[a.id];
   if(ledger.stopped(a.id)||!ledger.matches(r,a,t)||r.runOnlineMs!=null)continue;
   ledger.set(a,t,r.attempt,r.failures,r.retryAt,{
    firstStartedAt:row.firstStartedAt,runOnlineMs:row.onlineMs,onlineMs:row.onlineMs
   });
  }
 }else if(action==='capture'){
  const ids=[];
  for(const slot of args.map(Number)){
   const state=await rpc(dir,slot,'state');
   for(const a of state.accounts){
    if(['ONLINE','CONNECTING','RECONNECT_WAIT'].includes(a.status)&&
       data.accounts.some(x=>x.id===a.id&&x.vpnSlot===slot))ids.push(a.id);
   }
  }
  console.log(JSON.stringify(ids));
 }else if(action==='seed'){
  for(const a of data.accounts){
   if(!args.includes(a.id)||![1,2,3,4,5].includes(a.vpnSlot))continue;
   const worker=path.join(dir,'vpn-workers',String(a.vpnSlot));
   fs.mkdirSync(worker,{recursive:true,mode:0o700});
   const ledger=new RecoveryLedger(worker);
   if(!ledger.stopped(a.id))ledger.set(a,data.settings[a.edition],0);
  }
 }else if(action==='resume-legacy'){
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  let remaining=data.accounts.filter(a=>args.includes(a.id));
  for(let i=0;i<15&&remaining.length;i++){
   remaining=(await Promise.all(remaining.map(async a=>{
    try{
     const state=await rpc(dir,a.vpnSlot,'state');
     if(state.accounts.find(x=>x.id===a.id)?.status==='STOPPED')await rpc(dir,a.vpnSlot,'start',{id:a.id});
     return null;
    }catch{return a;}
   }))).filter(Boolean);
   if(remaining.length)await wait(2000);
  }
  if(remaining.length)console.warn('Some legacy sessions need manual Start. Check VPN status.');
 }else throw Error('Unknown migration operation');
}
main().catch(e=>{console.error('Could not process active profile list:',e.message);process.exitCode=1;});
