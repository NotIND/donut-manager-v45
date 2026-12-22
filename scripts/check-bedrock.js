'use strict';
// Run after install on the target host. Uses the real installed serializer,
// not a mocked client. No connection, account credentials or server required.
const assert=require('node:assert/strict'),path=require('node:path');
const B=require('../src/bedrock');
try{
 B.load();
 const root=path.resolve(__dirname,'../.runtime/bedrock/node_modules/bedrock-protocol');
 const {createSerializer,createDeserializer}=require(path.join(root,'src/transforms/serializer'));
 const backend=B.backend();
 if(backend==='raknet-native')require(path.resolve(root,'../raknet-native'));
 const rak=require(path.join(root,'src/rak'))(backend);
 assert.equal(typeof rak.RakClient,'function');
 for(const version of B.SUPPORTED){const codec=createSerializer(version);for(const [name,params] of [B.chatPacket('/home test',{username:'Test Player',profile:{xuid:'123'}}),B.chatPacket('hello',{username:'Test Player',profile:{xuid:'123'}}),['request_chunk_radius',B.radiusPacket(12)],['modal_form_response',{form_id:1,has_response_data:true,data:'true',has_cancel_reason:false}],['modal_form_response',{form_id:2,has_response_data:true,data:'[null,true,0,"example"]',has_cancel_reason:false}],['modal_form_response',{form_id:1,has_response_data:false,has_cancel_reason:true,cancel_reason:'closed'}]]){const bytes=codec.createPacketBuffer({name,params});assert.ok(Buffer.isBuffer(bytes)&&bytes.length>0,version+' '+name);}
 console.log(version+': command, chat, radius and form responses encoded.');}
 const codec=createSerializer(B.DEFAULT_VERSION),decoder=createDeserializer(B.DEFAULT_VERSION);
 const input=require('../src/bedrock-input');for(const [sneak,sentSneak] of [[false,false],[true,false],[true,true],[false,true]]){const params=input.packet({position:{x:1,y:64,z:2},pitch:0,yaw:0,headYaw:0,tick:1n,sneak,sentSneak,teleport:true});const decoded=decoder.parsePacketBuffer(codec.createPacketBuffer({name:'player_auth_input',params})).data;assert.equal(decoded.name,'player_auth_input');assert.deepEqual(decoded.params.input_data,params.input_data);assert.equal(decoded.params.position.y,64);assert.equal(BigInt(decoded.params.tick),2n);}console.log('Experimental stationary input and sneak flags round-tripped.');
 const menu=require('../src/menu-extra');
 const take=menu.takePacket(-1,{container_id:'container'},16,{network_id:-647,count:1,stack_id:31},{container_id:'cursor'});
 const close={window_id:'first',window_type:'container',server:false};
 for(const [name,params] of [['item_stack_request',take],['container_close',close]]){const bytes=codec.createPacketBuffer({name,params});assert.ok(Buffer.isBuffer(bytes)&&bytes.length>0);const decoded=decoder.parsePacketBuffer(bytes).data;assert.equal(decoded.name,name);if(name==='item_stack_request'){const action=decoded.params.requests[0].actions[0];assert.equal(action.type_id,'take');assert.equal(action.source.slot_type.container_id,'container');assert.equal(action.destination.slot_type.container_id,'cursor');assert.equal(action.source.slot,16);assert.equal(action.source.stack_id,31);assert.equal(action.destination.stack_id,0);}else{assert.equal(decoded.params.window_id,'first');assert.equal(decoded.params.server,false);}}
 const hopperClose={window_id:'first',window_type:'hopper',server:false};
 const hopperDecoded=decoder.parsePacketBuffer(codec.createPacketBuffer({name:'container_close',params:hopperClose})).data;
 assert.equal(hopperDecoded.name,'container_close');assert.equal(hopperDecoded.params.window_type,'hopper');assert.equal(hopperDecoded.params.server,false);
 const hopperTake=menu.takePacket(-3,{container_id:'container'},4,{network_id:5,count:1,stack_id:63},{container_id:'cursor'});
 const hopperAction=decoder.parsePacketBuffer(codec.createPacketBuffer({name:'item_stack_request',params:hopperTake})).data.params.requests[0].actions[0];
 assert.equal(hopperAction.source.slot,4);assert.equal(hopperAction.source.stack_id,63);assert.equal(hopperAction.source.slot_type.container_id,'container');
 console.log(B.DEFAULT_VERSION+': chest and hopper item take and container close packets round-tripped.');
 console.log('Bedrock module, '+backend+' and packet encoders passed. Live login and UDP session still require a permitted test server.');
}catch(e){console.error('Bedrock runtime check failed:',e.message);process.exitCode=1;}
