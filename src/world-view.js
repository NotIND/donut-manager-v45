'use strict';
// Read only data already available to the bot. No new game connections or chunk requests.
function worldSnapshot(bot,time=Date.now(),radius=16){
 const e=bot.entity,p=e?.position;
 if(!p||typeof p.offset!=='function'||typeof bot.blockAt!=='function'||![p.x,p.y,p.z,e.yaw,e.pitch].every(Number.isFinite))throw Error('World view not ready. Wait for spawn and chunks.');
 radius=[16,24,32].includes(radius)?radius:16;const below=12,above=19,n=radius*2+1,h=below+above+1;
 const fx=Math.floor(p.x),fy=Math.floor(p.y),fz=Math.floor(p.z),palette=['air','unknown'],states=[{},{}],index=new Map(palette.map((v,i)=>[v,i])),cells=[];let known=0;
 for(let y=-below;y<=above;y++)for(let z=-radius;z<=radius;z++)for(let x=-radius;x<=radius;x++){
  const b=bot.blockAt(p.offset(fx+x-p.x,fy+y-p.y,fz+z-p.z),false);let name=b?.name||'unknown';if(b)known++;
  if(['air','cave_air','void_air'].includes(name))name='air';const key=name==='air'||name==='unknown'?name:name+':'+(b.stateId??JSON.stringify(b.getProperties?.()||{}));
  if(!index.has(key)){index.set(key,palette.length);palette.push(name);states.push(b.getProperties?.()||{});}cells.push(index.get(key));
 }
 const eye=[radius+p.x-fx,below+p.y-fy+(Number.isFinite(e.eyeHeight)&&e.eyeHeight>0&&e.eyeHeight<3?e.eyeHeight:bot.getControlState?.('sneak')?1.27:1.62),radius+p.z-fz];
 const entities=[];for(const other of Object.values(bot.entities||{})){if(other===e||!other?.position||entities.length>=128)continue;const q=other.position,local=[q.x-fx+radius,q.y-fy+below,q.z-fz+radius];if(!local.every(Number.isFinite)||local.some((v,i)=>v<0||v>(i===1?h:n)))continue;entities.push({name:String(other.name||other.type||'entity').slice(0,60),pos:local,width:Math.max(.1,Math.min(4,Number(other.width)||.6)),height:Math.max(.1,Math.min(6,Number(other.height)||1.8)),yaw:Number(other.yaw)||0});}
 return {time,version:bot.version||'1.21.11',n,h,palette,states,cells,known,eye,yaw:e.yaw,pitch:e.pitch,entities};
}
module.exports={worldSnapshot};
