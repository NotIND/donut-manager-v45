'use strict';
// Manual, session-scoped interface. Never auto-click a server menu.
const crypto=require('node:crypto');
const X=require('./menu-extra');
const token=()=>crypto.randomUUID();
const ids=new WeakMap();
const clean=s=>String(s??'').replace(/§[0-9a-fklmnor]/gi,'').slice(0,1000);
function label(v,depth=0){
 if(depth>8||v==null)return '';
 if(typeof v==='string'){if(v.startsWith('{')||v.startsWith('[')||v.startsWith('"'))try{return label(JSON.parse(v),depth+1);}catch{}return clean(v);}
 if(Array.isArray(v))return clean(v.slice(0,30).map(x=>label(x,depth+1)).join(''));
 if(typeof v!=='object')return '';
 // NBT tags and chat components, without evaluating click/hover actions.
 if(v.type&&Object.hasOwn(v,'value'))return label(v.value,depth+1);
 return clean(label(v.text??v.translate??'',depth+1)+label(v.extra??[],depth+1));
}
function itemLabel(item){
 const comp=Array.isArray(item.components)?item.components.find(c=>['custom_name','item_name','minecraft:custom_name','minecraft:item_name'].includes(c.type)):null;
 const nbt=item.nbt?.value?.display?.value;
 return label(item.customName??comp?.data??nbt?.Name)||clean(item.displayName||item.name||'Item');
}
function itemLore(item){const comp=Array.isArray(item.components)?item.components.find(c=>['lore','minecraft:lore'].includes(c.type)):null;const raw=item.customLore??comp?.data??item.nbt?.value?.display?.value?.Lore?.value?.value;return (Array.isArray(raw)?raw:[]).slice(0,10).map(x=>label(x)).filter(Boolean);}
function formPacket(p){
 if(!Number.isInteger(p?.form_id)||p.form_id<0||p.form_id>0xffffffff)return null;
 const data=Buffer.isBuffer(p.data)?p.data.toString('utf8'):p.data;
 let f;try{if(typeof data==='string'){if(data.length>65536)return null;f=JSON.parse(data);}else if(data&&typeof data==='object'&&JSON.stringify(data).length<=65536)f=data;else return null;}catch{return null;}
 if(!f||typeof f!=='object')return null;
 const base={token:token(),formId:p.form_id,kind:'bedrock',title:clean(f.title||'Server form'),content:clean(f.content),type:f.type};
 if(f.type==='custom_form'){const fields=X.fieldsFor(f.content);if(fields)return {...base,buttons:[],fields,content:''};}
 if(f.type==='modal'&&typeof f.button1==='string'&&typeof f.button2==='string')return {...base,buttons:[clean(f.button1),clean(f.button2)]};
 if(f.type==='form'&&Array.isArray(f.buttons)&&f.buttons.length<=100&&f.buttons.every(b=>typeof b?.text==='string'))return {...base,buttons:f.buttons.map(b=>clean(b.text))};
 return {...base,buttons:[],content:'Unsupported form type. Close it or use the official game client.'};
}
function attach(s,c,current,notify=()=>{}){
 if(s.edition==='bedrock'){
  const seen=new WeakSet();const receive=p=>{if(!current()||!p||typeof p!=='object'||seen.has(p))return;seen.add(p);s.gameForm=formPacket(p);if(s.gameForm){clearTimeout(s.closeTimer);s.bedContainer=null;notify('Bedrock form received ('+s.gameForm.type+').');}else notify('Bedrock form packet received but malformed or unsupported.');};
  c.on('modal_form_request',receive);
  c.on('packet',(p,m)=>{const d=p?.data??p;const name=d?.name??m?.name;if(name==='modal_form_request')receive(d?.params??p);});
  X.attachBedrock(s,c,current,notify,label);return;
 }
 c.on('windowOpen',()=>{if(current()){s.javaDialog=null;notify('Java inventory menu opened.');}});
 c.on('windowClose',()=>{if(current()){s.afterMenu?.();notify('Java inventory menu closed.');}});
 c.on('respawn',()=>{if(current()){s.javaDialog=null;s.afterMenu?.();}});
 c._client?.on('packet',(p,m)=>{if(!current())return;if(['window_items','set_slot'].includes(m?.name)&&c.currentWindow&&p?.windowId===c.currentWindow.id){
   s.javaUpdate=(s.javaUpdate||0)+1;
  }
  if(m?.name==='show_dialog'){try{s.javaDialog=X.dialogPacket(p,label);notify('Java dialog received.');}catch{notify('Java dialog could not be interpreted.');}}else if(m?.name==='clear_dialog'){s.javaDialog=null;s.afterMenu?.();}else if(['open_window','open_screen','open_horse_window'].includes(m?.name))notify('Java server menu packet received: '+m.name);});
}
// Invalid inventory data must never leave clickable stale stacks on screen.
function invalidateInventory(s){s.bedCursor=null;s.bedCursorRev=(s.bedCursorRev??0)+1;clearTimeout(s.stackTimer);s.bedPending=null;if(s.bedContainer){s.bedContainer.slots=[];s.bedContainer.source=null;s.bedContainer.counter++;}}
function snapshot(s){
 if(s?.status!=='ONLINE'||!s.client)return null;
 if(s.edition==='bedrock'){const f=s.gameForm;if(!f)return X.containerView(s,label);const {formId,...view}=f;return view;}
 if(s.javaDialog)return X.dialogView(s.javaDialog);
 const w=s.client.currentWindow;if(!w||!Array.isArray(w.slots)||!Number.isInteger(w.inventoryStart)||w.inventoryStart<1||w.inventoryStart>108)return null;
 if(!ids.has(w))ids.set(w,token());
 const slots=Array.from({length:Math.min(w.inventoryStart,w.slots.length)},(_,index)=>{const i=w.slots[index];return i?{index,name:itemLabel(i).slice(0,160),item:clean(i.name).slice(0,80),count:Number.isSafeInteger(i.count)?i.count:1,lore:itemLore(i).slice(0,4).map(x=>x.slice(0,240))}:{index};});
 const title=label(w.title)||'Server inventory';const rev=crypto.createHash('sha256').update(JSON.stringify([title,slots,s.javaUpdate||0])).digest('hex');
 return {kind:'java',token:ids.get(w),rev,title,slots};
}
function formResponse(form,action,index,values){
 if(action==='close')return {form_id:form.formId,has_response_data:false,has_cancel_reason:true,cancel_reason:'closed'};
 if(action==='submit'&&form.type==='custom_form'&&form.fields)return {form_id:form.formId,has_response_data:true,data:JSON.stringify(X.fieldValues(form.fields,values)),has_cancel_reason:false};
 if(action!=='click'||!['modal','form'].includes(form.type)||!Number.isInteger(index)||index<0||index>=form.buttons.length)throw Error('Invalid form button.');
 return {form_id:form.formId,has_response_data:true,data:JSON.stringify(form.type==='modal'?index===0:index),has_cancel_reason:false};
}
async function act(s,input){
 const v=snapshot(s);if(!v||typeof input?.token!=='string'||input.token!==v.token)throw Error('Menu closed or changed. Refresh before clicking.');
 if(s.gameMenuBusy)throw Error('A menu action is already pending.');
 const c=s.client;
 if(v.kind==='dialog')return X.dialogAct(s,input);
 if(v.kind==='bedrock-container')return X.containerAct(s,input,label);
 if(v.kind==='bedrock'){
  const form=s.gameForm,packet=formResponse(form,input.action,input.index,input.values);if(c.serializer?.createPacketBuffer){const bytes=c.serializer.createPacketBuffer({name:'modal_form_response',params:packet});if(!Buffer.isBuffer(bytes)||!bytes.length)throw Error('Form response could not be encoded.');}s.gameForm=null; // consume before submitting; never auto-resend
  c.queue('modal_form_response',packet);return {status:'submitted'};
 }
 if(input.rev!==v.rev)throw Error('Menu contents changed. Refresh before clicking.');
 if(input.action==='click'&&s.lastMenuClick===v.token+':'+v.rev)throw Error('Action already submitted for this menu state. Wait for a server update or close the menu.');
 if(input.action!=='close'&&(input.action!=='click'||!Number.isInteger(input.index)||!v.slots[input.index]?.name))throw Error('Select an occupied server-menu slot.');
 const w=c.currentWindow;s.gameMenuBusy=true;
 let timer;
 try{
  const timeout=new Promise((_,reject)=>{
   s.abortMenu=()=>reject(Error('Menu closed with the connection.'));
   timer=setTimeout(()=>{
    reject(Error('Menu action timed out. Check the result before trying again.'));
    s.onStall?.('Java menu action stalled. Reconnecting.');
   },5000);
  });
  if(input.action==='click')s.lastMenuClick=v.token+':'+v.rev;
  const action=input.action==='close'?c.closeWindow(w):c.clickWindow(input.index,0,0);
  await Promise.race([action,timeout]);
  return {status:'submitted'};
 }finally{
  clearTimeout(timer);
  s.abortMenu=null;
  s.gameMenuBusy=false;
 }
}
module.exports={invalidateInventory,attach,snapshot,act,formPacket,formResponse,label};
