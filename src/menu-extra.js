'use strict';
const crypto=require('node:crypto');
const Click=require('./custom-click');
const token=()=>crypto.randomUUID();
const clean=v=>typeof v==='string'?v.replace(/§[0-9a-fklmnor]/gi,'').slice(0,1000):'';
const short=v=>clean(v).slice(0,200);
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
// Decode NBT wrappers without executing any component action.
function unwrap(x,depth=0){if(depth>24||x==null)return null;if(Array.isArray(x))return x.slice(0,128).map(v=>unwrap(v,depth+1));if(typeof x!=='object')return x;if(['compound','list','string','byte','short','int','float','double','long'].includes(x.type)&&Object.hasOwn(x,'value')){if(x.type==='list')return unwrap(x.value?.value??x.value,depth+1);return unwrap(x.value,depth+1);}const o=Object.create(null);for(const [k,v] of Object.entries(x).slice(0,128))if(!['__proto__','constructor','prototype'].includes(k))o[k]=unwrap(v,depth+1);return o;}
// Keep raw NBT nodes for callbacks: unwrapping them would lose numeric and array types.
function obj(v){return v?.type==='compound'?v.value:v;}
function rawList(v){if(Array.isArray(v))return v;if(v?.type==='list'&&Array.isArray(v.value?.value))return v.value.value.map(x=>({type:v.value.type,value:x}));return [];}
function rawDefinition(p){let r=p?.dialog??p?.value??p;for(let i=0;i<8;i++){const o=obj(r);if(o?.title!==undefined)return o;const n=o?.data??o?.dialog??o?.value;if(!n||n===r)break;r=n;}return obj(r);}
function dialogPacket(p,label){let d=unwrap(p?.dialog??p?.value??p);if(d?.type==='inline'||d?.type==='direct')d=d.value??d.data??d.dialog;if(d?.data&&typeof d.data==='object'&&!d.title)d=d.data;if(d?.value&&typeof d.value==='object'&&!d.title)d=d.value;const raw=rawDefinition(p);const type=typeof d?.type==='string'?d.type.replace(/^minecraft:/,''):'';const base={kind:'dialog',token:token(),title:label(d?.title)||'Java dialog',content:'',buttons:[],actions:[],allowClose:d?.can_close_with_escape!==false&&d?.can_close_with_escape!==0,after:d?.after_action??'close'};
 if(!d||!['confirmation','multi_action','notice'].includes(type))return {...base,content:'Unsupported dialog definition or registry reference.'};
 base.content=(Array.isArray(d.body)?d.body:d.body?[d.body]:[]).map(b=>label(b?.contents??b?.description??b?.text??b)).filter(Boolean).join('\n').slice(0,2000);
 const controls=type==='confirmation'?[d.yes,d.no]:type==='notice'?[d.action??{label:'Done'}]:Array.isArray(d.actions)?d.actions.slice(0,100):[];
 const rawControls=type==='confirmation'?[raw?.yes,raw?.no]:type==='notice'?[raw?.action]:rawList(raw?.actions);
 const hasInputs=Array.isArray(d.inputs)&&d.inputs.length>0;
 for(let i=0;i<controls.length;i++){const b=controls[i],name=label(b?.label);if(!name)continue;const a=b.action;const ra=obj(obj(rawControls[i])?.action);const kind=typeof a?.type==='string'?a.type.replace(/^minecraft:/,''):'';let action=null;
 if(!hasInputs){if(!a)action={kind:'dismiss'};else if(kind==='run_command'&&typeof a.command==='string'&&a.command.length<=256&&!/[\x00-\x1f\x7f]/.test(a.command))action={kind:'command',command:a.command.startsWith('/')?a.command:'/'+a.command};
 else if(['custom','dynamic/custom'].includes(kind)&&Click.identifier(a.id)){const data=kind==='custom'?ra?.payload:ra?.additions??{type:'compound',value:{}};if((data==null&&kind==='custom'&&a.payload==null)||(typeof data?.type==='string'&&Object.hasOwn(data,'value')))action={kind:'callback',id:a.id,payload:data??null};}}
 base.buttons.push(name.slice(0,200));base.actions.push(action);}
 if(hasInputs)base.content+='\nThis dialog contains unsupported Java input fields.';else if(base.actions.some(a=>!a))base.content+='\nSome server action types are not supported yet.';
 const exit=type==='confirmation'?d.no:type==='multi_action'?d.exit_action:d.action;if(exit?.action)base.allowClose=false;
 return base;}
function dialogView(d){return {kind:d.kind,token:d.token,title:d.title,content:d.content,buttons:d.buttons,disabled:d.actions.map(a=>!a),allowClose:d.allowClose};}
function dialogAct(s,input){const d=s.javaDialog;if(input.action==='close'){if(!d.allowClose)throw Error('Use a displayed button to exit this dialog.');s.javaDialog=null;return {status:'submitted'};}const a=d.actions[input.index];if(input.action!=='click'||!Number.isInteger(input.index)||!a)throw Error('Unsupported dialog action.');const c=s.client._client;let bytes;if(a.kind==='callback')bytes=Click.packet(c,a.id,a.payload); // verify before consuming
 if(d.after==='none'||d.after==='minecraft:none'){d.token=token();}else s.javaDialog=null;
 if(a.kind==='command')s.client.chat(a.command);else if(a.kind==='callback')c.writeRaw(bytes);return {status:'submitted'};}
function fieldsFor(content){if(!Array.isArray(content)||content.length>60)return null;const out=[];for(const f of content){if(!f||typeof f.text!=='string')return null;const b={type:f.type,text:short(f.text)};if(f.type==='label'||f.type==='header'||f.type==='divider')out.push(b);else if(f.type==='toggle')out.push({...b,default:f.default===true});else if(f.type==='input')out.push({...b,default:short(f.default),placeholder:short(f.placeholder)});else if(['dropdown','step_slider'].includes(f.type)){const options=f.options??f.steps;if(!Array.isArray(options)||!options.length||options.length>100||!options.every(x=>typeof x==='string'))return null;out.push({...b,options:options.map(short),default:Number.isInteger(f.default)&&f.default>=0&&f.default<options.length?f.default:0});}else if(f.type==='slider'){const min=f.min,max=f.max,step=f.step??1;if(!Number.isFinite(min)||!Number.isFinite(max)||!Number.isFinite(step)||step<=0||max<min||Math.abs(min)>1e9||Math.abs(max)>1e9||(max-min)/step>10000)return null;const def=Number.isFinite(f.default)&&f.default>=min&&f.default<=max?f.default:min;out.push({...b,min,max,step,default:def});}else return null;}return out;}
function fieldValues(fields,values){if(!Array.isArray(values)||values.length!==fields.length)throw Error('Invalid form values.');return fields.map((f,i)=>{const v=values[i];if(['label','header','divider'].includes(f.type)){if(v!==null)throw Error('Invalid form label.');return null;}if(f.type==='toggle'&&typeof v==='boolean')return v;if(f.type==='input'&&typeof v==='string'&&v.length<=1000&&!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v))return v;if(['dropdown','step_slider'].includes(f.type)&&Number.isInteger(v)&&v>=0&&v<f.options.length)return v;if(f.type==='slider'&&typeof v==='number'&&Number.isFinite(v)&&v>=f.min&&v<=f.max&&Math.abs((v-f.min)/f.step-Math.round((v-f.min)/f.step))<1e-6)return v;throw Error('Invalid form field '+(i+1));});}
// Bedrock inventory mirror: window IDs and item-stack container IDs are distinct.
function stackId(i){return Number.isInteger(i?.stack_id)?i.stack_id:i?.stack_id?.type==='item_stack_net_id'&&Number.isInteger(i.stack_id.id)?i.stack_id.id:null;}
function itemEmpty(i){return i?.network_id===0;}
function containerType(c){return typeof c==='string'?c:c?.container_id??c?.container;}
function windowKey(v){if(v==='first')return 1;if(Number.isInteger(v)&&v>=1&&v<=100)return v;if(typeof v==='string'&&/^[1-9][0-9]?$|^100$/.test(v))return Number(v);return null;}
const cursorSource=()=>({container_id:'cursor'});
const uiWindow=v=>v==='ui'||v===124||v==='124';
function setCursor(s,item,source=cursorSource()){s.bedCursor={item,source};s.bedCursorRev=(s.bedCursorRev??0)+1;}
function isChest(w){return w?.type==='container'||w?.type===0;}
function isHopper(w){return w?.type==='hopper'||w?.type===8;}
function sourceFor(w,p){const t=containerType(p?.container);
 // Slot category 7 is named `container` in the installed Bedrock codec.
 // Normalize the alias but never turn an explicit dynamic ID into a static one.
 if(['container','level_entity',7].includes(t)&&p?.container?.dynamic_container_id==null)return {container_id:'container'};
 // Hopper menus have five real container slots, numbered 0–4. A generic
 // InventoryContent descriptor can be anvil_input (0) even for block menus.
 // Require both the server-provided window type and the expected slot count.
 if((isChest(w)||(isHopper(w)&&p?.input?.length===5))&&(!p?.container||t==='anvil_input'||t===0)&&p?.container?.dynamic_container_id==null)return {container_id:'container'};
 return null;}
function itemView(i,index,label){if(!i||itemEmpty(i)||!Number.isInteger(i.network_id)||!Number.isInteger(i.count)||i.count<1)return {index};const tag=unwrap(i.extra?.nbt?.nbt??i.extra?.nbt??i.nbt);const name=label(tag?.display?.Name??tag?.display?.name)||'Item '+i.network_id;const lore=Array.isArray(tag?.display?.Lore)?tag.display.Lore.map(v=>label(v)).filter(Boolean).slice(0,4):[];return {index,name:name.slice(0,160),item:'ID '+i.network_id,count:i.count,lore};}
function attachBedrock(s,c,current,notify,label){const on=(n,f)=>c.on(n,p=>{if(!current())return;try{f(p);}catch(e){notify('Menu packet could not be interpreted: '+n);}});
 // A new client starts with an empty cursor; later server UI updates replace that initial state.
 // Never reset the cursor just because a menu opens or closes.
 c.once('spawn',()=>{if(current()&&!s.bedCursor&&!s.bedPending&&!s.bedCursorRev)setCursor(s,{network_id:0});});
 on('container_open',p=>{if(windowKey(p?.window_id)===null){notify('Bedrock container open received with unsupported window ID.');return;}clearTimeout(s.closeTimer);s.gameForm=null;s.bedContainer={token:token(),id:p.window_id,type:p.window_type,slots:[],source:null,counter:0};notify('Bedrock container opened.');});
 on('container_close',p=>{const w=s.bedContainer;if(!w||windowKey(w.id)!==windowKey(p?.window_id))return;
  // Acknowledge a server-initiated close once, as a normal client does. Do not echo an echo.
  if(p.server===true&&!w.closing)verifiedQueue(c,'container_close',{window_id:w.id,window_type:p.window_type??w.type,server:false});
  clearTimeout(s.closeTimer);s.bedContainer=null;s.afterMenu?.();notify('Bedrock container closed.');});
 on('clientbound_close_form',()=>{s.gameForm=null;s.afterMenu?.();});
 on('inventory_content',p=>{if(!Array.isArray(p?.input)||p.input.length>256)return;
  if((uiWindow(p.window_id)||containerType(p.container)==='cursor')&&p.input[0]&&Number.isInteger(p.input[0].network_id))setCursor(s,p.input[0]);
  const w=s.bedContainer;if(w&&windowKey(w.id)===windowKey(p.window_id)&&p.input.length<=108){w.slots=p.input.slice();w.source=sourceFor(w,p);w.counter++;notify('Bedrock container contents received.');if(!w.source)notify('Unsupported Bedrock slot mapping: window='+String(w.type).slice(0,40)+', descriptor='+String(containerType(p.container)??'none').slice(0,40)+', slots='+w.slots.length+'.');}});
 on('inventory_slot',p=>{if((uiWindow(p?.window_id)||containerType(p?.container)==='cursor')&&p.slot===0&&Number.isInteger(p.item?.network_id))setCursor(s,p.item);
  const w=s.bedContainer;if(w&&windowKey(w.id)===windowKey(p?.window_id)&&Number.isInteger(p.slot)&&p.slot>=0&&p.slot<w.slots.length){w.slots[p.slot]=p.item;w.counter++;}});
 on('item_stack_response',p=>{const pending=s.bedPending;if(!pending)return;const r=(p?.responses??[]).find(r=>r.request_id===pending.id);if(!r)return;
  clearTimeout(s.stackTimer);s.bedPending=null;const w=s.bedContainer;const ok=r.status==='ok'||r.status===0;
  // If the server rejects the request without a new cursor update, restore the original cursor.
  if(!ok&&s.bedCursorRev===pending.cursorRev)setCursor(s,pending.cursor.item,pending.cursor.source);
  if(ok){for(const group of r.containers??[]){const type=containerType(group.slot_type??group.container??group.container_id);for(const slot of group.slots??[]){if(!Number.isInteger(slot.count)||slot.count<0)continue;
   if(type==='cursor'&&slot.slot===0&&s.bedCursorRev===pending.cursorRev){if(slot.count===0)setCursor(s,{network_id:0});else{const id=slot.item_stack_id??slot.stack_id;if(Number.isInteger(id)&&id>0)setCursor(s,{...pending.item,count:slot.count,stack_id:id});}}
   if(w?.token===pending.token&&['container','level_entity'].includes(type)&&slot.slot===pending.index&&w.counter===pending.counter){if(slot.count===0)w.slots[slot.slot]={network_id:0};else{const id=slot.item_stack_id??slot.stack_id;if(Number.isInteger(id)&&id>0)w.slots[slot.slot]={...pending.item,count:slot.count,stack_id:id};}}}}}
  if(w)w.counter++;notify('Bedrock item request response: '+(ok?'accepted':'rejected')+'.');});
}
function canTake(s,w,i){return !!(w&&['container','level_entity'].includes(containerType(w.source))&&s.bedCursor&&itemEmpty(s.bedCursor.item)&&i&&!itemEmpty(i)&&Number.isInteger(i.count)&&i.count>=1&&i.count<=255&&Number.isInteger(stackId(i))&&stackId(i)>0&&!s.bedPending&&!w.closing&&s.client?.serializer?.createPacketBuffer);}
function containerView(s,label){const w=s.bedContainer;if(!w)return null;const slots=w.slots.map((i,index)=>({...itemView(i,index,label),disabled:!canTake(s,w,i)}));const content=w.closing?'Closing menu — waiting for the server to acknowledge.':s.bedPending?'Waiting for the server to respond to the previous click.':!w.source?'Waiting for a supported container slot type.':!s.bedCursor?'Waiting for cursor state after the last click.':!itemEmpty(s.bedCursor.item)?'The cursor is holding an item. Close the menu or wait for a server cursor update.':slots.some(i=>!i.disabled)?'Select an item to submit a normal inventory click.':'Waiting for server item stack IDs.';return {kind:'bedrock-container',token:w.token,rev:hash([w.counter,s.bedCursorRev??0,!!s.bedPending,!!w.closing,slots]),title:isHopper(w)?'Bedrock hopper menu':'Bedrock container',content,allowClose:!w.closing,slots};}
function verifiedQueue(c,name,params){if(!c.serializer?.createPacketBuffer)throw Error('Installed packet serializer unavailable; action not sent.');const bytes=c.serializer.createPacketBuffer({name,params});if(!Buffer.isBuffer(bytes)||!bytes.length)throw Error('Packet could not be encoded.');c.queue(name,params);}
function takePacket(request_id,source,index,item,cursor){return {requests:[{request_id,actions:[{type_id:'take',count:item.count,source:{slot_type:source,slot:index,stack_id:stackId(item)},destination:{slot_type:cursor,slot:0,stack_id:0}}],custom_names:[],cause:'chat_public'}]};}
function containerAct(s,input,label){const w=s.bedContainer,v=containerView(s,label);if(input.rev!==v.rev)throw Error('Menu contents changed. Refresh before clicking.');if(input.action==='close'){if(w.closing)throw Error('Waiting for server close acknowledgement.');verifiedQueue(s.client,'container_close',{window_id:w.id,window_type:w.type,server:false});w.closing=true;w.counter++;
 // Some servers do not echo client-initiated closes. Expire only this window.
 clearTimeout(s.closeTimer);
 s.closeTimer=setTimeout(()=>{
  if(s.bedContainer!==w||!w.closing)return;
  s.bedContainer=null;
  s.afterMenu?.();
 },3000);
 s.closeTimer.unref?.();
 return {status:'submitted'};}const i=w.slots[input.index];if(input.action!=='click'||!Number.isInteger(input.index)||!canTake(s,w,i))throw Error('Container click unavailable: authoritative slot or empty cursor state is missing.');const request_id=s.bedRequestId=(s.bedRequestId??1)-2;const cursor=s.bedCursor;const packet=takePacket(request_id,w.source,input.index,i,cursor.source);verifiedQueue(s.client,'item_stack_request',packet);s.bedCursor=null;s.bedPending={id:request_id,token:w.token,index:input.index,item:i,cursor,cursorRev:s.bedCursorRev,counter:++w.counter};
 const pending=s.bedPending;
 clearTimeout(s.stackTimer);
 s.stackTimer=setTimeout(()=>{
  if(s.bedPending!==pending)return;
  s.bedPending=null;
  // Never guess at a cursor or replay an unconfirmed item transaction.
  if(!s.bedCursor||s.bedCursorRev===pending.cursorRev||
      (s.bedContainer===w&&w.counter===pending.counter)){
   s.onStall?.('Bedrock inventory did not resynchronize. Reconnecting.');
  }
 },8000);
 s.stackTimer.unref?.();
 return {status:'submitted'};}
module.exports={dialogPacket,dialogView,dialogAct,fieldsFor,fieldValues,attachBedrock,containerView,containerAct,takePacket};
