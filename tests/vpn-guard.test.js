'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {assertVpnRoute}=require('../src/vpn-guard');
const account={vpnSlot:1},target={host:'example.invalid'};
function deps(dev='tun0',interfaces={tun0:[{address:'10.8.0.2',internal:false}]}){return {interfaces:()=>interfaces,run:(cmd,args)=>cmd==='getent'?'192.0.2.1 STREAM example.invalid\n192.0.2.1 DGRAM example.invalid':JSON.stringify([{dev}])};}
test('start requires a valid VPN selection',()=>{for(const slot of [undefined,null,0,6,'1'])assert.throws(()=>assertVpnRoute({vpnSlot:slot},target,deps()),/Select and save/);});
test('unavailable tunnel and proxy are refused',()=>{assert.throws(()=>assertVpnRoute(account,target,deps('tun0',{})),/not active/);assert.throws(()=>assertVpnRoute({...account,proxy:{}},target,deps()),/SOCKS5/);});
test('route must use the selected tunnel',()=>{assert.throws(()=>assertVpnRoute(account,target,deps('eth0')),/not the current outgoing route/);assert.equal(assertVpnRoute(account,target,deps()).interface,'tun0');});
test('resolution errors and mixed routes fail closed at start',()=>{assert.throws(()=>assertVpnRoute(account,target,{...deps(),run:()=>{throw Error('offline');}}),/Cannot resolve/);assert.throws(()=>assertVpnRoute(account,target,{...deps(),run:(cmd,args)=>cmd==='getent'?'192.0.2.1 STREAM x\n192.0.2.2 STREAM x':JSON.stringify([{dev:args.at(-1)==='192.0.2.1'?'tun0':'eth0'}])}),/not the current/);});
