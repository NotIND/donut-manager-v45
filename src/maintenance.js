'use strict';

const {reasonText} = require('./diagnostics');
const Health = require('./session-health');
const RESPONSE_MS = 60000;
const SILENT_WAITS = [30000, 60000, 120000];

// Only the saved travel command is eligible. No arbitrary chat, payments,
// manual commands or button clicks are ever replayed by this controller.
function eligible(command) {
  return /^\/(?:home|homes|warp)(?: +[a-z0-9_.-]{1,64})?$/i.test(command) &&
    !/ +(delete|remove|set|create|rename|confirm|buy|sell)$/i.test(command);
}

const smallCaps = 'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘꞯʀꜱᴛᴜᴠᴡxʏᴢ';
function classify(value) {
  const raw = reasonText(value).normalize('NFKC').toLowerCase()
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .replace(/[ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘꞯʀꜱᴛᴜᴠᴡʏᴢ]/g, c=>'abcdefghijklmnopqrstuvwxyz'[smallCaps.indexOf(c)])
    .replace(/[_\s]+/g,' ').trim();
  // System relays sometimes include player messages. Reject obvious chat prefixes.
  if (/^(?:\[[^\]]{1,30}\] *)?(?:<[^>]{1,25}>|[a-z0-9.]{1,20} (?:»|>|➜)|(?:from|to) )/.test(raw)) return '';
  if (/^(?!(?:server|system|error|donutsmp|maintenance):)[a-z0-9.]{1,20}: /.test(raw)) return '';
  if (/\b(?:maintenance|maintainance)\b/.test(raw)) {
    if (/\b(?:not (?:yet )?(?:over|complete|finished)|still (?:active|ongoing)|ends? in|until further notice)\b/.test(raw)) return 'blocked';
    if (/\b(?:no longer|out of|not (?:in|under)|has ended|ended|is over|is now over|completed|finished|is complete|maintenance complete|lifted|concluded|is off|back online)\b/.test(raw)) return 'open';
    if (/\b(?:starts? in|will (?:begin|start|be|enter)|scheduled for|will go|maintenance (?:starting |begins )?soon|begins? in)\b/.test(raw)) return 'notice';
    return 'blocked';
  }
  if (/\b(?:server|realm|world|region|shard|network|destination)s? (?:is |are |has |have )?(?:now )?(?:back online|back up|reopened|available again|online again)\b/.test(raw)) return 'open';
  if (/\b(?:server|world|region|realm|shard|destination|backend) (?:is |you are trying to (?:join|connect to) is )?(?:currently |temporarily |still )?(?:offline|unavailable|restarting|rebooting|down for upkeep)\b/.test(raw)) return 'blocked';
  if (/\b(?:successfully teleported|you (?:have been |were )?teleported|teleported (?:you )?to (?:your |the )?(?:home|warp)|already (?:at|in) (?:your |this |that )?(?:home|warp)|arrived at (?:your )?home|teleport(?:ation)? (?:successful|complete|completed))\b/.test(raw)) return 'success';
  if (/\b(?:home (?:does not exist|not found|is not set)|no home (?:found|set)|unknown command|you (?:do not|don't) have permission|invalid home)\b/.test(raw)) return 'invalid';
  return '';
}

function position(p) {
  return p && [p.x,p.y,p.z].every(Number.isFinite) ? {x:p.x,y:p.y,z:p.z} : null;
}

class HomeRecovery {
  constructor(manager,session) {
    this.m=manager;
    this.s=session;
    this.stat=manager.stat(session.id);
    this.sentAt=null;
    this.noticeUntil=-1;
    this.nextAt=null;
    this.silent=0;
    this.phase='idle';
  }
  active(){
    return this.m.sessions.get(this.s.id)===this.s && this.s.status==='ONLINE' &&
      !this.s.stopping && !!this.s.client;
  }
  fresh(){
    return this.sentAt!==null && this.m.now()-this.sentAt<=RESPONSE_MS;
  }
  saved(){
    return this.m.account(this.s.id).homeCommand||'';
  }
  setPending(on){
    if(this.stat.maintenancePending===on)return;
    this.stat.maintenancePending=on;
    if(this.active())this.m.checkpoint(this.s);
  }
  status(phase,text){
    this.phase=phase;
    this.stat.recoveryStatus=text;
  }
  clearTimer(){
    const {s,m}=this;
    s.homeToken=null;
    if(s.homeTimer!=null)m.cancel(s.homeTimer);
    s.homeTimer=null;
    this.nextAt=null;
  }
  cancel(preserve=false){
    this.clearTimer();
    this.sentAt=null;
    this.origin=null;
    this.phase='idle';
    if(!preserve)this.setPending(false);
  }
  schedule(ms,task){
    this.clearTimer();
    const {s,m}=this,token=s.homeToken={};
    this.nextAt=m.now()+ms;
    s.homeTimer=m.schedule(()=>{
      if(s.homeToken!==token||!this.active())return;
      s.homeTimer=s.homeToken=null;
      this.nextAt=null;
      task();
    },ms);
  }
  start(seconds){
    const s=this.s;
    if(s.homeAttempted||s.homeTimer!=null)return;
    s.lastHomeCommand=this.saved();
    if(!s.lastHomeCommand){
      this.setPending(false);
      this.status('idle','Disabled');
      return;
    }
    if(!eligible(s.lastHomeCommand))this.setPending(false);
    else if(this.preSpawnBlock)this.setPending(true);
    this.status('scheduled','Scheduled in '+seconds+'s');
    this.schedule(seconds*1000,()=>this.submit(false));
  }
  observeDisconnect(message){
    if(classify(message)==='blocked'||this.noticeUntil>=this.m.now()){
      this.stat.maintenancePending=eligible(this.saved());
    }
    this.cancel(true);
    if(this.stat.maintenancePending)this.status('waiting','Maintenance detected. Waiting to reconnect.');
  }
  // Layer 1. Correlate trusted server feedback with a recent saved command.
  // A broadcast alone never sends a settled bot away from its AFK spot.
  message(value){
    const {s,m}=this;
    if(m.sessions.get(s.id)!==s||s.stopping||s.status==='RECONNECT_WAIT')return;
    const signal=classify(value);
    if(!signal)return;
    if(signal==='blocked'||signal==='notice')this.noticeUntil=m.now()+180000;
    if(signal==='open'){this.noticeUntil=-1;this.preSpawnBlock=false;}
    if(signal==='blocked'&&s.status==='CONNECTING')this.preSpawnBlock=true;
    if(!this.active()||!eligible(s.lastHomeCommand||''))return;
    if(signal==='notice')return;
    if(signal==='open'){
      if(this.stat.maintenancePending && ['waiting','verifying'].includes(this.phase) &&
          (this.nextAt==null||this.nextAt>m.now()+5000)){
        this.status('waiting','Maintenance ended. Returning home soon.');
        this.schedule(5000,()=>this.submit(true));
      }
      return;
    }
    if(signal==='blocked'){
      if(this.phase==='done'||(this.phase==='attention'&&!this.stat.maintenancePending))return;
      if(!s.homeAttempted){
        if(s.homeTimer!=null)this.setPending(true);
        return;
      }
      if(!this.fresh()&&!this.stat.maintenancePending)return;
      if(this.phase==='waiting' && this.nextAt!=null)return;
      this.silent=0;
      if(!this.stat.maintenancePending)m.log(s.id,'Maintenance blocked home recovery. Staying connected.');
      this.setPending(true);
      this.status('waiting','Maintenance active. Waiting to retry home.');
      this.schedule(30000,()=>this.submit(true));
      return;
    }
    if(!this.fresh()&&!(this.stat.maintenancePending&&s.homeAttempted))return;
    if(signal==='success')this.complete('Server reported teleport success.');
    if(signal==='invalid'){
      this.cancel();
      this.status('attention','Check the saved home or command permissions.');
      m.log(s.id,'Server rejected the saved destination. Check home settings.','warning');
    }
  }
  // Layer 2. A single cancellable timer per session handles the initial
  // request, maintenance replies and deferred sends while the menu is busy.
  submit(retry){
    if(!this.active())return;
    const {s,m}=this,current=this.saved();
    if(!current||(retry&&(!eligible(current)||current!==s.lastHomeCommand))){
      this.cancel();
      this.status('idle',current?'Saved for next connection':'Disabled');
      return;
    }
    const wire=s.client._client;
    if(s.bedContainer?.closing||s.gameMenuBusy||(s.edition==='java'&&wire?.state&&wire.state!=='play')){
      this.status('deferred','Waiting for menu or play state');
      this.schedule(500,()=>this.submit(retry));
      return;
    }
    if(retry && (s.gameForm||s.bedContainer||s.javaDialog||s.client.currentWindow)){
      this.status('menu','Menu open. Select or close it to continue.');
      this.schedule(3000,()=>this.submit(true));
      return;
    }
    s.homeAttempted=true;
    s.lastHomeCommand=current;
    if(!eligible(current))this.setPending(false);
    this.origin=this.getPosition();
    this.sentAt=m.now();
    this.phase='submitting';
    if(retry)this.stat.homeRetries++;
    let result;
    try{ result=m.send(s.id,current,true); }
    catch{
      if(!this.active())return;
      this.status('attention','Submission failed');
      m.log(s.id,'Home command submission failed. Check chat and Activity.','warning');
    }
    if(!this.active()||this.phase==='waiting'||this.phase==='done'||!this.fresh())return;
    if(this.stat.maintenancePending){
      this.status('verifying','Checking the home teleport.');
      const delay=SILENT_WAITS[this.silent]??30000;
      this.schedule(delay,()=>this.verify());
    }else if(result){
      this.status('sent',result.status==='submitted'?'Submitted (not server confirmed)':'Unverified submission');
    }
    if(result)m.log(s.id,retry?'Maintenance recovery submitted the saved destination.':'Auto recovery command submitted.');
  }
  // Layer 3. Treat only server success or substantial movement of this bot
  // as evidence. Position stays in memory and is never sent to the dashboard.
  getPosition(){
    return this.s.edition==='bedrock'?this.lastPosition:position(this.s.client?.entity?.position);
  }
  move(p){
    const now=position(p);
    if(now)this.lastPosition=now;
    if(!this.active()||!now||!this.origin||this.sentAt===null)return;
    if(!this.fresh()&&!this.stat.maintenancePending)return;
    const a=this.origin;
    if(Math.hypot(now.x-a.x,now.y-a.y,now.z-a.z)>=8)this.complete('Movement detected after the home command.');
  }
  complete(message){
    const wasPending=this.stat.maintenancePending;
    this.cancel();
    this.noticeUntil=-1;
    this.status('done',message);
    Health.afterMove(this.m,this.s);
    if(wasPending)this.m.log(this.s.id,'Maintenance recovery finished. '+message);
  }
  verify(){
    if(!this.active()||!this.stat.maintenancePending)return;
    this.move(this.getPosition());
    if(!this.stat.maintenancePending)return;
    if(this.s.gameForm||this.s.bedContainer||this.s.javaDialog||this.s.client.currentWindow){
      this.status('menu','Check the server menu. No automatic selection.');
      this.clearTimer();
      this.setPending(false);
      return;
    }
    if(this.silent>=SILENT_WAITS.length){
      this.status('waiting','Home unconfirmed. Waiting for a server notice.');
      this.m.log(this.s.id,'No teleport confirmation. Check the bot or wait for a maintenance update.','warning');
      return;
    }
    this.silent++;
    this.submit(true);
  }
  attach(c,current){
    const on=(source,event,fn)=>source?.on(event,(...args)=>{if(current())fn(...args);});
    if(this.s.edition==='java'){
      on(c,'messagestr',(text,channel,component,sender)=>{
        if(channel==='chat'||channel===0||sender&&!/^0{8}(-0{4}){3}-0{12}$/.test(String(sender)))return;
        this.message(text);
      });
      on(c,'forcedMove',()=>this.move(c.entity?.position));
      on(c._client,'packet',(p,meta)=>{
        if(['set_title_text','set_title_subtitle','action_bar','set_action_bar_text','system_chat'].includes(meta?.name))
          this.message(p?.text??p?.content??p?.message);
      });
    }else{
      on(c,'start_game',p=>{this.entityId=p.runtime_entity_id;this.lastPosition=position(p.player_position);});
      on(c,'move_player',p=>{
        const id=this.entityId??c.entityId;
        if(id!=null&&String(p.runtime_id)===String(id))this.move(p.position);
      });
      on(c,'change_dimension',p=>this.move(p.position));
      on(c,'text',p=>{
        if(p?.source_name||['chat','whisper','announcement',1,7,8].includes(p?.type))return;
        this.message([p?.message,...(Array.isArray(p?.parameters)?p.parameters:[])].join(' '));
      });
      on(c,'set_title',p=>this.message(p?.text));
      on(c,'command_output',p=>{
        for(const result of (Array.isArray(p?.output)?p.output:[]).slice(0,30))
          this.message([result.message_id,...(Array.isArray(result.parameters)?result.parameters:[])].join(' '));
      });
    }
  }
}
module.exports={HomeRecovery,classify,eligible};
