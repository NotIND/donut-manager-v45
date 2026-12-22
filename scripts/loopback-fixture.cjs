// Test-only loopback transport for hosts without AF_UNIX bind support.
const net=require('node:net');
if(!process.env.NODE_TEST_CONTEXT)return;
const endpoints=new Map();
const listen=net.Server.prototype.listen;
net.Server.prototype.listen=function(path,...args){
 if(typeof path!=='string'||!path.endsWith('.sock'))return listen.call(this,path,...args);
 this.once('listening',()=>endpoints.set(path,this.address().port));
 this.once('close',()=>endpoints.delete(path));
 return listen.call(this,0,'127.0.0.1',...args);
};
const connect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){
 const a=Array.isArray(args[0])?args[0]:args;
 const path=typeof a[0]==='string'?a[0]:a[0]?.path;
 if(endpoints.has(path))a[0]={port:endpoints.get(path),host:'127.0.0.1'};
 return connect.apply(this,args);
};
