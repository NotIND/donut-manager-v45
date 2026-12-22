'use strict';
// Worker runs inside exactly one administrator-provisioned Linux network namespace.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),http=require('node:http');
const {execFileSync}=require('node:child_process');
const {Store}=require('./store'),{Manager}=require('./manager');
const {RecoveryLedger}=require('./reliability');
const slots=[1,2,3,4,5];
function readApproved(file='/etc/donut-vpn/owned-server.json'){
 const stat=fs.statSync(file);if(stat.uid!==0||(stat.mode&0o022))throw Error('Owned-server configuration must be root-owned and not writable by other users.');
 const cfg=JSON.parse(fs.readFileSync(file,'utf8'));
 for(const k of ['java','bedrock'])if(cfg[k]){const e=cfg[k];require('./validation').host(e.host);const addresses=e.addresses||[e.host];if(!Array.isArray(addresses)||!addresses.length||addresses.length>16||!addresses.every(a=>net.isIPv4(a))||!Number.isInteger(e.port)||e.port<1||e.port>65535)throw Error('Invalid approved IPv4 address list or port. Save server settings again.');}
 return cfg;
}
function temporaryRoute(message){return Object.assign(Error(message),{code:'VPN_ROUTE_TEMPORARY'});}
function guard(slot,account,target,cfg,deps={}){
 if(account.vpnSlot!==slot)throw Error('Incorrect VPN worker.');
 if(account.proxy)throw Error('SOCKS5 is not supported in isolated VPN mode. Remove it first.');
 const approved=cfg[account.edition];if(!approved||target.host!==approved.host||target.port!==approved.port)throw Error('Only the administrator-approved owned-server endpoint is enabled.');
 if(account.edition==='java'&&!target.version)throw Error('Set an explicit Java version for the owned server.');
 const interfaces=(deps.interfaces||os.networkInterfaces)();
 if(!interfaces.tun0?.some(a=>!a.internal&&net.isIPv4(a.address)))throw temporaryRoute('Selected VPN tunnel is down.');
 const run=deps.run||((args)=>execFileSync('ip',args,{encoding:'utf8',timeout:2000,stdio:['ignore','pipe','ignore']}));
 for(const addr of approved.addresses||[approved.host]){let route;try{route=JSON.parse(run(['-j','-4','route','get',addr]))[0];}catch{throw temporaryRoute('No usable VPN route.');}
 if(route?.dev!=='tun0')throw temporaryRoute('Selected VPN does not route to the approved server.');}
 return true;
}
function javaOptions(options,approved){if(!approved||net.isIPv4(options.host))return options;const addrs=approved.addresses;if(!addrs?.length)throw Error('No pinned server IPv4. Save server settings again.');return {...options,host:addrs[0],fakeHost:options.host};}
function worker({slot,base,approved,managerDeps={}}){
 const dir=path.join(base,'vpn-workers',String(slot));fs.mkdirSync(dir,{recursive:true,mode:0o700});const backing=new Store(base),players=new Map();
 // All persistent account changes are made by the controller; workers only read.
 const store={dir,read(){const d=backing.read();d.accounts=d.accounts.filter(a=>a.vpnSlot===slot).map(a=>({...a,player:players.get(a.id)||a.player}));return d;},write(){throw Error('Worker store is read-only.');}};
 const createJava=managerDeps.createBot||((o)=>require('mineflayer').createBot(o));
 const m=new Manager(store,{recoveryLedger:new RecoveryLedger(dir),...managerDeps,createBot:o=>createJava(javaOptions(o,approved.java)),vpnGuard:(a,t)=>guard(slot,a,t,approved,managerDeps.routeDeps)});
 m.authDir=id=>path.join(base,'auth',id,m.account(id).edition);
 m.rememberPlayer=(id,name)=>{m.account(id);if(typeof name==='string'&&name.length<=32)players.set(id,name);};
 // Reuse route lookups only within one monitoring pass. New connections
 // always validate the selected route independently before dialing.
 function routesForPass(){
  const cache=new Map();
  const run=managerDeps.routeDeps?.run||((args)=>execFileSync('ip',args,{encoding:'utf8',timeout:2000,stdio:['ignore','pipe','ignore']}));
  return {...managerDeps.routeDeps,run(args){
   const address=args.at(-1);
   if(!cache.has(address))cache.set(address,run(args));
   return cache.get(address);
  }};
 }
 let lastReady=null;
 function checkRoutes(){
  lastReady=null;
  const routes=routesForPass();
  for(const id of [...m.sessions.keys()]){
   try{
    if(m.ledger.stopped(id)){m.stop(id);continue;}
    const d=m.store.read(),a=m.account(id,d);
    guard(slot,a,d.settings[a.edition],approved,routes);
   }catch(e){
    if(e?.code==='VPN_ROUTE_TEMPORARY')m.pauseForRoute(id);
    else{m.log(id,'VPN approval or profile invalid. Bot stopped.','warning');m.stop(id);}
   }
  }
 }
 function state(){
  const snap=m.snapshot(),settings=snap.settings;
  const addresses=((managerDeps.routeDeps?.interfaces||os.networkInterfaces)().tun0||[]).filter(a=>net.isIPv4(a.address)).map(a=>a.address);
  const signature=JSON.stringify([addresses,settings]);
  if(!lastReady||lastReady.signature!==signature||Date.now()-lastReady.time>=3000){
   const ready={},routes=routesForPass();
   for(const edition of ['java','bedrock']){
    try{guard(slot,{edition,vpnSlot:slot},settings[edition],approved,routes);ready[edition]=true;}
    catch{ready[edition]=false;}
   }
   lastReady={ready,signature,time:Date.now()};
  }
  return {accounts:snap.accounts,events:snap.events,journalHealthy:snap.journalHealthy,
    ready:lastReady.ready,addresses,versions:[...m.sessions.values()].filter(s=>s.status==='ONLINE'&&s.edition!=='bedrock').map(s=>s.client?.version||settings.java.version)};
 }
 function invoke(op,p){if(op==='state')return state();if(op==='stopAll'){m.stopAll();return true;}if(op==='settingsChanged')return true;const id=p.id;m.account(id);if(op==='start'){m.start(id);return true;}if(op==='stop'){m.stop(id);return true;}if(op==='signInState')return m.signInState(id,true);if(op==='liveMenu')return m.liveMenu(id);if(op==='chat')return m.chats.get(id)||[];if(op==='send')return m.send(id,p.message);if(op==='view')return m.playerView(id,p.radius);if(op==='menu')return m.gameMenu(id,p.input);if(op==='apply')return m.applyPreference(id,p.input);throw Error('Unknown worker operation.');}
 const server=http.createServer(async(req,res)=>{res.setHeader('Content-Type','application/json');try{if(req.method!=='POST'||req.url!=='/rpc')throw Error('Invalid RPC.');let raw='';for await(const c of req){raw+=c;if(raw.length>65536)throw Error('RPC request too large.');}const {op,p={}}=JSON.parse(raw);res.end(JSON.stringify({ok:true,value:await invoke(op,p)}));}catch(e){res.end(JSON.stringify({ok:false,error:String(e.message).slice(0,300)}));}});
 return {server,m,invoke,checkRoutes};
}
function verifyNamespace(slot,io=fs){
 if(process.platform!=='linux')throw Error('Worker requires Linux.');
 const ownNS=io.statSync('/proc/self/ns/net',{bigint:true}),proof='/run/dmvpn-worker-check/'+slot,st=io.statSync(proof);
 if(st.uid!==0||(st.mode&0o022)||!st.isFile())throw Error('Invalid namespace identity file.');
 const expected=io.readFileSync(proof,'utf8').trim();
 if(String(ownNS.dev)+':'+String(ownNS.ino)!==expected)throw Error('Worker namespace does not match slot.');
 return true;
}
function main(){const slot=Number(process.argv[2]);if(!slots.includes(slot))throw Error('Invalid VPN slot.');const base=path.resolve(__dirname,'../data'),sock=path.join(base,'vpn-workers',String(slot),'rpc.sock'),approved=readApproved();verifyNamespace(slot);const {server,m,checkRoutes}=worker({slot,base,approved});const monitor=setInterval(checkRoutes,5000);monitor.unref();try{fs.unlinkSync(sock);}catch(e){if(e.code!=='ENOENT')throw e;}process.umask(0o077);server.listen(sock,()=>{fs.chmodSync(sock,0o600);try{m.restoreRetries();}catch(e){console.error('Retry journal recovery stopped:',String(e.message).slice(0,150));}});const close=()=>{clearInterval(monitor);m.shutdown();server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),2500).unref();};process.on('SIGTERM',close);process.on('SIGINT',close);}
if(require.main===module)try{main();}catch(e){console.error(e.message);process.exitCode=1;}
module.exports={worker,guard,readApproved,javaOptions,verifyNamespace};
