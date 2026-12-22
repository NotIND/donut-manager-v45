'use strict';
// Experimental stationary input for the verified modern list-based schema.
// No physics prediction, anti-cheat evasion, fabricated position.
const SUPPORTED=new Set(['1.26.60']);
const vec=p=>p&&['x','y','z'].every(k=>Number.isFinite(p[k]))?{x:p.x,y:p.y,z:p.z}:null;
const zero2=()=>({x:0,z:0}); // vec2f has x,z in minecraft-data (checked by host codec).
function packet(state){
 const flags=[];
 if(state.sneak)flags.push('sneaking','sneak_down','sneak_current_raw');
 if(state.sneak!==state.sentSneak)flags.push(...(state.sneak?['start_sneaking','sneak_pressed_raw']:['stop_sneaking','sneak_released_raw']));
 if(state.teleport)flags.push('handled_teleport');
 const pitch=state.pitch,yaw=state.yaw,pr=pitch*Math.PI/180,yr=yaw*Math.PI/180;
 return {pitch,yaw,position:{...state.position},move_vector:zero2(),head_yaw:state.headYaw,input_data:flags,input_mode:'mouse',play_mode:'normal',interaction_model:'crosshair',interact_rotation:{x:pitch,z:yaw},tick:state.tick+1n,delta:{x:0,y:0,z:0},analogue_move_vector:zero2(),camera_orientation:{x:-Math.sin(yr)*Math.cos(pr),y:-Math.sin(pr),z:Math.cos(yr)*Math.cos(pr)},raw_move_vector:zero2()};
}
function attach(client,version,{current=()=>true,onError=()=>{},schedule=setInterval,cancel=clearInterval}={}){
 if(!SUPPORTED.has(version))return null;
 const s={position:null,id:null,pitch:0,yaw:0,headYaw:0,tick:0n,sneak:false,sentSneak:false,teleport:false,online:false,paused:false,failed:false,timer:null};
 const own=id=>s.id!=null&&id!=null&&String(s.id)===String(id);
 function stop(){s.online=false;if(s.timer!==null){cancel(s.timer);s.timer=null;}}
 function setPosition(p){const v=vec(p);if(!v)return false;s.position=v;return true;}
 function step(){if(!current()){stop();return;}if(!s.online||s.paused||s.failed||!s.position||client._closed)return;
  try{const p=packet(s);const bytes=client.serializer?.createPacketBuffer({name:'player_auth_input',params:p});if(!Buffer.isBuffer(bytes)||!bytes.length)throw Error('input codec unavailable');client.queue('player_auth_input',p);s.tick=p.tick;s.sentSneak=s.sneak;s.teleport=false;}catch(e){s.failed=true;stop();onError('Bedrock stationary input stopped: serializer or transport rejected the packet.');}
 }
 function start(){if(s.failed||s.timer!==null)return;s.online=true;s.timer=schedule(step,50);s.timer?.unref?.();}
 client.on('start_game',p=>{if(!current())return;s.id=p.runtime_entity_id??null;s.position=null;setPosition(p.player_position);s.pitch=Number.isFinite(p.rotation?.x)?p.rotation.x:0;s.yaw=Number.isFinite(p.rotation?.z)?p.rotation.z:0;s.headYaw=s.yaw;s.paused=!s.position;s.teleport=false;});
 client.on('move_player',p=>{if(!current()||!own(p.runtime_id))return;if(p.ridden_runtime_id!=null&&String(p.ridden_runtime_id)!=='0'){s.paused=true;return;}if(!setPosition(p.position))return;for(const [k,v] of [['pitch',p.pitch],['yaw',p.yaw],['headYaw',p.head_yaw]])if(Number.isFinite(v))s[k]=v;s.paused=false;if(p.mode==='teleport'||p.mode===2)s.teleport=true;
  if(s.sneak&&(s.teleport||p.mode==='reset'||p.mode===1))s.sentSneak=false;});
 client.on('correct_player_move_prediction',p=>{if(!current()||p.prediction_type!=='player'||s.paused)return;setPosition(p.position);});
 function relocate(p){
  if(!current())return;
  s.position=null;
  s.teleport=false;
  s.paused=!setPosition(p?.position);
  if(s.sneak)s.sentSneak=false;
 }
 client.on('change_dimension',relocate);
 client.on('respawn',p=>{
  if(p?.runtime_entity_id!=null&&!own(p.runtime_entity_id))return;
  relocate(p?.state===0||p?.state==='searching_for_spawn'?null:p);
 });
 client.once('spawn',start);client.once('close',stop);client.once('kick',stop);
 return {setSneak(v,refresh=false){s.sneak=v===true;if(refresh&&s.sneak)s.sentSneak=false;},stop,step,state:s};
}
module.exports={SUPPORTED,packet,attach};
