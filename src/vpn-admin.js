'use strict';
const net=require('node:net');
function vpnAdmin(op,params={},socketPath='/run/donut-vpn-admin.sock'){
 return new Promise((resolve,reject)=>{const payload=JSON.stringify({...params,op})+'\n';if(Buffer.byteLength(payload)>65536)return reject(Error('VPN management request too large.'));let raw='';const s=net.createConnection(socketPath,()=>s.end(payload));s.setTimeout(24000,()=>s.destroy(Error('VPN management service timed out.')));s.on('data',chunk=>{raw+=chunk;if(raw.length>65536)s.destroy(Error('Invalid management response.'));});s.on('error',e=>reject(Error(['ENOENT','ECONNREFUSED','EACCES'].includes(e.code)?'VPN dashboard setup service is not available. Run the one-time installer on the VPS.':e.message)));s.on('end',()=>{try{const r=JSON.parse(raw);if(!r.ok)throw Error(r.error);resolve(r.value);}catch(e){reject(e);}});});
}
module.exports={vpnAdmin};
