'use strict';
const net=require('node:net');
const bad=m=>{throw new Error(m)};
const text=(v,max,label)=>{if(typeof v!=='string'||!v.trim()||v.trim().length>max||/[\x00-\x1f\x7f]/.test(v))bad('Invalid '+label+'.');return v.trim()};
function host(v){v=text(v,253,'hostname');if(net.isIP(v)!==4&&!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.?$/i.test(v))bad('Use a hostname or IPv4 address.');return v;}
function integer(v,min,max,label){if(!Number.isInteger(v)||v<min||v>max)bad(`${label} must be an integer from ${min} to ${max}.`);return v;}
function bool(v){if(typeof v!=='boolean')bad('Expected true or false.');return v;}
function proxy(input){if(input===null)return null;if(!input||typeof input!=='object')bad('Invalid proxy.');const h=host(input.host),port=integer(input.port,1,65535,'Proxy port');const username=input.username??'',password=input.password??'';if(typeof username!=='string'||typeof password!=='string'||!!username!==!!password||Buffer.byteLength(username)>255||Buffer.byteLength(password)>255)bad('Enter both proxy credentials or neither (maximum 255 bytes).');return {host:h,port,username,password};}
function version(v){if(v==='')return '';return text(v,30,'Minecraft version');}
function reportDistance(v){return Number.isInteger(v)&&v>=0&&v<=64?v:null;}
module.exports={bad,text,host,integer,bool,proxy,version,reportDistance};
