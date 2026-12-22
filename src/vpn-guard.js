'use strict';
const os=require('node:os');
const net=require('node:net');
const {execFileSync}=require('node:child_process');
function assertVpnRoute(account,target,deps={}) {
 const slot=account.vpnSlot;
 if(!Number.isInteger(slot)||slot<1||slot>5)throw Error('Select and save a VPN slot before starting this bot.');
 if(account.proxy)throw Error('Remove the SOCKS5 proxy before using the VPN route check.');
 const name='tun'+(slot-1), interfaces=(deps.interfaces||os.networkInterfaces)();
 if(!interfaces[name]?.some(a=>!a.internal&&net.isIP(a.address)))throw Error('VPN '+slot+' is not active (no tunnel address).');
 const run=deps.run||((cmd,args)=>execFileSync(cmd,args,{encoding:'utf8',timeout:2500,maxBuffer:65536,stdio:['ignore','pipe','ignore']}));
 const host=target.host;
 let addresses;
 try{addresses=net.isIP(host)?[host]:[...new Set(run('getent',['ahosts',host]).trim().split(/\n/).map(l=>l.trim().split(/\s+/)[0]).filter(a=>net.isIP(a)))];}catch{throw Error('Cannot resolve configured server for VPN route verification.');}
 if(!addresses.length||addresses.length>16)throw Error('Cannot verify all configured server addresses.');
 for(const addr of addresses){let route;try{route=JSON.parse(run('ip',['-j',net.isIP(addr)===6?'-6':'-4','route','get',addr]))[0];}catch{throw Error('Cannot inspect Linux VPN route; check iproute2 and tunnel connectivity.');}
 if(route?.dev!==name)throw Error('VPN '+slot+' is not the current outgoing route to the configured server. Bot not started.');}
 return {interface:name,addresses};
}
module.exports={assertVpnRoute};
