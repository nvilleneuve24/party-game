/* Party shell — everything that isn't one specific game:
   start screen, rooms and join codes, lobby, players and colours, whose turn it is,
   HUD / banner / toast / scoreboard on the big screen, and the phone controller.
   The current game (a module from js/games/) supplies the world, rules and wording.
   Host is authoritative: it runs the game and publishes state; phones only send gestures. */
{
const $=s=>document.querySelector(s);
const esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const COLORS=['#ff4338','#ffd23f','#3fa7ff','#c86bff','#ff8c42','#2ee6c9','#ff6fb5','#b6f04a'];
let mode='start',room=null,rr=null,code='';
// phase: 'lobby' → 'turn' (waiting on the current player) → 'busy' (shot/move playing out) → … → 'done' (scoreboard)
let phase='lobby',turn=null;
const players=new Map();

// What the game module is allowed to see and call.
const S={players,toast,nextTurn,push,banner:updateBanner,sfx:n=>{if(mode==='host')Sfx.play(n)},
  get mode(){return mode},get turn(){return turn},
  get phase(){return phase},set phase(v){phase=v}};
const GAME='golf',game=Games[GAME](S);
const W=game.words;
$('#bTee').textContent=W.start;$('#mReset').textContent=W.reset;$('#mSkip').textContent=W.newRound;

/* ---------- big-screen canvas ---------- */
const cv=$('#cv'),ctx=cv.getContext('2d');let dpr=1,sc=1,ox=0,oy=0;
function resize(){dpr=Math.min(2,devicePixelRatio||1);cv.width=innerWidth*dpr;cv.height=innerHeight*dpr;
  const top=mode==='host'?$('#hud').offsetHeight:0,ah=innerHeight-top;
  sc=Math.min(innerWidth/game.W,ah/game.H)*.97;ox=(innerWidth-game.W*sc)/2;oy=top+(ah-game.H*sc)/2;}
addEventListener('resize',resize);
function render(){
  if(mode==='phone')return;
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.fillStyle='#0c0e0b';ctx.fillRect(0,0,innerWidth,innerHeight);
  ctx.setTransform(dpr*sc,0,0,dpr*sc,dpr*ox,dpr*oy);
  game.render(ctx);
}
let last=performance.now();
function loop(t){const dt=Math.min(.05,(t-last)/1000);last=t;game.update(dt);render();requestAnimationFrame(loop)}

/* ---------- players and turns ---------- */
function addPlayer(id,name,inputId){
  const used=new Set([...players.values()].map(p=>p.color));
  const color=COLORS.find(c=>!used.has(c))||COLORS[players.size%COLORS.length];
  const p={name:String(name||'Player').slice(0,12),color,aim:0,lastInput:inputId};
  game.newPlayer(p);players.set(id,p);
  chips();lobbyList();push();
}
function removePlayer(id){players.delete(id);chips();lobbyList();if(turn===id&&phase==='turn')nextTurn();push()}
function nextTurn(){
  const id=game.pickNext();
  if(id===null){if(players.size){phase='done';turn=null;chips();showScores();push()}else phase='lobby';return}
  turn=id;phase='turn';updateBanner();chips();push();Sfx.play('turn');
}
function newRound(){
  game.newRound();const l=players.get('local');if(l)l.aim=0;
  $('#scores').classList.remove('on');chips();nextTurn();
}
function resetRound(){
  game.resetRound();
  $('#scores').classList.remove('on');if($('#lobby').classList.contains('on')){chips();push();return}
  toast(W.resetToast);nextTurn();
}

/* ---------- big-screen UI ---------- */
function chips(){
  $('#chips').innerHTML=[...players.entries()].map(([id,p])=>{const c=game.chip(p);
    return`<span class="chip${id===turn?' turn':''}${c.done?' done':''}"><span class="dot" style="background:${p.color}"></span>${esc(p.name)} · ${esc(c.text)}</span>`}).join('');
  $('#holeLbl').textContent=game.hudLabel();
}
function lobbyList(){
  $('#lobbylist').innerHTML=players.size?[...players.values()].map(p=>`<span class="chip"><span class="dot" style="background:${p.color}"></span>${esc(p.name)}</span>`).join(''):'<span class="note">No players yet.</span>';
  $('#bTee').disabled=!players.size;
}
function updateBanner(){
  const p=players.get(turn);if(!p||mode!=='host'){$('#banner').classList.remove('on');return}
  const b=game.banner(p);$('#banner').classList.add('on');
  $('#bnTitle').textContent=b.title;$('#bnTitle').style.color=b.color;
  $('#bnSub').textContent=b.sub;
  $('#bnMeter').style.width=`${Math.round((b.meter||0)*100)}%`;
}
let tt;function toast(m){const e=$('#toast');e.textContent=m;e.classList.add('on');clearTimeout(tt);tt=setTimeout(()=>e.classList.remove('on'),1100)}
function showScores(){
  const s=game.scores();
  $('#scoreTitle').textContent=s.title;$('#scoreSub').textContent=s.sub||'';$('#bNext').textContent=s.next||'Next';
  $('#scoreHead').innerHTML='<th>Player</th>'+s.cols.map(c=>`<th class="n">${esc(c)}</th>`).join('');
  $('#scoreBody').innerHTML=s.rows.map(r=>`<tr><td><span class="row" style="gap:8px"><span class="dot" style="background:${r.color}"></span>${esc(r.name)}</span></td>${r.vals.map(v=>`<td class="n">${esc(v)}</td>`).join('')}</tr>`).join('');
  $('#scores').classList.add('on');$('#banner').classList.remove('on');
}

/* ---------- host ---------- */
// Everything phones need, in one message: their status text, whether their controls are on, which layout to show.
function push(){
  if(!rr||mode!=='host')return;
  const pv={};for(const id of players.keys())if(id!=='local')pv[id]=game.phoneView(id);
  rr.presence({role:'host',code,st:{ph:phase,turn,round:game.round(),info:game.info(),lay:game.layout,lo:game.layoutOpts(),
    pl:[...players.entries()].filter(([id])=>id!=='local').map(([id,p])=>({id,n:p.name,c:p.color})),
    pv,dv:game.phoneView(null)}}).catch(()=>{});
}
async function startHost(){
  mode='host';$('#start').classList.remove('on');$('#hud').classList.add('on');$('#lobby').classList.add('on');chips();resize();
  const L='BCDFGHJKLMNPQRSTVWXZ';code=Array.from({length:4},()=>L[Math.floor(Math.random()*L.length)]).join('');
  $('#lobbycode').textContent=$('#hudCode').textContent=code;
  if(!room){$('#lobbyErr').textContent='Phones can’t connect in this view. You can still play on this screen.';return}
  $('#lobbyNet').textContent='Connecting…';rr=await Net.openRoom(code);watchConn($('#lobbyErr'));
  const gone=new Map();
  // Reconcile the player list with who's connected. A phone that vanishes gets 15 s to come back.
  const sync=()=>{
    const here=new Set();
    for(const pr of rr.peers()){
      const ps=pr.presence||{};if(ps.role!=='player'||ps.code!==code||pr.sameTab)continue;
      const id=pr.peer,inp=ps.input;here.add(id);
      if(!players.has(id)){addPlayer(id,ps.name,inp&&inp.id);continue}
      const p=players.get(id);
      if(ps.name&&ps.name!==p.name){p.name=String(ps.name).slice(0,12);chips();lobbyList()}
      if(typeof ps.aim==='number')p.aim=clamp(ps.aim,-45,45);
      if(inp&&inp.id!==p.lastInput){p.lastInput=inp.id;if(turn===id&&phase==='turn')game.onInput(id,inp)}
    }
    const all=rr.peers();$('#lobbyNet').textContent=rr.connected()?`Live · ${all.length} screen${all.length===1?'':'s'} connected`:'Connecting…';
    const now=Date.now();
    for(const id of [...players.keys()]){if(id==='local')continue;
      if(here.has(id))gone.delete(id);else if(!gone.has(id))gone.set(id,now);else if(now-gone.get(id)>15000){gone.delete(id);removePlayer(id)}}
  };
  rr.onPeers(sync,e=>{$('#lobbyErr').textContent='Connection lost ('+e.code+'). Reload to reconnect.'});
  setInterval(()=>{sync();push()},1000);
  push();
}
$('#bHost').onclick=()=>{Sfx.unlock();startHost()};
$('#bTee').onclick=()=>{$('#lobby').classList.remove('on');game.teeOff();nextTurn()};
$('#bNext').onclick=newRound;
$('#bLocal').onclick=$('#mLocal').onclick=()=>{if(players.has('local'))return;addPlayer('local','Couch');$('#lpad').classList.add('on');$('#bLocal').disabled=$('#mLocal').disabled=true};

/* ---------- host menu: test buttons, sound, tuning sliders ---------- */
const menu=$('#menu');
const setMenu=open=>{menu.hidden=!open;$('#bMenu').setAttribute('aria-expanded',open)};
$('#bMenu').onclick=()=>setMenu(menu.hidden);$('#mClose').onclick=()=>setMenu(false);
$('#mReset').onclick=()=>{resetRound();setMenu(false)};
$('#mSkip').onclick=()=>{if($('#lobby').classList.contains('on')){game.regenerate();chips();push()}else newRound();setMenu(false)};
const soundLbl=()=>{$('#mSound').textContent=Sfx.muted?'Off':'On'};soundLbl();
$('#mSound').onclick=()=>{Sfx.setMuted(!Sfx.muted);soundLbl();Sfx.play('turn')};
// Tuning: sliders come from the game; values are saved on this computer.
const TKEY='party-tune-'+GAME;let saved={};try{saved=JSON.parse(localStorage.getItem(TKEY)||'{}')}catch(e){}
$('#tunes').innerHTML=(game.tunables||[]).map(t=>`<label class="tune"><span>${esc(t.label)}</span><b id="tv-${t.key}"></b><input type="range" id="tr-${t.key}" min="${t.min}" max="${t.max}" step="${t.step}"></label>`).join('');
function applyTune(t,v,save){
  v=clamp(+v,t.min,t.max);game.setTune(t.key,v);$('#tr-'+t.key).value=v;$('#tv-'+t.key).textContent=t.fmt?t.fmt(v):v;
  if(save){saved[t.key]=v;localStorage.setItem(TKEY,JSON.stringify(saved));updateBanner();push()}
}
for(const t of game.tunables||[]){applyTune(t,saved[t.key]??t.def,false);$('#tr-'+t.key).oninput=e=>applyTune(t,e.target.value,true)}
$('#mDefaults').onclick=()=>{saved={};localStorage.removeItem(TKEY);for(const t of game.tunables||[])applyTune(t,t.def,false);updateBanner();push()};
addEventListener('keydown',e=>{
  if(mode!=='host')return;if(e.key==='Escape')setMenu(false);const p=players.get('local');
  if(p&&turn==='local'&&phase==='turn'&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){p.aim=clamp(p.aim+(e.key==='ArrowLeft'?-3:3),-45,45);e.preventDefault()}
  if(phase==='done'&&(e.key===' '||e.key==='Enter')){e.preventDefault();newRound()}
});

/* ---------- control layout: swipe pad (phone + local player) ---------- */
// Pull down then flick up. Returns p = power 0–1, a = sideways angle, c = curve −1…1 (or null if not a swing).
// full = flick speed (px per ms) that counts as 100% power; the game can tune it.
function analyze(P,full=2.2){
  if(P.length<3)return null;let lo=0;for(let i=0;i<P.length;i++)if(P[i].y>=P[lo].y)lo=i;
  const F=P.slice(lo);if(F.length<2)return null;const a=F[0],b=F[F.length-1],dx=b.x-a.x,dy=b.y-a.y;
  if(dy>-35)return null;
  let k=F.length-1;while(k>0&&b.t-F[k].t<90)k--;
  const v=Math.hypot(b.x-F[k].x,b.y-F[k].y)/Math.max(16,b.t-F[k].t);
  const len=Math.hypot(dx,dy);let cm=0;for(const q of F){const cr=(dx*(q.y-a.y)-dy*(q.x-a.x))/len;if(Math.abs(cr)>Math.abs(cm))cm=cr}
  let c=clamp(-cm/len*3,-1,1);if(Math.abs(c)<.12)c=0;
  return{p:+clamp((v-.2)/(full-.2),.03,1).toFixed(3),a:+Math.atan2(dx,-dy).toFixed(3),c:+c.toFixed(3)};
}
function swipePad(el,onSwing){
  const c=el.querySelector('canvas'),g=c.getContext('2d');let P=null,fadeT=0;
  const sz=()=>{const r=el.getBoundingClientRect(),d=Math.min(2,devicePixelRatio||1);c.width=r.width*d;c.height=r.height*d;g.setTransform(d,0,0,d,0,0)};
  new ResizeObserver(sz).observe(el);
  const draw=(pts,alpha)=>{const r=el.getBoundingClientRect();g.clearRect(0,0,r.width,r.height);if(!pts||pts.length<2)return;
    g.lineCap=g.lineJoin='round';g.strokeStyle=`rgba(255,255,255,${alpha})`;g.lineWidth=14;g.beginPath();
    pts.forEach((q,i)=>i?g.lineTo(q.x-r.left,q.y-r.top):g.moveTo(q.x-r.left,q.y-r.top));g.stroke();
    const e=pts[pts.length-1];g.beginPath();g.arc(e.x-r.left,e.y-r.top,16,0,7);g.fillStyle=`rgba(255,255,255,${alpha})`;g.fill()};
  el.addEventListener('pointerdown',e=>{if(el.classList.contains('off'))return;el.setPointerCapture(e.pointerId);P=[{x:e.clientX,y:e.clientY,t:e.timeStamp}];cancelAnimationFrame(fadeT);draw(P,.9);e.preventDefault()});
  el.addEventListener('pointermove',e=>{if(!P)return;P.push({x:e.clientX,y:e.clientY,t:e.timeStamp});draw(P,.9)});
  el.addEventListener('pointerup',()=>{if(!P)return;const pts=P;P=null;onSwing(pts);let a=.9;const f=()=>{a-=.04;draw(pts,Math.max(0,a));if(a>0)fadeT=requestAnimationFrame(f)};f()});
  el.addEventListener('pointercancel',()=>{P=null;draw(null)});
}
const describe=s=>`Power ${Math.round(s.p*100)}%${s.c>.15?' · fade right':s.c<-.15?' · draw left':''}`;
swipePad($('#lpad'),pts=>{const s=analyze(pts,game.layoutOpts().full);if(!s){toast('Pull down, flick up');return}if(turn==='local'&&phase==='turn')game.onInput('local',s)});

function watchConn(el){
  let t;const show=ok=>{clearTimeout(t);if(ok){if(/Not connected/.test(el.textContent))el.textContent=''}else t=setTimeout(()=>{el.textContent='Not connected to the game server yet…'},2500)};
  rr.onConnection(show,e=>{el.textContent='Live play unavailable here ('+e.code+').'});
}

/* ---------- phone ---------- */
// The phone knows no game rules: it shows the text and layout the host sends, and sends gestures back.
let myPeer=null,pAim=0,lastRound=0,pName='',pOpts={},wasActive=false;
function phoneRender(){
  if(!rr)return;const pe=rr.peers();const me=pe.find(p=>p.isMe&&p.sameTab);if(me)myPeer=me.peer;
  const host=pe.find(p=>p.presence&&p.presence.role==='host'&&p.presence.code===code);
  const st=host&&host.presence.st;const pad=$('#ppad');
  if(!st){$('#pstatus').textContent='Finding the game…';const hosts=pe.filter(p=>p.presence&&p.presence.role==='host').map(p=>p.presence.code);
    $('#psub').textContent=hosts.length?`Code ${code} not found. Open games: ${hosts.join(', ')}`:`No game screen found yet (${pe.length} connected). Keep the host page open.`;pad.classList.add('off');return}
  if(st.round!==lastRound){lastRound=st.round;pAim=0;sendAim()}
  const mine=(st.pl||[]).find(x=>x.id===myPeer);
  const v=(st.pv&&st.pv[myPeer])||st.dv||{t:'Hang tight',s:''};pOpts=st.lo||{};
  document.querySelectorAll('#phone .layout').forEach(l=>{l.hidden=l.dataset.layout!==(st.lay||'swipe')});
  $('#pdot').style.background=mine?mine.c:'#555';$('#pinfo').textContent=`${st.info||''} · ${code}`;
  const active=!!v.a;
  pad.classList.toggle('off',!active);$('#aimL').disabled=$('#aimR').disabled=!active;
  $('#pstatus').textContent=v.t||'';$('#psub').textContent=v.s||'';
  if(active&&!wasActive){try{navigator.vibrate&&navigator.vibrate(40)}catch(e){}}wasActive=active;
}
function sendAim(){$('#aimLbl').textContent=pAim===0?'Aim: at the pin':`Aim: ${Math.abs(pAim)}° ${pAim<0?'left':'right'}`;if(rr)rr.presence({aim:pAim}).catch(()=>{})}
$('#aimL').onclick=()=>{pAim=clamp(pAim-3,-45,45);sendAim()};
$('#aimR').onclick=()=>{pAim=clamp(pAim+3,-45,45);sendAim()};
swipePad($('#ppad'),pts=>{const s=analyze(pts,+pOpts.full||2.2);
  if(!s){$('#pfeed').textContent='Pull down first, then flick up fast.';return}
  $('#pfeed').textContent=describe(s);
  rr&&rr.presence({input:{id:Date.now().toString(36)+Math.random().toString(36).slice(2,6),...s}}).catch(()=>{$('#pfeed').textContent='Swing didn’t send. Try again.'});
});
$('#bJoin').onclick=()=>{$('#choose').hidden=true;$('#joinForm').hidden=false;$('#code').focus()};
$('#bBack').onclick=()=>{$('#choose').hidden=false;$('#joinForm').hidden=true};
$('#joinForm').addEventListener('submit',async e=>{
  e.preventDefault();const c=$('#code').value.trim().toUpperCase(),n=$('#pname').value.trim();
  if(!/^[A-Z]{4}$/.test(c)){$('#jerr').textContent='The code is 4 letters.';return}
  if(!n){$('#jerr').textContent='Add your name.';return}
  if(!room){$('#jerr').textContent='Phones can’t connect in this view.';return}
  $('#jerr').textContent='Joining…';
  rr=await Net.openRoom(c);code=c;pName=n.slice(0,12);mode='phone';$('#pme').textContent=pName;
  $('#start').classList.remove('on');$('#phone').classList.add('on');
  const hello=()=>rr.presence({role:'player',code,name:pName,aim:pAim}).catch(e=>{$('#pfeed').textContent='Can’t reach the game ('+(e&&e.code||'error')+').'});
  hello();watchConn($('#pfeed'));
  rr.onPeers(phoneRender,e=>{$('#pfeed').textContent='Connection lost ('+e.code+'). Reload to rejoin.'});setInterval(phoneRender,1500);
});

/* ---------- boot ---------- */
resize();requestAnimationFrame(loop);
room=Net.init()||null;
$('#siteUrl').textContent=location.host+location.pathname.replace(/index\.html$/,'');
$('#roomNote').textContent=room?'Host on a TV or laptop, then join from each phone.':'Couldn’t load the connection library. Check your internet and reload.';
if(!room)$('#bJoin').disabled=true;
}
