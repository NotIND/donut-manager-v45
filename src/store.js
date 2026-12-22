'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const defaults = () => ({accounts: [], settings: {java:{host:'127.0.0.1',port:25565,version:''},bedrock:{host:'127.0.0.1',port:19132,version:'1.26.60'},autoReconnect:true}});
class Store {
  constructor(dir) { this.dir=dir; fs.mkdirSync(dir,{recursive:true,mode:0o700}); this.file=path.join(dir,'accounts.json'); }
  read() {
    let data;
    try { data=JSON.parse(fs.readFileSync(this.file,'utf8')); } catch(e) { if(e.code==='ENOENT')return defaults(); throw new Error('Cannot read saved account data; restore a private backup before making changes.'); }
    if(!data || !Array.isArray(data.accounts)) throw new Error('Invalid account store.');
    const base=defaults();
    return {accounts:data.accounts.filter(a=>['java','bedrock'].includes(a.edition)),settings:{java:{...base.settings.java,...data.settings?.java},bedrock:{...base.settings.bedrock,...data.settings?.bedrock},autoReconnect:data.settings?.autoReconnect!==false}};
  }
  write(data) {
    const temp=this.file+'.'+crypto.randomUUID()+'.tmp';
    try {fs.writeFileSync(temp,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});fs.renameSync(temp,this.file);} finally {try{fs.unlinkSync(temp);}catch{}}
  }
}
module.exports={Store,defaults};
