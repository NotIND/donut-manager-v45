'use strict';
// Run the shipped dashboard code against a small in-memory DOM and fake API.
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const app=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
class Element {
 constructor(tag,id){
  this.tag=tag;this.id=id;this.children=[];this.value='';this.dataset={};this.classList={add(){},toggle(){}};
  this.events={};this.open=false;
 }
 append(...items){this.children.push(...items);}
 get options(){return this.children;}
 setAttribute(key,val){this[key]=val;}
 addEventListener(key,fn){this.events[key]=fn;}
 replaceChildren(...items){this.children=items;}
 contains(){return false;}
 showModal(){this.open=true;}
 close(){this.open=false;this.events.close?.();}
 querySelectorAll(tag){return this.children.filter(n=>n.tag===tag);}
}
async function dashboard(){
 const dom=new Map([...html.matchAll(/<([a-z0-9]+) [^>]*?\bid="([^"]+)"/g)].map(([,tag,id])=>[id,new Element(tag,id)]));
 const get=id=>{assert.ok(dom.has(id),id+' missing in index');return dom.get(id);};
 get('filter').value='ALL';
 const document={getElementById:get,createElement:t=>new Element(t),createTextNode:t=>t,
  querySelectorAll:q=>q==='dialog[open]'?[...dom.values()].filter(n=>n.open):[],
  querySelector:()=>new Element('div')};
 const accounts=['java','bedrock'].map((edition,i)=>({id:'id'+i,edition,status:'ONLINE',name:'P'+i,email:'test@example.invalid',
  stats:{},signIn:{status:'SIGNED_IN'},gameMenu:null,reconnectLimit:-1,viewDistance:12}));
 const state={accounts,settings:{java:{},bedrock:{}},resources:{ramUsed:1,ramTotal:4,processRam:0},events:[]};
 const calls=[],menu={};
 let blocked=null;
 const fetch=async(route,opts)=>{
  const body=opts.body?JSON.parse(opts.body):{};
  if(opts.method==='POST')calls.push({route,body});
  let value={};
  if(route==='/api/state'){value=structuredClone(state);if(blocked)await blocked;}
  if(route.endsWith('/chat'))value=opts.method==='POST'?{status:'submitted',packet:'command_request'}:{messages:[]};
  if(route.endsWith('/menu')){
   const id=route.split('/')[3];
   if(opts.method==='POST')delete menu[id];
   value={status:'ONLINE',gameMenu:menu[id]||null};
  }
  return {ok:true,json:async()=>value};
 };
 const ctx=vm.createContext({document,window:{addEventListener(){}},fetch,setInterval(){},setTimeout,clearTimeout,AbortController});
 vm.runInContext(app,ctx);
 await new Promise(setImmediate);
 assert.equal(get('accounts').children.length,2);
 assert.equal(get('connection').textContent,'Connected');
 return {get,menu,calls,ctx,block:()=>{let resolve;blocked=new Promise(r=>resolve=r);return resolve;}};
}
test('selected chat opens the correct server form even while the full dashboard is waiting',async()=>{
 const {get,menu,calls,ctx,block}=await dashboard();
 ctx.openChat('id1');get('chatMessage').value='/home';
 const release=block(),slow=ctx.refresh();
 menu.id1={kind:'bedrock',title:'Farm',buttons:['Teleport'],token:'bedrock1'};
 await get('chatForm').events.submit({preventDefault(){}});
 await new Promise(setImmediate);
 assert.equal(get('gameMenuDialog').open,true);
 assert.equal(get('gameMenuTitle').textContent,'Farm');
 release();await slow;
 assert.equal(get('gameMenuTitle').textContent,'Farm');
 assert.equal(get('gameMenuDialog').open,true);
 await get('gameMenuItems').children[0].events.click();
 assert.equal(calls.length,2);
 assert.deepEqual(calls[0],{route:'/api/accounts/id1/chat',body:{message:'/home'}});
 assert.deepEqual(calls[1],{route:'/api/accounts/id1/menu',body:{token:'bedrock1',action:'click',index:0}});
 assert.equal(get('gameMenuDialog').open,false);
});
test('hiding one menu cannot suppress a replacement and the slot index is preserved',async()=>{
 const {get,menu,calls,ctx}=await dashboard();ctx.openChat('id0');
 const slots=Array.from({length:54},(_,index)=>index===53?{index,name:'Farm',count:1,item:'bed'}:{index});
 menu.id0={kind:'java',title:'Home',token:'old',rev:'r',slots};
 await ctx.pollMenu();ctx.hideGameMenu();await ctx.pollMenu();assert.equal(get('gameMenuDialog').open,false);
 menu.id0={...menu.id0,token:'new'};
 await ctx.pollMenu();assert.equal(get('gameMenuDialog').open,true);
 await get('gameMenuItems').children[53].events.click();
 assert.equal(calls.length,1);assert.equal(calls[0].body.index,53);assert.equal(calls[0].body.token,'new');
});
test('online this run shows accumulated time and maintenance feedback while the connection changes',async()=>{
 const {get,ctx}=await dashboard();
 vm.runInContext(`
 const firstCard=account('id0');
 firstCard.since=Date.now();
 Object.assign(firstCard.stats,{onlineMs:7200000,runOnlineMs:3600000,firstStartedAt:1,
  maintenancePending:true,recoveryStatus:'Maintenance active. Waiting to retry home.',homeNextAt:Date.now()+30000});
 render();`,ctx);
 const card=get('accounts').children[0];
 const time=card.children[3].children[2].children[1];
 assert.equal(time.textContent,'1h 0m 0s');
 const maintenance=card.children.find(e=>e.className==='maintenance-state');
 assert.equal(maintenance.hidden,false);assert.match(maintenance.textContent,/Maintenance active/);
 vm.runInContext("firstCard.status='RECONNECT_WAIT';firstCard.since=null;render()",ctx);
 assert.equal(time.textContent,'1h 0m 0s');
 vm.runInContext("firstCard.status='ONLINE';firstCard.stats.runOnlineMs+=5000;firstCard.stats.maintenancePending=false;render()",ctx);
 assert.equal(time.textContent,'1h 0m 5s');assert.equal(maintenance.hidden,true);
});
