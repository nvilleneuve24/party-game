/* Older browsers (many smart-TV browsers) lack canvas roundRect, which the game draws panels with. Simple stand-in. */
if(window.CanvasRenderingContext2D&&!CanvasRenderingContext2D.prototype.roundRect){
  CanvasRenderingContext2D.prototype.roundRect=function(x,y,w,h,r){r=Array.isArray(r)?r[0]:r;r=Math.max(0,Math.min(+r||0,Math.abs(w)/2,Math.abs(h)/2));
    this.moveTo(x+r,y);this.arcTo(x+w,y,x+w,y+h,r);this.arcTo(x+w,y+h,x,y+h,r);this.arcTo(x,y+h,x,y,r);this.arcTo(x,y,x+w,y,r);this.closePath();return this}}
/* Connection layer — the only file that talks to Supabase Realtime.
   The rest of the game uses the small room interface returned by openRoom():
   presence(patch), peers(), onPeers(fn), onConnection(fn), connected(), close().
   Free-tier lesson: presence track() is heavily rate-limited, so it is only called when
   role/code/name/pid change; everything frequent goes over broadcast event 'p' (≥150 ms apart,
   plus a 4 s heartbeat). Don't move frequent updates back to presence.
   Each peer carries `seen` = when we last heard from it; a sleeping phone stays in the presence
   list for a while, so use `seen` (not presence) to decide who is really here. */
window.Net=(()=>{
const SB_URL='https://pgtethtszasghevmaboh.supabase.co',SB_KEY='sb_publishable_mLLzkUlO3yfaxeEcNU4QjQ_6uZ-wrR5';
let sb=null;
function init(){
  try{sb=window.supabase.createClient(SB_URL,SB_KEY,{realtime:{params:{eventsPerSecond:20}}});return true}catch(e){return false}
}
async function openRoom(code){
  const me=Math.random().toString(36).slice(2,12);
  const ch=sb.channel('party-'+code.toLowerCase(),{config:{presence:{key:me},broadcast:{self:false}}});
  let mine={},snap=[],conn=false,timer=null,dirty=false,last=0,tracked='';const hs=[],cs=[],latest={},seenAt={};
  const rebuild=()=>{const st=ch.presenceState(),keys=new Set([...Object.keys(st),...Object.keys(latest)]),arr=[];
    for(const k of keys){if(k===me)continue;const m={...((st[k]||[])[(st[k]||[]).length-1]||{})};delete m.presence_ref;
      arr.push({peer:k,isMe:false,sameTab:false,seen:seenAt[k]||0,presence:{...m,...(latest[k]||{})}})}
    arr.unshift({peer:me,isMe:true,sameTab:true,presence:mine});snap=arr;hs.forEach(h=>{try{h({peers:snap})}catch(e){}})};
  const flush=()=>{timer=null;if(!conn||!dirty)return;dirty=false;last=Date.now();
    const id=JSON.stringify({role:mine.role||'',code:mine.code||'',name:mine.name||'',pid:mine.pid||''});
    if(id!==tracked){tracked=id;ch.track(JSON.parse(id)).catch(()=>{tracked=''})}
    ch.send({type:'broadcast',event:'p',payload:{k:me,p:mine}}).catch(()=>{dirty=true})};
  const schedule=()=>{dirty=true;if(timer)return;timer=setTimeout(flush,Math.max(0,150-(Date.now()-last)))};
  const setConn=v=>{if(v===conn)return;conn=v;cs.forEach(h=>h(v));if(v){tracked='';schedule()}};
  ch.on('broadcast',{event:'p'},({payload})=>{if(!payload||typeof payload.k!=='string'||payload.k===me||!payload.p||typeof payload.p!=='object')return;latest[payload.k]=payload.p;seenAt[payload.k]=Date.now();rebuild()});
  ch.on('presence',{event:'sync'},rebuild);
  ch.on('presence',{event:'join'},({key})=>{if(key!==me)schedule()});
  ch.on('presence',{event:'leave'},({key})=>{delete latest[key];rebuild()});
  await new Promise(res=>{let done=false;const fin=()=>{if(!done){done=true;res()}};setTimeout(fin,8000);
    ch.subscribe(s=>{if(s==='SUBSCRIBED'){setConn(true);fin()}else if(s==='CHANNEL_ERROR'||s==='TIMED_OUT'||s==='CLOSED'){setConn(false)}})});
  const hb=setInterval(()=>{if(conn){dirty=true;flush()}},4000);
  return{
    // Leave the room for good (used before reconnecting with a fresh channel).
    close(){clearInterval(hb);clearTimeout(timer);hs.length=0;cs.length=0;try{sb.removeChannel(ch)}catch(e){}},
    presence(patch){for(const k in patch){if(patch[k]===null)delete mine[k];else mine[k]=patch[k]}mine={...mine};rebuild();schedule();return Promise.resolve()},
    peers:()=>snap,connected:()=>conn,
    onPeers(h){hs.push(h);setTimeout(rebuild,0);return()=>{}},
    onConnection(h){cs.push(h);setTimeout(()=>h(conn),0);return()=>{}}
  };
}
return{init,openRoom};
})();
