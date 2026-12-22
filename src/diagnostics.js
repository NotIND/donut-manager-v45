'use strict';
const fs=require('node:fs');
const path=require('node:path');
const MAX_LOG=512*1024;
// Server messages are untrusted. Keep only bounded, readable text; never log
// authentication payloads or full packet data.
function reasonText(value){
  let v=value;
  if(typeof v==='string'){try{v=JSON.parse(v);}catch{}}
  const parts=[];
  function walk(x,depth=0){if(depth>8||parts.length>=32||x==null)return;if(typeof x==='string'){parts.push(x.slice(0,500));return;}if(Array.isArray(x)){for(const y of x.slice(0,32))walk(y,depth+1);return;}if(typeof x!=='object')return;
    if(x.type==='string'&&typeof x.value==='string'){walk(x.value,depth+1);return;}
    if(x.type==='compound'||x.type==='list'){walk(x.value,depth+1);return;}
    if(x.text!==undefined)walk(x.text,depth+1);if(x.translate!==undefined)walk(x.translate,depth+1);if(x.with!==undefined)walk(x.with,depth+1);if(x.extra!==undefined)walk(x.extra,depth+1);
    if(x.message!==undefined&&x.text===undefined)walk(x.message,depth+1);
    if(x.value!==undefined&&x.text===undefined&&x.translate===undefined)walk(x.value,depth+1);
  }
  walk(v);return parts.join(' ').replace(/§[0-9a-fklmnorx]/gi,'').replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().slice(0,500)||'No readable reason provided';
}
function redact(text,secrets=[]){let s=String(text);for(const x of secrets)if(typeof x==='string'&&x.length>=3)s=s.split(x).join('[redacted]');return s.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,'[email]').replace(/\b(bearer|token|password|passwd|secret|authorization|device.?code|session.?id)\s*[:= ]\s*[^\s,;]+/gi,'$1=[redacted]').replace(/\b[A-Za-z0-9_+\/=-]{40,}\b/g,'[redacted]').slice(0,600);}
class Journal {
  constructor(dir){this.file=path.join(dir,'diagnostics.jsonl');this.failed=false;}
  load(){try{if(fs.statSync(this.file).size>MAX_LOG*2)return [];return fs.readFileSync(this.file,'utf8').split('\n').filter(Boolean).slice(-200).flatMap(x=>{try{const e=JSON.parse(x);return Number.isSafeInteger(e.seq)&&typeof e.message==='string'?[e]:[];}catch{return [];}}).reverse();}catch{return [];}}
  append(item){try{if(fs.existsSync(this.file)&&fs.statSync(this.file).size>=MAX_LOG){const recent=this.load().reverse().slice(-100);fs.writeFileSync(this.file,recent.map(x=>JSON.stringify(x)).join('\n')+'\n',{mode:0o600});}fs.appendFileSync(this.file,JSON.stringify(item)+'\n',{mode:0o600});this.failed=false;}catch{this.failed=true;}}
}
function loadedColumns(bot){try{const columns=bot?.world?.getColumns?.();if(Array.isArray(columns))return columns.length;if(columns instanceof Map)return columns.size;}catch{}return null;}
// Only known transport error identifiers are collected, never arbitrary cause messages,
// URLs, headers, auth payloads or stack traces.
const NETWORK_CODES=new Set(['EAI_AGAIN','ENOTFOUND','ETIMEDOUT','ECONNRESET','ECONNREFUSED','ENETUNREACH','EHOSTUNREACH','EPIPE','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET','CERT_HAS_EXPIRED','DEPTH_ZERO_SELF_SIGNED_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE','ERR_TLS_CERT_ALTNAME_INVALID','SELF_SIGNED_CERT_IN_CHAIN','ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE','ABORT_ERR']);
function networkCodes(error){const seen=new Set(),codes=new Set(),queue=[error];while(queue.length&&seen.size<16){const e=queue.shift();if(!e||typeof e!=='object'||seen.has(e))continue;seen.add(e);if(NETWORK_CODES.has(e.code))codes.add(e.code);if(e.name==='TimeoutError')codes.add('ETIMEDOUT');if(e.cause)queue.push(e.cause);if(Array.isArray(e.errors))queue.push(...e.errors.slice(0,8));}return [...codes];}
function networkHint(error){const c=networkCodes(error);if(c.includes('EAI_AGAIN')||c.includes('ENOTFOUND'))return 'DNS lookup failed in the client network. Check the selected VPN worker connectivity.';if(c.some(x=>x.includes('CERT')||x.includes('SIGNATURE')||x.includes('SSL')))return 'TLS certificate or handshake error. Check time, certificates and VPN connectivity; keep TLS verification enabled.';if(c.length)return 'Network request failed ('+c.join(', ')+'). Check the selected VPN worker connectivity.';return null;}
module.exports={reasonText,redact,Journal,loadedColumns,networkCodes,networkHint};
