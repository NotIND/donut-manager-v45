'use strict';
// Read-only unauthenticated HTTPS probes. Run as the worker user in its namespaces.
const {networkCodes}=require('../src/diagnostics');
const endpoints=[
 'https://login.live.com',
 'https://user.auth.xboxlive.com',
 'https://xsts.auth.xboxlive.com',
 'https://api.minecraftservices.com/minecraft/profile',
 'https://multiplayer.minecraft.net',
 'https://client.discovery.minecraft-services.net',
 'https://authorization.franchise.minecraft-services.net'
];
async function probe(url,fetcher=fetch){
 const host=new URL(url).hostname;
 try{const response=await fetcher(url,{redirect:'manual',signal:AbortSignal.timeout(15000)});if(response.body)await response.body.cancel().catch(()=>{});return {host,ok:true,status:response.status};}
 catch(e){return {host,ok:false,error:networkCodes(e).join(', ')||'HTTPS request failed'};}
}
async function check(fetcher=fetch,urls=endpoints){const results=[];for(const url of urls)results.push(await probe(url,fetcher));return results;}
if(require.main===module){(async()=>{const results=await check();for(const r of results)console.log(r.host,r.ok?'REACHABLE HTTP '+r.status:'FAILED '+r.error);if(results.some(r=>!r.ok)){console.error('Worker HTTPS reachability is incomplete. Check the VPN connection. No credentials, routes or firewall settings were changed.');process.exitCode=1;}else console.log('All HTTPS probes reachable. This does not verify account authentication, UDP transport or server permission.');})().catch(()=>{console.error('Worker connectivity check failed.');process.exitCode=1;});}
module.exports={probe,check,endpoints};
