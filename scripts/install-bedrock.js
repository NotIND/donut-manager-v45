'use strict';
// Separate Bedrock dependencies; build and check the chosen RakNet transport.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const dir=path.resolve(__dirname,'../.runtime/bedrock');
const version='3.61.0',backend=require('../src/bedrock').backend();
if(+process.versions.node.split('.')[0]<24){console.error('Bedrock requires Node 24+.');process.exit(1);}
fs.mkdirSync(dir,{recursive:true,mode:0o700});
const manifest={name:'donut-bedrock-runtime',version:'1.0.0',private:true,dependencies:{'bedrock-protocol':version},overrides:{'prismarine-auth':'3.1.1'}};
const file=path.join(dir,'package.json'),expected=JSON.stringify(manifest,null,2)+'\n';
const current=fs.existsSync(file)&&fs.readFileSync(file,'utf8')===expected;
function installed(){try{const pkg=require(path.join(dir,'node_modules/bedrock-protocol/package.json'));if(pkg.version!==version)return false;return typeof require(path.join(dir,'node_modules/bedrock-protocol')).createClient==='function';}catch{return false;}}
if(!current||!installed()||process.env.FORCE_INSTALL==='1'){
fs.writeFileSync(file,expected,{mode:0o600});
const env={...process.env,GIT_CONFIG_COUNT:'2',GIT_CONFIG_KEY_0:'url.https://github.com/.insteadOf',GIT_CONFIG_VALUE_0:'ssh://git@github.com/',GIT_CONFIG_KEY_1:'url.https://github.com/.insteadOf',GIT_CONFIG_VALUE_1:'git@github.com:'};
const args=['install','--ignore-scripts','--no-audit','--no-fund','--omit=optional','--fetch-retries=1','--fetch-timeout=30000'];
const result=spawnSync(process.platform==='win32'?'npm.cmd':'npm',args,{cwd:dir,env,stdio:'inherit',shell:process.platform==='win32',timeout:240000});
if(result.status!==0||!installed()){console.error('Bedrock dependency install or module load failed. See errors above; Java unaffected.');process.exit(1);}
}
if(backend==='raknet-native'){
 const native=path.join(dir,'node_modules/raknet-native');
 const nativeOK=()=>{try{return spawnSync(process.execPath,['-e','require(process.argv[1])',native],{stdio:'ignore',timeout:15000}).status===0;}catch{return false;}};
 if(!nativeOK()){
  console.log('Building native RakNet for '+process.version+' ...');
  const buildEnv={...process.env,FORCE_BUILD:'1'};delete buildEnv.SKIP_BUILD;
  const build=spawnSync(process.platform==='win32'?'npm.cmd':'npm',['rebuild','raknet-native','--foreground-scripts'],{cwd:dir,env:buildEnv,stdio:'inherit',shell:process.platform==='win32',timeout:600000});
  if(build.status!==0||!nativeOK()){console.error('Native RakNet unavailable. Install build-essential, cmake and python3, then rerun this script. No silent JS fallback.');process.exit(1);}
 }
}
console.log('Bedrock engine '+version+' available ('+backend+').');
