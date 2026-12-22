'use strict';
// Separate Bedrock transport. No Java packet or physics APIs are used here.
const path=require('node:path');
const fs=require('node:fs');
const crypto=require('node:crypto');
const {reasonText,networkHint}=require('./diagnostics');
const DEFAULT_VERSION='1.26.60';
const SUPPORTED=['1.21.130','1.26.0','1.26.10','1.26.20','1.26.30','1.26.40','1.26.45','1.26.51','1.26.60'];
function version(v){v=v||DEFAULT_VERSION;if(!SUPPORTED.includes(v))throw Error('Choose a supported Bedrock version: '+SUPPORTED.join(', '));return v;}
function playerName(n){return typeof n==='string'&&n.trim()===n&&n.length>0&&n.length<=32&&!/[\x00-\x1f\x7f@<>]/.test(n)?n:null;}
function profileName(result){for(const token of result?.chain||[]){try{const claims=JSON.parse(Buffer.from(token.split('.')[1],'base64url'));const n=playerName(claims.extraData?.displayName);if(n)return n;}catch{}}return null;}
async function authenticate(a,dir,callback){const {Authflow,Titles}=require('prismarine-auth');fs.mkdirSync(dir,{recursive:true,mode:0o700});const {publicKey}=crypto.generateKeyPairSync('ec',{namedCurve:'secp384r1'});const result=await new Authflow(a.email,dir,{authTitle:Titles.MinecraftNintendoSwitch,deviceType:'Nintendo',flow:'live'},callback).getMinecraftBedrockToken(publicKey.export({format:'der',type:'spki'}).toString('base64'));const name=profileName(result);if(!name)throw Error('No Bedrock Xbox profile returned.');return {profile:{name},authenticated:true};}
function load(){if(Number(process.versions.node.split('.')[0])<24)throw Error('Bedrock requires Node.js 24+. Java can still use Node 22+.');try{return require(path.join(__dirname,'..','.runtime','bedrock','node_modules','bedrock-protocol'));}catch{throw Error('Bedrock engine unavailable. Run the Bedrock dependency installer and check its output.');}}
// Capture only safe metadata from a verified parser failure. No raw packet or auth data.
const decoderFailures=new WeakMap();
function packetId(packet){if(!Buffer.isBuffer(packet))return null;let value=0;for(let i=0;i<Math.min(5,packet.length);i++){const b=packet[i];if(i===4&&(b&0xf0))return null;value+=(b&127)*2**(7*i);if(!(b&128))return value&1023;}return null;}
function invalidTag(e){const m=String(e?.message||'').match(/(?:^|:\s*)Invalid tag:\s*(\d{1,5})\s*>\s*(\d{1,5})\s*$/i);return m?{tag:Number(m[1]),max:Number(m[2])}:null;}
function instrumentDecoder(c,protocolVersion){
 const read=c.readPacket,seen=new WeakSet();if(typeof read!=='function')return c;
 // Headless AFK mode does not use block actor metadata. Skip only the known
 // clientbound packet after spawn, before an incompatible NBT decoder runs.
 let spawned=false,dropped=0,lastReport=0;
 c.once('spawn',()=>{spawned=true;});
 c.once('close',()=>{spawned=false;});
 c.readPacket=function(packet){
  if(spawned&&!this._closed&&['1.26.45','1.26.60'].includes(protocolVersion)&&packetId(packet)===56){
   dropped++;const now=Date.now();if(!lastReport||now-lastReport>=60000){lastReport=now;console.info('[BEDROCK-HEADLESS] block-entity metadata skipped; version='+protocolVersion+' total='+dropped);}
   return;
  }
  const d=this.deserializer;if(d&&typeof d.parsePacketBuffer==='function'&&!seen.has(d)){
   const parse=d.parsePacketBuffer;d.parsePacketBuffer=function(bytes){try{return parse.apply(this,arguments);}catch(e){const tag=invalidTag(e);if(tag&&e&&typeof e==='object')decoderFailures.set(e,{...tag,id:packetId(bytes),bytes:Buffer.isBuffer(bytes)?bytes.length:null,version:protocolVersion});throw e;}};seen.add(d);
  }
  return read.apply(this,arguments);
 };return c;
}
function decoderFailure(e){return e&&typeof e==='object'?decoderFailures.get(e)||null:null;}
// Only known inventory packet IDs have a deliberately limited recovery path.
// Their contents are discarded by upstream; never use stale inventory or cursor data.
function inventoryDecodeFailure(e){const d=decoderFailure(e);return d&&d.version===DEFAULT_VERSION&&[49,50].includes(d.id)?d:null;}
function create(options){return instrumentDecoder(load().createClient(options),options.version);}

function backend(){const value=process.env.DONUT_RAKNET_BACKEND||((process.platform==='linux'&&!process.env.TERMUX_VERSION&&!String(process.env.PREFIX||'').includes('com.termux'))?'raknet-native':'jsp-raknet');if(!['raknet-native','jsp-raknet'].includes(value))throw Error('Invalid Bedrock RakNet backend.');return value;}
function optionsFor(a,target,dir,callback){return {host:target.host,port:target.port,version:version(target.version),username:a.email,offline:false,profilesFolder:dir,onMsaCode:callback,transport:'raknet',raknetBackend:backend(),useRaknetWorkers:false,skipPing:true,followPort:false,connectTimeout:20000,conLog:null};}
function originId(c){
 const id=c.profile?.uuid??c.profile?.id;
 return typeof id==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)?id:crypto.randomUUID();
}
function chatPacket(message,c){if(message.startsWith('/'))return ['command_request',{command:message,origin:{type:'player',uuid:originId(c),request_id:'',player_entity_id:0n},internal:false,version:'latest'}];const username=playerName(c.username||c.profile?.name);if(!username)throw Error('Bedrock gamertag unavailable.');return ['text',{type:'chat',category:'authored',chat:'chat',whisper:'whisper',announcement:'announcement',needs_translation:false,source_name:username,message,xuid:String(c.profile?.xuid||''),platform_chat_id:'',has_filtered_message:false,filtered_message:''}];}
function radiusPacket(n){return {chunk_radius:n,max_radius:n};}
function errorReason(e){const msg=String(e?.message||'');const tag=invalidTag(e),d=decoderFailure(e);if(tag)return 'Bedrock NBT decoder error: invalid tag '+tag.tag+' > '+tag.max+(d?.id!=null?' (packet '+d.id+', version '+d.version+')':' (packet unknown)')+'.';if(/^Checksum mismatch\b/i.test(msg))return 'Bedrock encrypted packet failed integrity verification; session closed.';if(/401|unauthorized/i.test(msg))return 'Microsoft/Bedrock authorization rejected (401). Check license, Xbox account and official sign-in.';if(/403|forbidden/i.test(msg))return 'Microsoft/Bedrock authorization forbidden (403). Check account permissions.';if(/expired_token|device code.*expired/i.test(msg))return 'Microsoft device code expired; request a new code.';const hint=networkHint(e);if(hint)return hint;if(/timed? ?out|timeout/i.test(msg))return 'Bedrock connection timed out. Check UDP connectivity and version.';if(/unsupported version|outdated/i.test(msg))return 'Unsupported or outdated Bedrock version; check configured version.';if(/binding|raknet|module|serializer/i.test(msg))return 'Bedrock transport or serializer error. Verify engine installation and protocol version.';if(/^fetch failed$/i.test(msg))return 'Bedrock HTTPS request failed. Check the VPN worker network and account sign-in.';return 'Bedrock client error: '+reasonText(e?.code||'See local engine checks');}
module.exports={instrumentDecoder,decoderFailure,inventoryDecodeFailure,packetId,invalidTag,backend,DEFAULT_VERSION,SUPPORTED,version,playerName,profileName,authenticate,load,create,optionsFor,chatPacket,radiusPacket,errorReason};
