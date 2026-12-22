'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..');
test('dashboard navigation separates accounts, VPN configuration and activity',()=>{
 const code=fs.readFileSync(path.join(root,'public/app.js'),'utf8').split('// Dedicated dashboard views;')[1];
 const nodes=new Map(),metrics={hidden:false};
 const get=id=>{if(!nodes.has(id))nodes.set(id,{hidden:false,textContent:'',attrs:{},setAttribute(k,v){this.attrs[k]=v;},addEventListener(k,v){this[k]=v;}});return nodes.get(id);};
 vm.runInNewContext('// Dedicated dashboard views;'+code,{$:get,document:{querySelector:s=>{assert.equal(s,'.metrics');return metrics;}}});
 assert.equal(get('profiles').hidden,false);assert.equal(get('vpnStatus').hidden,true);
 get('navVpn').click();assert.equal(get('profiles').hidden,true);assert.equal(metrics.hidden,true);assert.equal(get('vpnStatus').hidden,false);assert.equal(get('navVpn').attrs['aria-pressed'],'true');
 get('navActivity').click();assert.equal(get('activity').hidden,false);assert.equal(get('vpnStatus').hidden,true);
 get('navAccounts').click();assert.equal(get('profiles').hidden,false);assert.equal(get('serverSettings').hidden,false);
});
