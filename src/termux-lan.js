'use strict';
const {Manager}=require('./manager');
const net=require('node:net');
function localAddress(host){if(host==='localhost')return true;if(net.isIP(host)!==4)return false;const [a,b]=host.split('.').map(Number);return a===127||a===10||a===192&&b===168||a===172&&b>=16&&b<=31;}
class LanManager extends Manager {
 settings(input){if(input.owned!==true)throw Error('Confirm permission to use automated clients.');if(!localAddress(input.java?.host)||!localAddress(input.bedrock?.host))throw Error('Termux LAN mode accepts private IPv4 or localhost only.');if(this.sessions.size)throw Error('Stop active bots before editing LAN endpoints.');return super.settings(input);}
 start(id,attempt=0,failures=0){const a=this.account(id),target=this.store.read().settings[a.edition];if(!localAddress(target.host)||a.proxy)throw Error('Termux LAN mode requires a local endpoint and no proxy.');if(this.sessions.size>=5)throw Error('Maximum five running/waiting profiles.');return super.start(id,attempt,failures);}
 update(id,input){if(input.proxy||input.vpnSlot)throw Error('Termux LAN mode does not support proxy or VPN slots.');return super.update(id,input);}
 snapshot(){return {...super.snapshot(),lanMode:true,vpnInterfaces:[]};}
}
module.exports={LanManager,localAddress};
