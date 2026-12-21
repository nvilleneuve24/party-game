/* Party shell — everything that isn't one specific game:
   start screen, rooms and join codes, lobby, players and colours, the ★ Host phone, whose turn it is,
   away/rejoin handling, HUD / banner / toast / scoreboard on the big screen, and the controller
   (phone + on-screen player). The current game (a module from js/games/) supplies world, rules, wording.
   Host screen is authoritative: it runs the game and publishes state; phones only send gestures/commands.

   Player identity: each phone keeps a permanent id (pid) in localStorage, so a phone that sleeps,
   reloads or reconnects comes back as the same player with the same score. */
{
const $=s=>document.querySelector(s);
const esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,6);
const COLORS=['#ff4338','#ffd23f','#3fa7ff','#c86bff','#ff8c42','#2ee6c9','#ff6fb5','#b6f04a'];
// A phone checks in every 4 s; silent for 9 s = away. Away on their turn for 8 s more = skipped.
const QUIET_MS=9000,AWAY_MS=500,SKIP_AWAY_MS=8000,LOBBY_DROP_MS=20000;
let mode='start',room=null,rr=null,code='';
// phase: 'shelf' (picking a game; phones join here) → 'lobby' → ['setup' (players build the next round on their phones)] → 'turn' (waiting on the current player)
//        → 'busy' (shot/move playing out) → … → 'done' (scoreboard)
//        'all' = everyone plays at once (tanks volleys): no one player is up, anyone's input goes to the game.
let phase='lobby',turn=null,joinSeq=0;
const players=new Map();

// What the game module is allowed to see and call.
const S={players,toast,nextTurn,allTurn,push,banner:updateBanner,
  // the big screen's play area shape (width ÷ height, between the top bar and the bottom banner) — games can size their world to it
  aspect:()=>{const hud=$('#hud'),bn=$('#banner');return innerWidth/Math.max(1,innerHeight-((hud&&hud.offsetHeight)||60)-((bn&&bn.offsetHeight)||92))},
  sfx:n=>{if(mode==='host')Sfx.play(n)},
  get mode(){return mode},get turn(){return turn},
  get phase(){return phase},set phase(v){phase=v}};
// The games in the collection, in the order the lobby's Game picker lists them. The big screen remembers the last one.
const GAMES=[['golf','Golf'],['tanks','Tanks'],['forts','Forts']].filter(g=>Games[g[0]]);
// The shelf (game library): each game's box colour and what's printed on its lid. Icons are #ic-<name> in index.html.
const BOXES={
  golf:{c:'#3c8d4f',p:'1–8 players',l:'3, 9 or 18 holes',d:'Everyone builds the hole on their phone, then tees off. Call each other’s shots to earn heckle cards.'},
  tanks:{c:'#c4441f',p:'2–8 players',l:'Best of 3, 5 or 7',d:'Everyone fires at once; last tank standing takes the round. Teams, supply crates and meteors.'},
  forts:{c:'#2b8c8c',p:'1–8 players',l:'Build, then battle',d:'Build a block fort in secret and hide your soldiers, then knock theirs over with a catapult.'}};
const boxOf=k=>BOXES[k]||{c:'#7a4a8c',p:'',l:'',d:''};
const mods={};let GAME='',game=null,W=null;
window._party={get game(){return game},players};   // for the browser tests (and poking around in the console)

/* ---------- big-screen canvas ---------- */
const cv=$('#cv'),ctx=cv.getContext('2d');let dpr=1,sc=1,ox=0,oy=0;
// The space between the top HUD and the bottom bar; the camera fills all of it.
let area={x:0,y:0,w:1,h:1},cam=null;
function resize(){dpr=Math.min(2,devicePixelRatio||1);cv.width=innerWidth*dpr;cv.height=innerHeight*dpr;
  const top=mode==='host'?$('#hud').offsetHeight:0,bot=mode==='host'?$('#banner').offsetHeight:0;
  area={x:0,y:top,w:innerWidth,h:Math.max(1,innerHeight-top-bot)};}
// Camera: game.view() says which part of the world must be visible (e.g. the whole hole). It's fitted into the
// screen area and centred; the rest of the screen shows more of the course around it (kept inside view.lim).
// It glides to a new view rather than jumping.
function camera(dt){
  const t=game.view?game.view():{x:0,y:0,w:game.W,h:game.H};
  if(!cam)cam={...t};else{const a=Math.min(1,dt*3.5);for(const k of ['x','y','w','h'])cam[k]+=(t[k]-cam[k])*a}
  sc=Math.min(area.w/cam.w,area.h/cam.h);
  const vw=area.w/sc,vh=area.h/sc,L=t.lim;let cx=cam.x+cam.w/2,cy=cam.y+cam.h/2;
  if(L){if(vw<L.w)cx=clampN(cx,L.x+vw/2,L.x+L.w-vw/2);if(vh<L.h)cy=clampN(cy,L.y+vh/2,L.y+L.h-vh/2)}
  ox=area.x+area.w/2-cx*sc;oy=area.y+area.h/2-cy*sc;
}
const clampN=(v,a,b)=>Math.max(a,Math.min(b,v));
addEventListener('resize',resize);
function render(dt){
  if(mode==='phone')return;camera(dt||0);
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.fillStyle='#110b07';ctx.fillRect(0,0,innerWidth,innerHeight);
  ctx.setTransform(dpr*sc,0,0,dpr*sc,dpr*ox,dpr*oy);
  game.render(ctx);
}
let last=performance.now();
// Big-screen card pop-up (game.notice(): {title, sub, color, cards:[{i,t,s,on,off}]}).
let nKey='';
function drawNotice(){const n=mode==='host'&&game.notice?game.notice():null,k=JSON.stringify(n);if(k===nKey)return;nKey=k;
  const el=$('#notice');el.classList.toggle('on',!!n);if(!n)return;
  $('#ntTitle').textContent=n.title||'';$('#ntTitle').style.color=n.color||'#fff';$('#ntSub').textContent=n.sub||'';
  const box=$('#ntCards');box.innerHTML='';for(const c of n.cards||[])box.appendChild(cardEl(c))}
// One card face (big screen and phones). Text via textContent.
function cardEl(c,tag='div'){const d=document.createElement(tag);d.className='hcard'+(c.on?' on':'')+(c.off?' off':'');
  const i=document.createElement('span');i.className='hi';i.textContent=c.i||'🃏';const t=document.createElement('b');t.textContent=c.t||'';
  const s=document.createElement('small');s.textContent=c.s||'';d.append(i,t,s);return d}
// The loop always schedules the next frame first, and the game logic, drawing and the card pop-up each run on their own:
// a drawing error on an older browser (TV browsers lag behind) must never freeze the game's timers and turns.
let loopErr=0;
function loop(t){requestAnimationFrame(loop);const dt=Math.min(.05,(t-last)/1000)||0;last=t;
  for(const f of [()=>game.update(dt),()=>render(dt),drawNotice])try{f()}catch(e){if(loopErr++<3){console.error(e);if(mode==='host')toast('Display glitch on this screen',String(e&&e.message||e).slice(0,80))}}}

/* ---------- players, the ★ Host, turns ---------- */
function addPlayer(id,name){
  const used=new Set([...players.values()].map(p=>p.color));
  const color=COLORS.find(c=>!used.has(c))||COLORS[players.size%COLORS.length];
  const p={name:String(name||'Player').slice(0,12),color,aim:0,joined:++joinSeq,away:false,seen:Date.now(),lastInput:null,lastCmd:null};
  game.newPlayer(p);players.set(id,p);
  chips();lobbyList();push();return p;
}
function removePlayer(id){players.delete(id);chips();lobbyList();if(turn===id&&phase==='turn')nextTurn();push()}
// The ★ Host is the earliest-joined phone that's here right now (so it passes on while they're away).
function leaderId(){let best=null;for(const [id,p] of players){if(id==='local'||p.away)continue;if(best===null||p.joined<players.get(best).joined)best=id}return best}
function nextTurn(){
  const id=game.pickNext();
  if(id===null){if(players.size){phase='done';turn=null;chips();showScores();push()}else phase='lobby';return}
  const fresh=id!==turn||phase!=='turn';
  turn=id;phase='turn';if(fresh&&game.onTurn)game.onTurn(id);
  updateBanner();chips();push();if(fresh)Sfx.play('turn');
}
// Everyone plays at once (the game opens this; it calls nextTurn() when the round is over).
function allTurn(){turn=null;phase='all';updateBanner();chips();push();Sfx.play('turn')}
function handleInput(id,m){
  // Calls, card picks and card plays can come from anyone at any time; the game decides if they count.
  if(m&&['call','card','pick'].includes(m.kind)&&game.onSideInput){game.onSideInput(id,m);chips();updateBanner();return}
  if(phase==='setup'){if(game.onSetupInput)game.onSetupInput(id,m);return}
  if(phase==='all'){if(game.onInput)game.onInput(id,m);return}
  if(turn===id&&phase==='turn'){game.onInput(id,m);updateBanner()}
}
// The game's round functions return true when it starts a setup phase; it calls nextTurn() itself when that's done.
function teeOff(){if(!$('#lobby').classList.contains('on')||!players.size)return;$('#lobby').classList.remove('on');turn=null;if(game.teeOff())afterSetupStart();else nextTurn()}
function afterSetupStart(){turn=null;updateBanner();chips();push()}
function newRound(){
  turn=null;const wait=game.newRound();
  $('#scores').classList.remove('on');if(wait)afterSetupStart();else{chips();nextTurn()}
}
function resetRound(){
  const wait=game.resetRound();
  $('#scores').classList.remove('on');if(wait){afterSetupStart();return}if($('#lobby').classList.contains('on')){chips();push();return}
  toast(W.resetToast);turn=null;nextTurn();
}
// Back to the lobby (from anywhere): to change games or settings. Scores start fresh.
function toLobby(){
  if(mode!=='host')return;phase='lobby';turn=null;$('#scores').classList.remove('on');$('#lobby').classList.add('on');
  if(game.toLobby)game.toLobby();else game.regenerate();for(const p of players.values())game.newPlayer(p);
  setupUI($('#lobbyOpts'),setupList(),bigSet);chips();lobbyList();updateBanner();push();
}
/* ---------- the shelf (game library) ----------
   The room's home: the big screen shows every game as a box on a shelf. Players join here once and stay in the
   room all night; picking a box opens that game's lobby (settings), and "Back to the shelf" returns here. */
let shelfSel=0;
function drawShelf(){
  const row=$('#shelfRow');
  if(!row.childElementCount){
    GAMES.forEach(([k,t],i)=>{const B=boxOf(k),b=document.createElement('button');b.className='gbox';b.style.setProperty('--c',B.c);b.setAttribute('role','option');
      b.innerHTML=`<span class="sp">${esc(t)}</span><span class="lid"><svg class="ic"><use href="#ic-${k}"/></svg><b>${esc(t)}</b><small>${esc(B.p)} · ${esc(B.l)}</small><em>${esc(B.d)}</em><span class="open">Open the box</span></span>`;
      b.onclick=()=>{if(shelfSel===i)openGame(i);else{shelfSel=i;drawShelf();push();Sfx.play('tap')}};row.appendChild(b)});
    for(let i=0;i<2;i++){const g=document.createElement('div');g.className='gbox ghost';g.innerHTML='<span class="sp">Coming soon</span>';row.appendChild(g)}}
  row.querySelectorAll('.gbox:not(.ghost)').forEach((b,i)=>{b.classList.toggle('sel',i===shelfSel);b.setAttribute('aria-selected',i===shelfSel)});
}
function showShelf(){
  phase='shelf';turn=null;document.body.classList.add('onShelf');$('#shelf').classList.add('on');
  shelfSel=Math.max(0,GAMES.findIndex(g=>g[0]===GAME));drawShelf();lobbyList();
}
// Back to the shelf from anywhere (menu, lobby, final scores). The game that was running is reset; players stay.
function toShelf(){
  if(mode!=='host'||phase==='shelf')return;setMenu(false);
  $('#scores').classList.remove('on');$('#lobby').classList.remove('on');
  if(game.toLobby)game.toLobby();else game.regenerate();
  showShelf();push();Sfx.play('whoosh');
}
// Take a box down: switch to that game and show its lobby.
function openGame(i){
  const g=GAMES[i];if(mode!=='host'||phase!=='shelf'||!g)return;
  $('#shelf').classList.remove('on');document.body.classList.remove('onShelf');
  useGame(g[0]);toLobby();resize();Sfx.play('thud');
}
function skipRound(){if($('#lobby').classList.contains('on')){game.regenerate();chips();push()}else newRound()}
// Commands from the ★ Host phone (or the big-screen menu).
function runCmd(m){
  if(!m)return;
  if(phase==='shelf'){   // on the shelf only these make sense
    if(m.c==='browse'){const i=+m.g;if(GAMES[i]&&i!==shelfSel){shelfSel=i;drawShelf();push();Sfx.play('tap')}}
    else if(m.c==='open')openGame(+m.g);
    else if(m.c==='sound'){Sfx.setMuted(!Sfx.muted);soundLbl();push()}
    return}
  if(m.c==='shelf'){toShelf();return}
  if(m.c==='start')teeOff();
  else if(m.c==='next'&&phase==='done')newRound();
  else if(m.c==='reset')resetRound();
  else if(m.c==='skip')skipRound();
  else if(m.c==='sound'){Sfx.setMuted(!Sfx.muted);soundLbl();push()}
  else if(m.c==='tune'){const t=(game.tunables||[]).find(t=>t.key===m.k);if(t)applyTune(t,m.v,true)}
  else if(m.c==='lobby')toLobby();
  else if(m.c==='setup'&&phase==='lobby'&&m.vals&&typeof m.vals==='object'){
    // A different game picked: switch, and ignore the rest (those taps were for the old game's settings).
    const gi=GAMES[+m.vals._game];if(gi&&gi[0]!==GAME){useGame(gi[0]);return}
    for(const k of game.setup||[])if(k in m.vals){const t=tuneOf(k);if(t)applyTune(t,m.vals[k],true)}}
  else if(m.c==='setupDefaults'&&phase==='lobby'){for(const k of game.setup||[]){const t=tuneOf(k);if(t)applyTune(t,t.def,true)}}
}

/* ---------- big-screen UI ---------- */
function chips(){
  if(phase==='shelf')return;   // the top bar is hidden on the shelf
  const lead=leaderId();
  $('#chips').innerHTML=[...players.entries()].map(([id,p])=>{const c=game.chip(p);
    return`<span class="chip${id===turn?' turn':''}${c.done?' done':''}${p.away?' away':''}"><span class="dot" style="background:${p.color}"></span>${id===lead?'★ ':''}${esc(p.name)} · ${p.away?'away':esc(c.text)}</span>`}).join('');
}
function lobbyList(){
  const lead=leaderId();
  const list=[...players.entries()].map(([id,p])=>`<span class="chip${p.away?' away':''}"><span class="dot" style="background:${p.color}"></span>${id===lead?'★ ':''}${esc(p.name)}</span>`).join('');
  $('#lobbylist').innerHTML=list||'<span class="note">No players yet.</span>';
  $('#shelfPlayers').innerHTML=list||'<span class="note">Nobody’s here yet. Grab your phones!</span>';
  $('#bTee').disabled=!players.size;
}
function updateBanner(){
  if(mode!=='host')return;
  // The bar is always there on the big screen (so the course never jumps); between turns it shows just the hole.
  const el=$('#banner'),h0=el.offsetHeight;el.classList.add('on');
  const hi=game.barInfo?game.barInfo():{t:game.hudLabel(),s:''};$('#bnHole').textContent=hi.t;$('#bnHoleSub').textContent=hi.s;
  const p=players.get(turn),b=p?game.banner(p):game.bannerAll?game.bannerAll():{title:'',sub:'',color:'',stats:null};
  $('#bnTitle').textContent=b.title;$('#bnTitle').style.color=b.color;
  $('#bnSub').textContent=b.sub;
  $('#bnMeter').style.width=`${Math.round((b.meter||0)*100)}%`;
  const box=$('#bnStats');box.innerHTML='';box.hidden=!b.stats;
  for(const t of b.stats||[]){const d=document.createElement('div');d.className='bn-stat'+(t.w?' w':'');
    const l=document.createElement('small'),v=document.createElement('b');l.textContent=t.l;v.textContent=t.v;
    if(t.arrow!=null){const a=document.createElement('span');a.className='arr';a.textContent='→';a.style.transform=`rotate(${+t.arrow}rad)`;v.append(a)}
    d.append(l,v);box.appendChild(d)}
  if(el.offsetHeight!==h0)resize();
}
let tt;function toast(m,sub){const e=$('#toast');e.textContent=m||'';if(sub){const s=document.createElement('small');s.textContent=sub;e.append(s)}
  e.classList.add('on');clearTimeout(tt);tt=setTimeout(()=>e.classList.remove('on'),sub?1900:1100)}
function showScores(){
  const s=game.scores();
  $('#scoreTitle').textContent=s.title;$('#scoreSub').textContent=s.sub||'';$('#bNext').textContent=s.next||'Next';
  $('#scoreHead').innerHTML='<th>Player</th>'+s.cols.map(c=>`<th class="n">${esc(c)}</th>`).join('');
  $('#scoreBody').innerHTML=s.rows.map(r=>`<tr><td><span class="row" style="gap:8px"><span class="dot" style="background:${r.color}"></span>${esc(r.name)}</span></td>${r.vals.map(v=>`<td class="n">${esc(v)}</td>`).join('')}</tr>`).join('');
  $('#scores').classList.add('on');updateBanner();
}

/* ---------- host: publish state ---------- */
// Lobby and scoreboard wording depends on who the ★ Host is, so the shell adds it here.
function decorate(v,id,lead){
  v={...v};const ln=lead?players.get(lead).name:'';
  if(phase==='shelf'){if(id&&id===lead){v.t='You’re the ★ Host!';v.s='Pick a game off the shelf, then open the box.'}
    else{v.t='You’re in!';v.s=ln?`${ln} is picking a game.`:'Waiting for a game to be picked.'}}
  if(phase==='lobby'){if(id&&id===lead){v.t='You’re the ★ Host!';v.s='Set up the game, then tap Start when everyone’s in.'}else v.s=ln?`Waiting for ${ln} to start.`:'Waiting for the big screen to start.'}
  if(phase==='done'&&id!==lead&&ln)v.s=(v.s?v.s+' · ':'')+`${ln} moves on`;
  return v;
}
const tuneVals={};
// Everything phones need, in one message: their status text and controls, which layout, who the ★ Host is.
function push(){
  if(mode!=='host')return;
  const lead=leaderId(),pv={},sh=phase==='shelf';   // on the shelf no game is running: phones get the shelf, not a game view
  for(const id of players.keys())if(id!=='local')pv[id]=decorate(sh?{}:game.phoneView(id),id,lead);
  if(localCtl&&players.has('local')&&!sh){const lay=game.layout||'swipe';for(const l of [lSwipe,lSling,lBuild])l.hidden=l.dataset.layout!==lay;
    if(lay==='sling')localSling.update(game.phoneView('local'));else if(lay==='build')localBuild.update(game.phoneView('local'),game.sharedMap&&game.sharedMap());
    else localCtl.update(game.phoneView('local'),game.layoutOpts(),game.sharedMap&&game.sharedMap())}
  if(!rr)return;
  rr.presence({role:'host',code,st:{ph:phase,turn,round:sh?'shelf':game.round(),info:sh?'Top Shelf':game.info(),lay:sh?'none':game.layout,lo:sh?{}:game.layoutOpts(),shelf:sh?shelfSel:null,
    leader:lead,nx:phase==='done'?game.scores().next:'',
    pl:[...players.entries()].filter(([id])=>id!=='local').map(([id,p])=>({id,n:p.name,c:p.color})),
    pv,dv:decorate(sh?{}:game.phoneView(null),null,lead),sc:phoneScores(),v:APP_V,map:!sh&&game.sharedMap?game.sharedMap():null,
    menu:lead?{snd:!Sfx.muted,su:phase==='lobby'?setupList():null,t:(game.tunables||[]).filter(t=>t.menu!==false).map(t=>({k:t.key,l:t.label,tg:!!t.toggle,lb:!!t.lobby,d:t.desc||'',min:t.min,max:t.max,step:t.step,v:tuneVals[t.key],x:t.fmt?t.fmt(tuneVals[t.key]):String(tuneVals[t.key])}))}:null}}).catch(()=>{});
}
// The scoreboard for phones (names/colours/numbers only, kept small).
function phoneScores(){if(phase==='lobby'||phase==='shelf'||!game.scores)return null;const s=game.scores();
  return{cols:s.cols,rows:s.rows.map(r=>({n:r.name,c:r.color,v:r.vals}))}}
// If the big screen runs a newer copy of the game than this phone (browser cache), the phone reloads itself
// (at most twice in 2 minutes, so a stubborn cache can't loop).
const APP_V=document.querySelector('meta[name=app-v]').content;
function checkVersion(v){if(!v||v===APP_V||mode!=='phone')return;
  const k='party-reload',r=JSON.parse(sessionStorage.getItem(k)||'[]').filter(t=>Date.now()-t<120000);
  if(r.length>=2)return;r.push(Date.now());sessionStorage.setItem(k,JSON.stringify(r));location.reload()}
async function startHost(){
  mode='host';keepAwake();$('#start').classList.remove('on');$('#hud').classList.add('on');showShelf();updateBanner();resize();
  const L='BCDFGHJKLMNPQRSTVWXZ';code=Array.from({length:4},()=>L[Math.floor(Math.random()*L.length)]).join('');
  $('#lobbycode').textContent=$('#hudCode').textContent=$('#shelfCode').textContent=code;
  if(!room){$('#lobbyErr').textContent=$('#shelfErr').textContent='Phones can’t connect in this view. You can still play on this screen.';return}
  $('#lobbyNet').textContent='Connecting…';rr=await Net.openRoom(code);watchConn($('#lobbyErr'));
  rr.onPeers(sync,e=>{$('#lobbyErr').textContent='Connection lost ('+e.code+'). Reload to reconnect.'});
  setInterval(()=>{sync();push()},1000);
  push();
}
// Reconcile the player list with who's connected.
function sync(){
  if(!rr)return;const now=Date.now(),best=new Map();
  // A phone that reconnected can briefly appear twice; use its newest connection.
  for(const pr of rr.peers()){
    const ps=pr.presence||{};if(ps.role!=='player'||ps.code!==code||pr.sameTab)continue;
    if(!ps.pid||now-(pr.seen||0)>QUIET_MS)continue;   // need its permanent id, and to have heard from it lately
    const id=ps.pid,b=best.get(id);if(!b||(ps.since||0)>(b.since||0))best.set(id,ps);
  }
  let changed=false;
  for(const [id,ps] of best){
    let p=players.get(id);
    if(!p){if(!ps.name)continue;p=addPlayer(id,ps.name);p.lastInput=ps.input&&ps.input.id;p.lastCmd=ps.cmd&&ps.cmd.id;continue}
    p.seen=now;if(p.away){p.away=false;changed=true}
    if(ps.name&&ps.name!==p.name){p.name=String(ps.name).slice(0,12);changed=true}
    if(typeof ps.aim==='number')p.aim=clamp(ps.aim,-45,45);
    // ctl: a controller's live state (slingshot aim, drive button held, ready); only the latest matters.
    if(ps.ctl&&typeof ps.ctl==='object'){const k=JSON.stringify(ps.ctl);if(k!==p.lastCtl){p.lastCtl=k;if(game.onCtl)game.onCtl(id,ps.ctl)}}
    const inp=ps.input;if(inp&&inp.id!==p.lastInput){p.lastInput=inp.id;handleInput(id,inp)}
    const cmd=ps.cmd;if(cmd&&cmd.id!==p.lastCmd){p.lastCmd=cmd.id;if(id===leaderId())runCmd(cmd)}
  }
  for(const [id,p] of [...players]){if(id==='local'||best.has(id))continue;
    if(!p.away&&now-p.seen>AWAY_MS){p.away=true;changed=true}
    if((phase==='lobby'||phase==='shelf')&&now-p.seen>LOBBY_DROP_MS){removePlayer(id);changed=true}}
  // Don't stall the game on someone who's away if another player can go.
  const cur=players.get(turn);
  if(phase==='turn'&&cur&&cur.away&&now-cur.seen>SKIP_AWAY_MS&&game.pickNext()!==turn)nextTurn();
  if(changed){chips();lobbyList();push()}
  $('#shelfErr').textContent=$('#lobbyErr').textContent;
  const all=rr.peers();$('#lobbyNet').textContent=rr.connected()?`Live · ${all.length} screen${all.length===1?'':'s'} connected`:'Connecting…';
}
$('#bHost').onclick=()=>{Sfx.unlock();startHost()};
$('#bTee').onclick=teeOff;
$('#bNext').onclick=()=>runCmd({c:'next'});
$('#bLocal').onclick=$('#mLocal').onclick=$('#sLocal').onclick=()=>{
  if(players.has('local'))return;addPlayer('local','Couch');$('#lpad').classList.add('on');$('#bLocal').disabled=$('#mLocal').disabled=$('#sLocal').disabled=true;push()};
$('#bShelfL').onclick=$('#bShelfS').onclick=()=>runCmd({c:'shelf'});
addEventListener('keydown',e=>{
  if(mode!=='host')return;if(e.key==='Escape')setMenu(false);
  // The shelf works from a keyboard or TV remote: arrows pick a box, Enter opens it.
  if(phase==='shelf'){
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();shelfSel=(shelfSel+(e.key==='ArrowLeft'?-1:1)+GAMES.length)%GAMES.length;
      drawShelf();push();Sfx.play('tap');const b=$('#shelfRow').children[shelfSel];if(b)b.focus()}
    else if(e.key==='Enter'){e.preventDefault();openGame(shelfSel)}
    return}
  if(localCtl&&turn==='local'&&phase==='turn'&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){localCtl.nudge(e.key==='ArrowLeft'?-3:3);e.preventDefault()}
  if(phase==='done'&&(e.key===' '||e.key==='Enter')){e.preventDefault();newRound()}
});

/* ---------- big-screen host menu: test buttons, sound, tuning sliders ---------- */
const menu=$('#menu');
const setMenu=open=>{menu.hidden=!open;$('#bMenu').setAttribute('aria-expanded',open)};
$('#bMenu').onclick=()=>setMenu(menu.hidden);$('#mClose').onclick=()=>setMenu(false);
$('#mReset').onclick=()=>{runCmd({c:'reset'});setMenu(false)};
$('#mSkip').onclick=()=>{runCmd({c:'skip'});setMenu(false)};
$('#mLobby').onclick=()=>{runCmd({c:'lobby'});setMenu(false)};
$('#mShelf').onclick=()=>{runCmd({c:'shelf'});setMenu(false)};
const soundLbl=()=>{$('#mSound').textContent=Sfx.muted?'Off':'On'};soundLbl();
$('#mSound').onclick=()=>{runCmd({c:'sound'});Sfx.play('turn')};
// Tuning: sliders come from the game; values are saved on this computer.
var setupReady=false;  // the setup panel is drawn once every setting has its saved value
// Each game's settings are saved separately on this computer.
let TKEY='',saved={};
// Toggles (t.toggle) show as an on/off button; everything else is a slider.
const tuneOf=k=>(game.tunables||[]).find(t=>t.key===k);
function applyTune(t,v,save){
  v=clamp(+v,t.min,t.max);if(!isFinite(v))return;game.setTune(t.key,v);tuneVals[t.key]=v;
  const tr=$('#tr-'+t.key);
  if(tr){if(t.toggle)tr.textContent=t.fmt?t.fmt(v):v;else{tr.value=v;$('#tv-'+t.key).textContent=t.fmt?t.fmt(v):v}}
  if(setupReady)setupUI($('#lobbyOpts'),setupList(),bigSet);
  if(save){saved[t.key]=v;localStorage.setItem(TKEY,JSON.stringify(saved));updateBanner();push()}
}
// Switch the big screen to another game (lobby only). Builds that game's tuning sliders and loads its saved settings.
function useGame(name){
  if(!Games[name])name=GAMES[0][0];
  GAME=name;game=mods[name]||(mods[name]=Games[name](S));W=game.words;cam=null;
  $('#lobbyGame').textContent=(GAMES.find(g=>g[0]===name)||['',''])[1];
  try{localStorage.setItem('party-game',name)}catch(e){}
  $('#bTee').textContent=W.start;$('#mReset').textContent=$('#pmReset').textContent=W.reset;$('#mSkip').textContent=$('#pmSkip').textContent=W.newRound;
  TKEY='party-tune-'+GAME;saved={};try{saved=JSON.parse(localStorage.getItem(TKEY)||'{}')}catch(e){}
  for(const k in tuneVals)delete tuneVals[k];
  $('#tunes').innerHTML=(game.tunables||[]).filter(t=>t.menu!==false).map(t=>t.toggle?`<div class="row tgl"><span>${esc(t.label)}</span><button class="alt sm" id="tr-${t.key}"></button></div>`
    :`<label class="tune"><span>${esc(t.label)}</span><b id="tv-${t.key}"></b><input type="range" id="tr-${t.key}" min="${t.min}" max="${t.max}" step="${t.step}"></label>`).join('');
  $('#ptunes').innerHTML='';
  const ready=setupReady;setupReady=false;
  for(const t of game.tunables||[]){applyTune(t,saved[t.key]??t.def,false);const tr=$('#tr-'+t.key);if(!tr)continue;
    if(t.toggle)tr.onclick=()=>applyTune(t,tuneVals[t.key]?0:1,true);else tr.oninput=e=>applyTune(t,e.target.value,true)}
  setupReady=ready;
  for(const p of players.values())game.newPlayer(p);
  if(setupReady)setupUI($('#lobbyOpts'),setupList(),bigSet);
  chips();lobbyList();updateBanner();push();
}
// Game setup (lobby): the big-screen card and the ★ Host phone show the same panel (game.setup lists the settings).
// The game itself is picked on the shelf, not here.
function setupList(){
  return((game.setup||[]).map(tuneOf).filter(t=>t&&t.su).map(t=>({k:t.key,l:t.label,d:t.desc||'',type:t.su.type,opts:t.su.opts,parent:t.su.parent||'',v:tuneVals[t.key]})))}
const bigSet=(k,v)=>{if(k==='*'){runCmd({c:'setupDefaults'});return}if(k==='_game'){const g=GAMES[+v];if(g&&phase==='lobby')useGame(g[0]);return}const t=tuneOf(k);if(t)applyTune(t,v,true)};
// Builds the panel once per box, then only updates which buttons are lit. set(key,value); set('*') = defaults.
// pend: values just tapped on this device, shown until the big screen confirms them (so quick taps don't flicker back).
// Phones send every unconfirmed value each time: phone→host messages only keep the latest, so quick taps could get lost.
function setupUI(box,list,set){
  if(!box)return;const sig=list.map(i=>i.k).join(',');
  if(box.dataset.sig!==sig){box.dataset.sig=sig;box.textContent='';box._pend={};
    const head=document.createElement('div');head.className='su-head';
    const h=document.createElement('h3');h.textContent='Game setup';const d=document.createElement('button');d.className='alt sm';d.textContent='Defaults';d.onclick=()=>{box._pend={};set('*')};
    head.append(h,d);box.appendChild(head);
    const send=(k,v)=>{box._pend[k]={v,at:Date.now()};set(k,v,Object.fromEntries(Object.entries(box._pend).map(([k,p])=>[k,p.v])));setupUI(box,box._list,set)};
    for(const it of list){
      const row=document.createElement('div');row.className='su'+(it.parent?' child':'');row.dataset.k=it.k;row.dataset.parent=it.parent;
      const txt=document.createElement('div');txt.className='su-l';const b=document.createElement('b');b.textContent=it.l;txt.appendChild(b);
      if(it.d){const sm=document.createElement('small');sm.textContent=it.d;txt.appendChild(sm)}
      row.appendChild(txt);
      if(it.type==='toggle'){const bt=document.createElement('button');bt.className='alt tg';bt.onclick=()=>send(it.k,row._v?0:1);row.appendChild(bt)}
      else if(it.type==='choice'){const seg=document.createElement('div');seg.className='seg';
        for(const [v,l] of it.opts){const bt=document.createElement('button');bt.className='alt';bt.textContent=l;bt.dataset.v=v;bt.onclick=()=>send(it.k,v);seg.appendChild(bt)}row.appendChild(seg)}
      else if(it.type==='set'){const g=document.createElement('div');g.className='deck';
        for(const [bit,l,sub,need] of it.opts){const bt=document.createElement('button');bt.className='alt dk';bt.dataset.bit=bit;bt.dataset.need=need||'';
          const bb=document.createElement('b');bb.textContent=l;const sm=document.createElement('small');sm.textContent=sub;bt.append(bb,sm);
          bt.onclick=()=>{const nv=row._v^bit;if(nv)send(it.k,nv);else{bt.classList.add('shake');setTimeout(()=>bt.classList.remove('shake'),400)}};g.appendChild(bt)}
        row.appendChild(g)}
      box.appendChild(row)}
  }
  box._list=list;const now=Date.now(),val={};
  for(const it of list){const p=box._pend[it.k];if(p&&(Number(p.v)===Number(it.v)||now-p.at>2500))delete box._pend[it.k];val[it.k]=box._pend[it.k]?Number(box._pend[it.k].v):Number(it.v)}
  for(const it of list){const row=box.querySelector(`.su[data-k="${CSS.escape(it.k)}"]`);if(!row)continue;const v=val[it.k];row._v=v;
    row.hidden=!!it.parent&&!val[it.parent];
    if(it.type==='toggle'){const bt=row.querySelector('.tg');bt.textContent=v?'On':'Off';bt.classList.toggle('on',!!v)}
    else if(it.type==='choice')for(const bt of row.querySelectorAll('.seg button'))bt.classList.toggle('on',Number(bt.dataset.v)===v);
    else if(it.type==='set')for(const bt of row.querySelectorAll('.dk')){const off=!!bt.dataset.need&&!val[bt.dataset.need];
      bt.classList.toggle('on',!!(v&Number(bt.dataset.bit)));bt.classList.toggle('na',off);bt.title=off?'Needs hole building on':''}}
}
useGame(localStorage.getItem('party-game')||'golf');
setupReady=true;setupUI($('#lobbyOpts'),setupList(),bigSet);
$('#mDefaults').onclick=()=>{saved={};localStorage.removeItem(TKEY);for(const t of game.tunables||[])applyTune(t,t.def,false);updateBanner();push()};

/* ---------- control layout: swipe pad ---------- */
// The swing: pull DOWN to set power (how far you pull; pullPx = 100%), then flick UP to hit.
// The upward stroke is accuracy: its angle off straight-up aims the ball off-line, its bend curves it.
// Speed doesn't matter. Letting go without flicking up cancels the swing.
// Returns {p,a,c} (power 0–1, angle in radians, curve −1…1) or {err:'pull'|'flick'}.
function analyze(P,pullPx){
  if(P.length<2)return{err:'pull'};
  let lo=0;for(let i=0;i<P.length;i++)if(P[i].y>=P[lo].y)lo=i;
  const depth=P[lo].y-P[0].y;if(depth<15)return{err:'pull'};
  const F=P.slice(lo);let ti=0;F.forEach((q,i)=>{if(q.y<F[ti].y)ti=i});
  const a=F[0],b=F[ti],rise=a.y-b.y;if(rise<Math.max(30,depth*.3))return{err:'flick'};
  const S=F.slice(0,ti+1),dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
  let cm=0;for(const q of S){const cr=(dx*(q.y-a.y)-dy*(q.x-a.x))/len;if(Math.abs(cr)>Math.abs(cm))cm=cr}
  let c=clamp(-cm/len*3,-1,1);if(Math.abs(c)<.12)c=0;
  return{p:+clamp(depth/pullPx,.03,1).toFixed(3),a:+Math.atan2(dx,-dy).toFixed(3),c:+c.toFixed(3)};
}
// How far off-line the ball starts, in degrees (matches the host's ±0.8 × accuracy-factor mapping).
const lineTxt=(a,k=.6)=>{const d=clamp(a,-.8,.8)*k*180/Math.PI;return Math.abs(d)<1?'on line':`${Math.abs(d).toFixed(0)}° ${d>0?'right':'left'}`};
const curveTxt=c=>c>.6?'slices right':c>.15?'fades right':c<-.6?'hooks left':c<-.15?'draws left':'straight';
const powColor=p=>p<.5?'#8fe36b':p<.85?'#ffd23f':'#ff4338';
// Small flight picture from numbers the host sends: {air:[landX,height], hops:[[x,h],…], roll:x} on a 0–100 track.
// Built as SVG shapes (never host-sent markup), so nothing from the network becomes HTML.
function sketch(sk){
  const NS='http://www.w3.org/2000/svg',svg=document.createElementNS(NS,'svg');svg.setAttribute('viewBox','0 0 120 44');svg.setAttribute('class','sk');svg.setAttribute('aria-hidden','true');
  const add=(tag,a)=>{const e=document.createElementNS(NS,tag);for(const k in a)e.setAttribute(k,a[k]);svg.appendChild(e);return e};
  const G=36,X=v=>8+clamp(+v||0,0,100)*1.04,Y=h=>G-clamp(+h||0,0,40)*2*.95;
  add('line',{x1:2,y1:G+1,x2:118,y2:G+1,class:'gnd'});
  let x=X(0),end=x;
  if(sk&&Array.isArray(sk.air)){const x1=X(sk.air[0]);add('path',{d:`M${x} ${G} Q${(x+x1)/2} ${Y(sk.air[1])} ${x1} ${G}`,class:'arc'});x=end=x1}
  for(const hp of (sk&&Array.isArray(sk.hops)?sk.hops:[]).slice(0,4)){const x1=X(hp[0]);add('path',{d:`M${x} ${G} Q${(x+x1)/2} ${Y(hp[1])} ${x1} ${G}`,class:'hop'});x=end=x1}
  if(sk&&sk.roll!=null){const x1=X(sk.roll);if(x1>x+2){add('line',{x1:x+2,y1:G,x2:x1-4,y2:G,class:'roll'});end=x1}}
  add('path',{d:`M${end} ${G} l-6 -4 v8 z`,class:'tip'});
  add('circle',{cx:X(0),cy:G-3.5,r:3.5,class:'ball'});
  return svg;
}
/* Controller: club choices → distance meter + aim + swipe pad. Your swipe stays drawn until your next turn,
   showing the pull-down (dim), the flick (coloured by power) and a dashed straight line to compare the bend. */
function Controller(root,send,{phone=false,me=()=>null,local=()=>{}}={}){
  root.appendChild($('#ctlTpl').content.cloneNode(true));
  const q=s=>root.querySelector(s),pad=q('.pad'),cvs=pad.querySelector('canvas'),g=cvs.getContext('2d');
  let aim=0,active=false,view={},opts={},trace=null,live=null,chKey='',stKey='',selKey='',holdT=null;
  // Map (placing things on the course): the host sends simple shapes; a tap sends world coordinates back.
  let shared=null,pendTap=null;
  const mb=q('.mapBox'),mc=mb.querySelector('canvas'),mg=mc.getContext('2d');
  function drawMap(){
    if(mb.hidden||!shared)return;const M=shared,w=mb.clientWidth,h=w*M.h/M.w,d=Math.min(2,devicePixelRatio||1);
    // resize when either side changes (each hole's map has its own shape; a stale height left the last map showing below)
    if(mc.width!==Math.round(w*d)||mc.height!==Math.round(h*d)){mc.width=Math.round(w*d);mc.height=Math.round(h*d)}mc.style.height=h+'px';
    // The map may show just part of the world (M.x, M.y = its top-left corner in world units).
    const s=w/M.w,X=+M.x||0,Y=+M.y||0;mg.setTransform(d*s,0,0,d*s,-X*d*s,-Y*d*s);mg.lineCap=mg.lineJoin='round';
    const path=pts=>{mg.beginPath();pts.forEach((p,i)=>i?mg.lineTo(+p[0],+p[1]):mg.moveTo(+p[0],+p[1]))};
    let mine=null;
    for(const o of M.ops||[]){
      if(o.k==='fill'){mg.fillStyle=o.c;mg.fillRect(X,Y,M.w,M.h)}
      else if(o.k==='line'){path(o.pts||[]);if(o.o){mg.strokeStyle=o.o;mg.lineWidth=+o.w+3/s*2;mg.stroke()}mg.strokeStyle=o.c;mg.lineWidth=+o.w;mg.stroke()}
      else if(o.k==='poly'){path(o.pts||[]);mg.closePath();mg.fillStyle=o.c;mg.fill();if(o.o){mg.strokeStyle=o.o;mg.lineWidth=2.5/s;mg.stroke()}}
      else if(o.k==='circle'){mg.beginPath();mg.arc(+o.x,+o.y,+o.r,0,7);mg.fillStyle=o.c;mg.fill();if(o.o){mg.strokeStyle=o.o;mg.lineWidth=2.5/s;mg.stroke()}}
      else if(o.k==='dpoly'){path(o.pts||[]);mg.closePath();mg.setLineDash([10,10]);mg.strokeStyle=o.c;mg.lineWidth=4;mg.stroke();mg.setLineDash([])}
      else if(o.k==='ring'){mg.beginPath();mg.arc(+o.x,+o.y,+o.r,0,7);mg.setLineDash([10,10]);mg.strokeStyle=o.c;mg.lineWidth=4;mg.stroke();mg.setLineDash([])}
      else if(o.k==='mark'){if(o.id===me()){mine=o;continue}mark(o.x,o.y,o.c,o.sym,8/s)}
    }
    const own=pendTap||mine;if(own)mark(own.x,own.y,own.c||'#fff',own.sym||'',10/s,true);
  }
  // A map pin: small dot on the spot, the badge floating above on a stem so the shape underneath stays visible.
  function mark(x,y,c,sym,r,own){
    x=+x;const y0=+y;y=y0-r*2.6;
    mg.beginPath();mg.arc(x,y0,r*.32,0,7);mg.fillStyle='#fff';mg.fill();
    mg.beginPath();mg.moveTo(x,y0);mg.lineTo(x,y+r);mg.strokeStyle='#fff';mg.lineWidth=r*.22;mg.stroke();
    mg.beginPath();mg.arc(+x,+y,r,0,7);mg.fillStyle=c;mg.fill();mg.lineWidth=r*.28;mg.strokeStyle=own?'#fff':'rgba(0,0,0,.6)';mg.stroke();
    mg.fillStyle='#111';mg.font=`800 ${r*1.1}px Barlow,sans-serif`;mg.textAlign='center';mg.textBaseline='middle';mg.fillText(String(sym||'').slice(0,2),+x,+y+r*.05);mg.textBaseline='alphabetic';
  }
  mc.addEventListener('pointerdown',e=>{if(!shared||mb.hidden)return;e.preventDefault();const r=mc.getBoundingClientRect(),x=(+shared.x||0)+(e.clientX-r.left)/r.width*shared.w,y=(+shared.y||0)+(e.clientY-r.top)/r.height*shared.h;
    const prev=(shared.ops||[]).find(o=>o.k==='mark'&&o.id===me());pendTap={x,y,c:prev?prev.c:'#fff',sym:prev?prev.sym:'',t:Date.now()};drawMap();
    send({input:{id:uid(),kind:'tap',x:Math.round(x),y:Math.round(y)}})});
  new ResizeObserver(()=>drawMap()).observe(mb);
  // A club tap shows straight away (pendSel) while the host confirms; null = a pending "Change".
  let pendSel,pendInfo=null,pendT=0;
  const setAim=v=>{aim=clamp(v,-45,45);q('.aimLbl').textContent=aim===0?'Aim: at the pin':`Aim: ${Math.abs(aim)}° ${aim<0?'left':'right'}`;send({aim})};
  // Hold ◀ ▶ to keep turning.
  const hold=(btn,d)=>{const stop=()=>{clearTimeout(holdT);holdT=null};
    btn.addEventListener('pointerdown',e=>{if(btn.disabled)return;e.preventDefault();setAim(aim+d);const rep=()=>{setAim(aim+d);holdT=setTimeout(rep,70)};holdT=setTimeout(rep,350)});
    ['pointerup','pointerleave','pointercancel'].forEach(ev=>btn.addEventListener(ev,stop))};
  hold(q('.aimL'),-3);hold(q('.aimR'),3);
  q('.chg').onclick=()=>{if(view.inst){pendSel=null;pendT=Date.now()+4000;update(view,opts)}send({input:{id:uid(),kind:'choose',v:null}})};
  const size=()=>{const r=pad.getBoundingClientRect(),d=Math.min(2,devicePixelRatio||1);cvs.width=r.width*d;cvs.height=r.height*d;g.setTransform(d,0,0,d,0,0);draw()};
  new ResizeObserver(size).observe(pad);
  const line=(pts,col,w,dash)=>{if(pts.length<2)return;g.setLineDash(dash||[]);g.strokeStyle=col;g.lineWidth=w;g.beginPath();pts.forEach((p,i)=>i?g.lineTo(p.x,p.y):g.moveTo(p.x,p.y));g.stroke();g.setLineDash([])};
  const pullPx=()=>pad.getBoundingClientRect().height*(+opts.pull||.5);
  const label=(txt,x,y,col)=>{g.font='800 12px Barlow,sans-serif';g.textAlign='right';g.fillStyle=col;g.fillText(txt,x,y)};
  // Guide lines from where the finger went down: Pin (how far to pull for the pin) and 100%.
  function guides(P0,pin,w){
    const full=P0.y+pullPx(),B=boostOf();
    g.setLineDash([5,6]);g.strokeStyle=B>1?'rgba(255,210,63,.8)':'rgba(255,255,255,.55)';g.lineWidth=2;g.beginPath();g.moveTo(10,full);g.lineTo(w-10,full);g.stroke();label(B>1?`⚡ ${Math.round(B*100)}%`:'100%',w-12,full-6,B>1?'#ffd23f':'rgba(255,255,255,.8)');
    if(B>1){const y=P0.y+pullPx()/B;g.strokeStyle='rgba(255,255,255,.45)';g.beginPath();g.moveTo(10,y);g.lineTo(w-10,y);g.stroke();label('100%',w-12,y-6,'rgba(255,255,255,.7)')}
    if(pin!=null&&pin<=100){const py=P0.y+pullPx()*pin/100;g.strokeStyle='#ff4338';g.beginPath();g.moveTo(10,py);g.lineTo(w-10,py);g.stroke();label('Pin',w-12,py-6,'#ff8a80')}
    g.setLineDash([]);
  }
  // Draws a pull (coloured by power) and the forward stroke (white), with a dashed straight-up line to judge accuracy.
  function stroke(P,pow,done){
    let lo=0;P.forEach((p,i)=>{if(p.y>=P[lo].y)lo=i});
    const pull=P.slice(0,lo+1),fl=P.slice(lo),col=powColor(pow);
    line(pull,col,12);
    if(fl.length>1){const top=Math.min(...fl.map(q=>q.y));line([P[lo],{x:P[lo].x,y:top}],'rgba(255,255,255,.5)',2,[6,7]);line(fl,'#fff',done?10:12)}
    g.beginPath();g.arc(P[lo].x,P[lo].y,7,0,7);g.fillStyle=col;g.fill();
    const e=P[P.length-1];g.beginPath();g.arc(e.x,e.y,done?10:15,0,7);g.fillStyle='rgba(255,255,255,.9)';g.fill();
  }
  const boostOf=()=>+view.boost||1;
  const depthPow=P=>clamp((Math.max(...P.map(q=>q.y))-P[0].y)/pullPx(),0,1);
  function draw(){
    const r=pad.getBoundingClientRect();g.clearRect(0,0,r.width,r.height);g.lineCap=g.lineJoin='round';
    const pts=live||(trace&&trace.pts);if(!pts)return;
    guides(pts[0],live?view.pin:trace.pin,r.width);
    stroke(pts,live?depthPow(live):(trace.s&&trace.s.p)||0,!live);
  }
  pad.addEventListener('pointerdown',e=>{if(pad.classList.contains('off'))return;pad.setPointerCapture(e.pointerId);const r=pad.getBoundingClientRect();
    live=[{x:e.clientX-r.left,y:e.clientY-r.top,t:e.timeStamp}];trace=null;q('.demo').hidden=true;q('.hint').textContent='';draw();e.preventDefault()});
  // While pulling, the power meter fills live.
  pad.addEventListener('pointermove',e=>{if(!live)return;const r=pad.getBoundingClientRect();live.push({x:e.clientX-r.left,y:e.clientY-r.top,t:e.timeStamp});
    const bw=Math.round(depthPow(live)*100),pw=Math.round(bw*boostOf());q('.pow').style.width=`${bw}%`;
    const lowest=Math.max(...live.map(p=>p.y)),cur=live[live.length-1].y;
    q('.feed').textContent=cur<lowest-12?`Power ${pw}% · now flick!`:`Power ${pw}%${bw>=100?' (max)':''}`;draw()});
  pad.addEventListener('pointerup',()=>{if(!live)return;const pts=live;live=null;
    const s=analyze(pts,pullPx());
    if(s.err){trace=null;draw();q('.pow').style.width='0%';
      q('.feed').textContent=s.err==='pull'?'Pull down to set power, then flick up.':'Swing cancelled: flick up to hit. Pull again.';
      q('.hint').textContent='Pull down to set power… then flick up ↑';return}
    trace={pts,s,pin:view.pin};draw();
    q('.feed').textContent=`Power ${Math.round(s.p*100*boostOf())}% · ${lineTxt(s.a,+opts.acc||.6)} · ${curveTxt(s.c)}`;
    q('.pow').style.width=`${Math.round(s.p*100)}%`;
    try{localStorage.setItem('party-swings',(+localStorage.getItem('party-swings')||0)+1)}catch(e){}
    send({input:{id:uid(),kind:'swing',...s}});
  });
  pad.addEventListener('pointercancel',()=>{live=null;draw()});
  function update(v,o,sh){
    v=v||{};view=v;opts=o||{};shared=sh||null;
    if(pendTap&&(Date.now()-pendTap.t>2500||((shared&&shared.ops)||[]).some(m=>m.k==='mark'&&m.id===me()&&Math.hypot(m.x-pendTap.x,m.y-pendTap.y)<3)))pendTap=null;
    if(pendSel!==undefined){if(!v.a||v.sel===pendSel||Date.now()>pendT)pendSel=undefined;
      else v={...v,sel:pendSel,...(pendSel?{selTxt:pendInfo.t,selSk:pendInfo.sk}:{})}}
    const was=active;active=!!v.a;
    if(active&&!was){trace=null;live=null;q('.feed').textContent='';q('.pow').style.width='0%';setAim(0);
      if(phone){try{navigator.vibrate&&navigator.vibrate(40)}catch(e){}}}
    // side: choices for a player who isn't up (call the shot, heckle cards); no pad, no buzz.
    const choosing=(active||v.side)&&v.ch&&!v.sel,ready=active&&!!v.sel;
    // Stat tiles (to pin / lie / wind) on your turn.
    const stats=q('.stats'),sk=JSON.stringify(active&&v.stats||null);stats.hidden=!(active&&Array.isArray(v.stats));
    if(sk!==stKey){stKey=sk;stats.innerHTML='';for(const t of (active&&v.stats)||[]){const d=document.createElement('div');d.className='stat'+(t.w?' w':'');
      const l=document.createElement('small'),b=document.createElement('b');l.textContent=t.l;b.textContent=t.v;d.append(l,b);stats.appendChild(d)}}
    mb.hidden=!(active&&v.map&&shared);drawMap();
    const ch=q('.choices');ch.hidden=!choosing;
    if(choosing){const key=JSON.stringify(v.ch)+v.chT;if(key!==chKey){chKey=key;q('.chT').textContent=v.chT||'';const list=q('.chList');list.innerHTML='';
      if(v.side)list.classList.add('side');else list.classList.remove('side');
      for(const c of v.ch){const b=document.createElement('button');if(c.rec)b.className='rec';if(c.on)b.classList.add('picked');if(c.card)b.classList.add('card');
        const t=document.createElement('span');t.textContent=c.t;b.append(t);
        if(c.sk)b.append(sketch(c.sk));else if(c.s){const sm=document.createElement('small');sm.textContent=c.s;b.append(sm)}
        if(c.rec){const r=document.createElement('span');r.className='recTag';r.textContent='Recommended';b.append(r)}
        b.onclick=()=>{
          if(c.local){local(c.local);return}   // handled on this device (e.g. open the card hand)
          if(c.k){b.classList.add('picked');send({input:{id:uid(),kind:c.k,v:c.v}});return}   // calls/cards: host's next update confirms
          if(view.inst){pendSel=c.v;pendInfo=c;pendT=Date.now()+4000;send({input:{id:uid(),kind:'choose',v:c.v}});update(view,opts);return}
          // Other picks: light the tapped button and lock the list until the next question arrives.
          list.querySelectorAll('button').forEach(x=>x.disabled=true);b.classList.add('picked');
          send({input:{id:uid(),kind:'choose',v:c.v}});
          const k=chKey;setTimeout(()=>{if(chKey===k)list.querySelectorAll('button').forEach(x=>{x.disabled=false;x.classList.remove('picked')})},4000)};
        list.appendChild(b)}}}else chKey='';
    q('.sel').hidden=!ready;
    if(ready){const k2=JSON.stringify([v.selTxt,v.selSk]);if(k2!==selKey){selKey=k2;q('.selTxt').textContent=v.selTxt||'';const box=q('.selSk');box.innerHTML='';if(v.selSk)box.append(sketch(v.selSk))}}
    // The meter is always there while you can swing, so nothing shifts under your finger mid-pull.
    const showDist=ready||(!!trace&&!!trace.s);q('.dist').hidden=!showDist;
    {const B=boostOf(),tk=B>1?['0%','25%','50%','75%','100%','⚡125%']:['0%','25%','50%','75%','100%'],tq=q('.ticks');
     if(tq.dataset.k!==tk.join()){tq.dataset.k=tk.join();tq.textContent='';for(const t of tk){const e=document.createElement('span');e.textContent=t;tq.appendChild(e)}}
     q('.dist').classList.toggle('boost',B>1)}
    const pin=q('.pin');pin.hidden=!(ready&&v.pin!=null);
    if(ready&&v.pin!=null){const at=clamp(v.pin,0,100);pin.style.left=`${at}%`;pin.classList.toggle('r',at>78);pin.classList.toggle('l',at<22);
      pin.querySelector('span').textContent=v.pin>100?'Pin is past 100% ▶':`Pin ${v.pin}%`}
    if(ready&&!trace&&!live)q('.pow').style.width='0%';   // (never reset the meter mid-pull)
    q('.aim').hidden=!ready;
    // Pad only when you can swing, or to keep showing your last swing.
    pad.hidden=choosing||(!ready&&!trace);pad.classList.toggle('off',!ready);
    q('.demo').hidden=!(ready&&!trace&&!live&&(+localStorage.getItem('party-swings')||0)<3);
    q('.hint').textContent=ready?(trace||live?'':'Start near the top. Pull down to set power… then flick up ↑'):trace?'':active?'':'Wait for your turn';
    draw();
  }
  return{update,resetAim:()=>setAim(0),nudge:d=>setAim(aim+d)};
}
/* ---------- control layout: slingshot (tanks) ----------
   Drag back anywhere on the pad, like pulling a slingshot: the shot goes the opposite way to your finger's movement
   (the meter stays in the middle of the pad; the band shows the pull from there),
   and the further you pull, the more power (a pull of PULL × the pad's short side = 100%). Letting go locks the shot in
   and marks you Ready; drag again to change it before the volley fires. ◀ ▶ / − + nudge the angle and power by 1.
   Weapon row (sl.wp: [key, name, uses left; −1 = unlimited, −2 = recharging]). Drive buttons move the tank while held
   (only if the game sends sl.drive). Taunt buttons at the bottom.
   GHOST mode (sl.ghost, after being knocked out): a mini-map of the battlefield (sl.mini); drag along it to move your
   ghost, tap "Drop bomb" to arm it for this volley (sl.gcd > 0 = recharging).
   The phone owns its state and sends it as live state: ctl {a angle° (0 = right, 90 = straight up), p power 0–1,
   d drive −1/0/1, w weapon, ok = the volley number you're ready for, s = which aim reset (seq) from the host it builds on,
   gx ghost position 0–1, gb = volley number the ghost bomb is armed for, tt = [taunt, counter]}. */
const TAUNT_TXT=['Missed me!','Oops…','Nice shot!','Bye bye!','Ha ha!','Not again!'];
function SlingPad(root,send){
  root.innerHTML=`<div class="sling">
    <div class="slRead">
      <div class="nud"><button class="alt aL" aria-label="Aim more left">◀</button><div><small>Angle</small><b class="angV">–</b></div><button class="alt aR" aria-label="Aim more right">▶</button></div>
      <div class="nud"><button class="alt pL" aria-label="Less power">−</button><div><small>Power</small><b class="powV">–</b></div><button class="alt pR" aria-label="More power">+</button></div>
    </div>
    <div class="wpns"></div>
    <div class="spad off"><canvas></canvas><div class="hint"></div></div>
    <div class="gpad" hidden><canvas></canvas><div class="hint"></div></div>
    <div class="drive"><button class="alt dL">◀ Drive</button><div class="fuel"><i></i><span>Fuel</span></div><button class="alt dR">Drive ▶</button></div>
    <button class="go ready">Ready</button>
    <button class="go gdrop" hidden>Drop bomb</button>
    <p class="feed"></p>
    <div class="taunts">${TAUNT_TXT.map((t,i)=>`<button class="alt" data-i="${i}">${t}</button>`).join('')}</div></div>`;
  const q=s=>root.querySelector(s),pad=q('.spad'),cvs=pad.querySelector('canvas'),g=cvs.getContext('2d');
  const gpad=q('.gpad'),gcv=gpad.querySelector('canvas'),gg=gcv.getContext('2d');
  const PULL=.42;
  let ang=45,pow=.6,seq=-1,volley=-1,ready=false,d=0,active=false,view={},drag=null;
  let w='shell',gx=.5,gArm=false,tt=null,tauntK=Math.floor(Math.random()*1e6),lastTaunt=0,wpSig='';
  const ghost=()=>!!(view.sl&&view.sl.ghost);
  // manual (sl.manual): letting go only sets the aim; the big button fires it (one shot, can't be changed after).
  const manual=()=>!!(view.sl&&view.sl.manual);
  // The barrel's limits (0 = right, 90 = up): 0–180 on level ground, wider on a slope (the host sends lo/hi).
  const lim=()=>{const sl=view.sl||{};return[Number.isFinite(sl.lo)?sl.lo:0,Number.isFinite(sl.hi)?sl.hi:180]};
  const out=()=>send({ctl:{a:ang,p:+pow.toFixed(3),d,w,ok:ready?volley:0,s:seq,gx:+gx.toFixed(3),gb:gArm?volley:0,tt}});
  const fullPx=()=>{const r=pad.getBoundingClientRect();return Math.max(60,Math.min(r.width,r.height)*PULL)};
  const wpOf=k=>(view.sl&&view.sl.wp||[]).find(x=>x[0]===k);
  const usable=k=>{const x=wpOf(k);return!!x&&(x[2]===-1||x[2]>0)};
  const show=()=>{const sl=view.sl,gh=ghost();q('.sling').hidden=!sl;
    q('.angV').textContent=`${ang}°`;q('.powV').textContent=`${Math.round(pow*100)}%`;
    q('.slRead').hidden=gh;pad.hidden=gh;gpad.hidden=!gh;q('.wpns').hidden=gh||!(sl&&sl.wp);
    const rb=q('.ready');rb.hidden=!active||gh;rb.textContent=manual()?(ready?'Launched!':'🔥 Fire!'):ready?'✓ Ready (tap to change)':w==='shield'?'Ready (shield up)':'Ready to fire';rb.className=ready?'alt ready on':'go ready';
    for(const b of root.querySelectorAll('.nud button'))b.disabled=!active||w==='shield'||manual()&&ready;
    const dv=q('.drive');dv.hidden=gh||!(sl&&sl.drive);q('.fuel i').style.width=`${Math.round(clamp(+(sl&&sl.fuel)||0,0,1)*100)}%`;
    for(const b of dv.querySelectorAll('button'))b.disabled=!active||!(sl&&sl.fuel>0);
    // weapons
    const box=q('.wpns'),list=sl&&sl.wp||[],sig=list.map(x=>x[0]).join();
    if(sig!==wpSig){wpSig=sig;box.innerHTML='';for(const [k,name] of list){const b=document.createElement('button');b.className='alt';b.dataset.k=k;
      b.innerHTML=`<span>${name}</span><small></small>`;b.onclick=()=>{if(!active||!usable(k))return;w=k;ready=false;out();
        q('.feed').textContent=k==='shield'?'Shield: blocks all damage this volley, but you don’t fire. Not two volleys in a row.':'';show()};box.appendChild(b)}}
    for(const b of box.querySelectorAll('button')){const x=wpOf(b.dataset.k);if(!x)continue;const n=x[2];
      b.querySelector('small').textContent=n===-1?(x[0]==='shield'?'ready':'∞'):n===-2?'next turn':`×${n}`;
      b.disabled=!active||!(n===-1||n>0);b.classList.toggle('on',w===x[0])}
    // ghost bomb button
    const gb=q('.gdrop'),cd=sl&&sl.gcd>0,off=sl&&sl.gon===false;gb.hidden=!gh;
    gb.disabled=!active||cd||off;gb.textContent=off?'Ghost bombs are off':cd?'Bomb recharging… next volley':gArm?'✓ Bomb armed (tap to cancel)':'Drop bomb here';
    gb.className=gArm&&!cd?'alt gdrop ready on':'go gdrop';
    pad.classList.toggle('off',!active||w==='shield'||manual()&&ready);gpad.classList.toggle('off',!active);
    for(const b of root.querySelectorAll('.taunts button'))b.disabled=!sl;
    if(gh)drawGhost();else draw()};
  // Arrow in the shot direction, coloured by power.
  function arrow(x,y,a,len,col,lw){const ex=x+Math.cos(a)*len,ey=y-Math.sin(a)*len;
    g.strokeStyle=col;g.lineWidth=lw;g.lineCap='round';g.beginPath();g.moveTo(x,y);g.lineTo(ex,ey);g.stroke();
    const h=Math.max(10,lw*2.2);g.beginPath();g.moveTo(ex+Math.cos(a)*h*.4,ey-Math.sin(a)*h*.4);g.lineTo(ex-Math.cos(a-.5)*h,ey+Math.sin(a-.5)*h);g.lineTo(ex-Math.cos(a+.5)*h,ey+Math.sin(a+.5)*h);g.closePath();g.fillStyle=col;g.fill()}
  const fit=(c,el)=>{const r=el.getBoundingClientRect(),dp=Math.min(2,devicePixelRatio||1);
    if(c.width!==Math.round(r.width*dp)||c.height!==Math.round(r.height*dp)){c.width=Math.round(r.width*dp);c.height=Math.round(r.height*dp)}
    c.getContext('2d').setTransform(dp,0,0,dp,0,0);return r};
  function draw(){
    if(pad.hidden)return;const r=fit(cvs,pad);g.clearRect(0,0,r.width,r.height);
    const F=fullPx(),a=ang*Math.PI/180;
    // The meter always sits in the middle of the pad; the finger can start anywhere (only how far it moves counts).
    const o={x:r.width/2,y:r.height/2};
    if(w==='shield'){g.beginPath();g.arc(o.x,o.y,F*.7,0,7);g.fillStyle='rgba(127,211,255,.15)';g.fill();g.lineWidth=4;g.strokeStyle='#7fd3ff';g.stroke();
      g.font='800 16px Barlow,sans-serif';g.textAlign='center';g.fillStyle='#7fd3ff';g.fillText('Shield up: no shot this volley',o.x,o.y+5);return}
    const [lo,hi]=lim();g.setLineDash([6,8]);g.strokeStyle='rgba(255,255,255,.28)';g.lineWidth=2;g.beginPath();g.arc(o.x,o.y,F,-hi*Math.PI/180,-lo*Math.PI/180);g.stroke();g.setLineDash([]);
    g.font='800 11px Barlow,sans-serif';g.fillStyle='rgba(255,255,255,.5)';g.textAlign='left';g.fillText('100%',o.x+F+4,o.y-2);
    if(drag&&drag.f){const k=Math.min(1,F/Math.max(1,drag.len)),bx=o.x+(drag.f.x-drag.o.x)*k,by=o.y+(drag.f.y-drag.o.y)*k;   // the band, from the middle
      g.strokeStyle='rgba(255,255,255,.55)';g.lineWidth=3;g.beginPath();g.moveTo(o.x,o.y);g.lineTo(bx,by);g.stroke();
      g.beginPath();g.arc(bx,by,13,0,7);g.fillStyle='rgba(255,255,255,.9)';g.fill()}
    arrow(o.x,o.y,a,Math.max(14,pow*F),powColor(pow),7);
    g.beginPath();g.arc(o.x,o.y,6,0,7);g.fillStyle='#fff';g.fill();
  }
  // Ghost mini-map: the ground, the tanks still in, and your ghost with a dashed drop line.
  function drawGhost(){
    const r=fit(gcv,gpad),W2=r.width,H2=r.height,m=view.sl&&view.sl.mini;gg.clearRect(0,0,W2,H2);
    const top=H2*.3,y=v=>top+(H2-top)*v/99;
    if(m){gg.beginPath();gg.moveTo(0,H2);m.h.forEach((v,i)=>gg.lineTo(i/(m.h.length-1)*W2,y(v)));gg.lineTo(W2,H2);gg.closePath();gg.fillStyle='#5e3b20';gg.fill();
      if(m.sea){gg.fillStyle='rgba(40,110,170,.7)';gg.fillRect(0,y(m.sea),W2,H2)}
      for(const [x,c] of m.tk){const tx=x*W2,hi=m.h[Math.round(x*(m.h.length-1))];gg.fillStyle=c;gg.fillRect(tx-7,y(hi)-8,14,8)}}
    const gxp=gx*W2;gg.setLineDash([5,6]);gg.strokeStyle='rgba(255,255,255,.5)';gg.lineWidth=2;gg.beginPath();gg.moveTo(gxp,top*.75);gg.lineTo(gxp,H2);gg.stroke();gg.setLineDash([]);
    gg.fillStyle='#f4f1ff';gg.beginPath();gg.arc(gxp,top*.5,13,Math.PI,0);gg.lineTo(gxp+13,top*.5+14);gg.lineTo(gxp-13,top*.5+14);gg.closePath();gg.fill();
    gg.fillStyle='#14161a';gg.beginPath();gg.arc(gxp-5,top*.5-2,2.5,0,7);gg.arc(gxp+5,top*.5-2,2.5,0,7);gg.fill();
  }
  // Finger moved from o to f: the shot goes from f back through o, kept inside the barrel's limits.
  function fromDrag(o,f){const dx=f.x-o.x,dy=f.y-o.y,len=Math.hypot(dx,dy);
    const [lo,hi]=lim();let deg=Math.atan2(dy,-dx)*180/Math.PI;   // −180…180
    if(deg<lo&&deg+360<=hi)deg+=360;
    if(deg<lo||deg>hi){const dist=a=>Math.abs(((deg-a)%360+540)%360-180);deg=dist(lo)<=dist(hi)?lo:hi}   // outside the limits: the nearer end
    ang=Math.round(deg);pow=clamp(len/fullPx(),.05,1);pow=Math.round(pow*100)/100;return len}
  pad.addEventListener('pointerdown',e=>{if(!active||w==='shield'||manual()&&ready)return;pad.setPointerCapture(e.pointerId);const r=pad.getBoundingClientRect();
    drag={o:{x:e.clientX-r.left,y:e.clientY-r.top},f:null,len:0};q('.hint').textContent='';e.preventDefault();draw()});
  pad.addEventListener('pointermove',e=>{if(!drag)return;const r=pad.getBoundingClientRect();drag.f={x:e.clientX-r.left,y:e.clientY-r.top};
    drag.len=Math.hypot(drag.f.x-drag.o.x,drag.f.y-drag.o.y);if(drag.len>12){fromDrag(drag.o,drag.f);out()}show()});
  pad.addEventListener('pointerup',()=>{if(!drag)return;const ok=drag.len>12;drag=null;
    if(ok&&manual()){out();q('.feed').textContent='Aim set. Tap Fire! when you’re happy (or drag again).'}
    else if(ok){ready=true;out();q('.feed').textContent='Locked in! Drag again to change it.';try{navigator.vibrate&&navigator.vibrate(25)}catch(e){}}
    else q('.feed').textContent='Drag back further, then let go.';show()});
  pad.addEventListener('pointercancel',()=>{drag=null;draw()});
  // ghost: touch or drag along the mini-map to move
  let gdrag=false;const gmove=e=>{const r=gpad.getBoundingClientRect();gx=clamp((e.clientX-r.left)/r.width,0,1);out();drawGhost()};
  gpad.addEventListener('pointerdown',e=>{if(!active)return;gdrag=true;gpad.setPointerCapture(e.pointerId);e.preventDefault();gmove(e)});
  gpad.addEventListener('pointermove',e=>{if(gdrag)gmove(e)});
  ['pointerup','pointercancel'].forEach(ev=>gpad.addEventListener(ev,()=>{gdrag=false}));
  new ResizeObserver(()=>{ghost()?drawGhost():draw()}).observe(root);
  // Hold a nudge button to keep going.
  const hold=(btn,f)=>{let t=null;const stop=()=>{clearTimeout(t);t=null};
    btn.addEventListener('pointerdown',e=>{if(btn.disabled)return;e.preventDefault();f();out();show();const rep=()=>{f();out();show();t=setTimeout(rep,70)};t=setTimeout(rep,350)});
    ['pointerup','pointerleave','pointercancel'].forEach(ev=>btn.addEventListener(ev,stop))};
  hold(q('.aL'),()=>{ang=clamp(ang+1,...lim())});hold(q('.aR'),()=>{ang=clamp(ang-1,...lim())});
  hold(q('.pL'),()=>{pow=clamp(Math.round(pow*100-1)/100,.05,1)});hold(q('.pR'),()=>{pow=clamp(Math.round(pow*100+1)/100,.05,1)});
  // Drive: held = moving. Sent as state, so a lost "let go" can't leave the tank driving.
  const drv=(btn,dir)=>{btn.addEventListener('pointerdown',e=>{if(btn.disabled)return;e.preventDefault();btn.setPointerCapture(e.pointerId);d=dir;out()});
    ['pointerup','pointercancel','lostpointercapture'].forEach(ev=>btn.addEventListener(ev,()=>{if(d===dir){d=0;out()}}))};
  drv(q('.dL'),-1);drv(q('.dR'),1);
  q('.ready').onclick=()=>{if(!active)return;
    if(manual()){if(ready)return;ready=true;out();q('.feed').textContent='Launched!';try{navigator.vibrate&&navigator.vibrate(30)}catch(e){}show();return}
    ready=!ready;out();q('.feed').textContent=ready?'Ready! You can still change your shot.':'Not ready. Aim, then tap Ready.';show()};
  q('.gdrop').onclick=()=>{if(!active)return;gArm=!gArm;out();q('.feed').textContent=gArm?'Your bomb drops when the volley fires.':'';show()};
  for(const b of root.querySelectorAll('.taunts button'))b.onclick=()=>{const now=Date.now();if(now-lastTaunt<1600||!view.sl)return;lastTaunt=now;
    tt=[+b.dataset.i,++tauntK];out();b.classList.add('sent');setTimeout(()=>b.classList.remove('sent'),400)};
  function update(v){
    v=v||{};view=v;const sl=v.sl;
    if(sl){
      // A new round: the host resets everyone's aim; take it.
      if(sl.seq!==seq){seq=sl.seq;ang=clamp(Math.round(+sl.ang||45),0,180);pow=clamp(+sl.pow||.6,.05,1);w=sl.w||'shell';ready=false;d=0;gArm=false;
        if(Number.isFinite(sl.gx))gx=sl.gx;out()}
      if(sl.turn!==volley){volley=sl.turn;ready=false;d=0;gArm=false;q('.feed').textContent='';
        if(sl.wp&&!usable(w))w='shell';if(sl.ghost&&Number.isFinite(sl.gx))gx=sl.gx;out()}
      if(sl.wp&&!usable(w)&&w!=='shell'){w='shell';out()}
      if(!sl.fuel&&d){d=0;out()}
      if(!sl.ghost){const [lo,hi]=lim(),c=clamp(ang,lo,hi);if(c!==ang&&!drag){ang=c;out()}}   // moved onto flatter ground: keep the aim inside the limits
    }
    const was=active;active=!!(v.a&&sl);
    if(active&&!was){try{navigator.vibrate&&navigator.vibrate(40)}catch(e){}}
    if(!active&&d){d=0;out()}
    if(!active){drag=null;gdrag=false}
    q('.hint').textContent=ghost()?(active?'Drag to move your ghost':'Ghost: wait for the next volley'):active?(ready||w==='shield'?'':manual()?'Drag back to aim · then tap Fire!':'Drag back to aim · let go to lock in'):sl&&sl.hint!=null?String(sl.hint):sl?'Wait for the next volley':'';
    gpad.querySelector('.hint').textContent=q('.hint').textContent;
    if(!active&&!sl)q('.feed').textContent='';
    show();
  }
  return{update};
}
/* ---------- control layout: build pad (forts) ----------
   A side-view building grid. Shared from the host (st.map): {k:'build', seq, C, R (grid size in cells),
   types:[[w,h,shape 'rect'|'tri'|'man', sup = things can rest on top]], bp:[pieces per side: [id,type,c,r,owner slot]], pc:{slot: colour}}.
   Per phone (view.bd): {seq, team, me (my slot), dir (+1 = enemy to the right), done, ack, note:{k,t}, tray:[[kind,label,count,[type,…]]]}.
   One finger: drag a piece around (on a touch screen it floats just above your finger) and it drops onto whatever is
   below it; let go to place it, or drag off the grid to cancel. Two fingers: pinch to zoom, drag to pan
   (mouse: the wheel zooms, right- or middle-drag pans). "Take back" tool: tap one of your own pieces.
   The pad only checks the simple rules for its green/red preview (inside the area, no overlap, something flat
   underneath); the host decides and sends a note when it refuses. Changes go out as numbered ops and are resent until
   the host acknowledges them (bd.ack), because only a phone's latest message gets through. */
function BuildPad(root,send){
  root.innerHTML=`<div class="bpad">
    <div class="bpView"><canvas></canvas><div class="bpZoom"><button class="alt zIn" aria-label="Zoom in">+</button><button class="alt zOut" aria-label="Zoom out">−</button><button class="alt zFit">Fit</button></div><div class="hint"></div></div>
    <div class="bpTray"></div>
    <div class="bpTools"><button class="alt bpRot">⟲ Turn</button><button class="alt bpDel">✋ Take back</button><button class="go bpDone">Done</button></div>
    <p class="feed"></p></div>`;
  const q=s=>root.querySelector(s),box=q('.bpView'),cv=box.querySelector('canvas'),g=cv.getContext('2d'),trayBox=q('.bpTray');
  let view={},bd=null,map=null,seq=-1,ops=[],opN=0,lastSend=0,sel='',rot=0,tool='place',noteK=-1,active=false,traySig='',mapSig='';
  const vw={z:0,ox:0,oy:0,fitZ:1,fit:true};
  let pts=new Map(),mode=null,ghost=null,delT=null,pin=null;
  const types=()=>map&&map.types||[];
  const kind=()=>bd&&bd.tray.find(x=>x[0]===sel);
  const pendingOf=k=>ops.filter(o=>o.k==='place'&&types()[o.t]&&kind2(o.t)===k).length;
  const kind2=t=>{const x=bd&&bd.tray.find(k=>k[3].includes(t));return x?x[0]:''};
  const left=x=>x[2]-pendingOf(x[0])+ops.filter(o=>o.k==='remove'&&o.kind===x[0]).length;
  const isDone=()=>{for(let i=ops.length-1;i>=0;i--)if(ops[i].k==='done')return ops[i].v;return!!(bd&&bd.done)};
  // Pieces as shown: the host's list, minus my pending removals, plus my pending placements.
  function shown(){
    if(!map||!bd)return[];const rm=new Set(ops.filter(o=>o.k==='remove').map(o=>o.id));
    const list=((map.bp||[])[bd.team]||[]).filter(p=>!rm.has(p[0])).map(p=>({id:p[0],t:p[1],c:p[2],r:p[3],s:p[4]}));
    for(const o of ops)if(o.k==='place')list.push({id:-o.n,t:o.t,c:o.c,r:o.r,s:bd.me,pend:true});return list}
  function occ(list){const C=map.C,R=map.R,a=new Float64Array(C*R),byId=new Map();
    for(const p of list){byId.set(p.id,p);const ty=types()[p.t];if(!ty)continue;
      for(let dc=0;dc<ty[0];dc++)for(let dr=0;dr<ty[1];dr++){const c=p.c+dc,r=p.r+dr;if(c>=0&&r>=0&&c<C&&r<R)a[r*C+c]=p.id}}return{a,byId}}
  function fits(o,t,c,r){const ty=types()[t];if(!ty||c<0||r<0||c+ty[0]>map.C||r+ty[1]>map.R)return false;
    for(let dc=0;dc<ty[0];dc++)for(let dr=0;dr<ty[1];dr++)if(o.a[(r+dr)*map.C+c+dc])return false;return true}
  function sup(o,t,c,r){if(r===0)return true;const ty=types()[t];
    for(let dc=0;dc<ty[0];dc++){const id=o.a[(r-1)*map.C+c+dc];if(id){const p=o.byId.get(id),pt=p&&types()[p.t];if(pt&&pt[3])return true}}return false}
  // Where a piece held at (c,r) ends up: nudged up out of anything it overlaps, then dropped onto something flat.
  function land(o,t,c,r){const ty=types()[t];c=clamp(c,0,map.C-ty[0]);r=clamp(r,0,map.R-ty[1]);
    let k=0;while(!fits(o,t,c,r)&&k<6&&r+1<=map.R-ty[1]){r++;k++}
    if(!fits(o,t,c,r))return{c,r,ok:false,why:'Something’s already there.'};
    while(r>0&&!sup(o,t,c,r)&&fits(o,t,c,r-1))r--;
    const ok=sup(o,t,c,r);return{c,r,ok,why:ok?'':'It needs something flat underneath it.'}}
  // view: z = pixels per cell; (ox, oy) = screen position of the grid's bottom-left corner.
  // FLOOR px of floor always stay visible under the grid: on a touch screen the piece floats above your finger,
  // so to put something on the bottom row your finger has to be down there.
  const FLOOR=58,maxZ=()=>Math.max(vw.fitZ*5,48);
  function fitView(){const r=box.getBoundingClientRect();if(!map||!r.width)return;const z=Math.min((r.width-16)/map.C,(r.height-14-FLOOR)/map.R);
    vw.fitZ=z;vw.z=z;vw.ox=(r.width-map.C*z)/2;vw.oy=(r.height-FLOOR+map.R*z)/2+4;vw.fit=true}
  function clampView(){const r=box.getBoundingClientRect(),gw=map.C*vw.z,gh=map.R*vw.z;
    vw.ox=gw<=r.width?(r.width-gw)/2:clamp(vw.ox,r.width-gw-30,30);vw.oy=gh+FLOOR<=r.height?(r.height-FLOOR+gh)/2+4:clamp(vw.oy,r.height-FLOOR,gh+30)}
  function zoomAt(f,sx,sy){if(!map)return;const z=clamp(vw.z*f,vw.fitZ,maxZ()),wx=(sx-vw.ox)/vw.z,wy=(vw.oy-sy)/vw.z;
    vw.z=z;vw.ox=sx-wx*z;vw.oy=sy+wy*z;vw.fit=z<=vw.fitZ+1e-6;clampView();draw()}
  const toCell=(sx,sy)=>({x:(sx-vw.ox)/vw.z,y:(vw.oy-sy)/vw.z});
  const loc=e=>{const r=cv.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top,in:e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom}};
  function pieceAt(p){const c=toCell(p.x,p.y),cc=Math.floor(c.x),rr=Math.floor(c.y);
    return shown().find(pc=>{const ty=types()[pc.t];return ty&&cc>=pc.c&&cc<pc.c+ty[0]&&rr>=pc.r&&rr<pc.r+ty[1]})||null}
  function moveGhost(p,ptype){
    const k=kind();if(!k||left(k)<=0){ghost=null;feed(k?`No ${k[1].toLowerCase()}s left. Pick another piece.`:'Pick a piece below.');draw();return}
    const t=k[3][rot%k[3].length],ty=types()[t];if(!ty)return;const lift=ptype==='touch'?ty[1]*vw.z/2+34:0;
    const c=toCell(p.x,p.y-lift),s=land(occ(shown()),t,Math.round(c.x-ty[0]/2),Math.round(c.y-ty[1]/2));
    ghost={t,...s,fx:p.x,fy:p.y,lift,inside:p.in};draw()}
  cv.addEventListener('pointerdown',e=>{if(!map||!bd)return;e.preventDefault();try{cv.setPointerCapture(e.pointerId)}catch(_){}const p=loc(e);pts.set(e.pointerId,{...p,type:e.pointerType});
    if(pts.size===2){ghost=null;delT=null;const [a,b]=[...pts.values()];mode='pinch';pin={d:Math.hypot(a.x-b.x,a.y-b.y)||1,mx:(a.x+b.x)/2,my:(a.y+b.y)/2,z:vw.z,ox:vw.ox,oy:vw.oy};draw();return}
    if(pts.size>2)return;
    if(e.pointerType==='mouse'&&e.button!==0||!active){mode='pan';pin={x:p.x,y:p.y,ox:vw.ox,oy:vw.oy};return}
    if(tool==='del'){mode='del';delT=pieceAt(p);draw();return}
    mode='place';q('.hint').textContent='';moveGhost(p,e.pointerType)});
  cv.addEventListener('pointermove',e=>{const pp=pts.get(e.pointerId);if(!pp)return;const p=loc(e);Object.assign(pp,p);
    if(mode==='pinch'&&pts.size>=2){const [a,b]=[...pts.values()],d=Math.hypot(a.x-b.x,a.y-b.y)||1,mx=(a.x+b.x)/2,my=(a.y+b.y)/2;
      const z=clamp(pin.z*d/pin.d,vw.fitZ,maxZ()),wx=(pin.mx-pin.ox)/pin.z,wy=(pin.oy-pin.my)/pin.z;vw.z=z;vw.ox=mx-wx*z;vw.oy=my+wy*z;vw.fit=false;clampView();draw()}
    else if(mode==='pan'){vw.ox=pin.ox+p.x-pin.x;vw.oy=pin.oy+p.y-pin.y;vw.fit=false;clampView();draw()}
    else if(mode==='place')moveGhost(p,pp.type);
    else if(mode==='del'){const t=pieceAt(p);if(delT&&(!t||t.id!==delT.id))delT=null;draw()}});
  function up(e,cancel){const pp=pts.get(e.pointerId);if(!pp)return;pts.delete(e.pointerId);
    if(mode==='place'&&!cancel&&ghost){
      if(!pp.in)feed('Cancelled.');else if(ghost.ok){queue({k:'place',t:ghost.t,c:ghost.c,r:ghost.r});feed('')}else feed(ghost.why||'Can’t go there.',true)}
    if(mode==='del'&&!cancel&&delT){if(delT.pend)feed('Wait a moment, that one is still being placed.');else if(delT.s!==bd.me)feed('That’s a teammate’s piece. You can only take back your own.',true);
      else{queue({k:'remove',id:delT.id,kind:kind2(delT.t)});feed('')}}
    if(mode==='pinch'&&pts.size)mode='wait';
    if(!pts.size){mode=null;ghost=null;delT=null}
    draw()}
  cv.addEventListener('pointerup',e=>up(e,false));cv.addEventListener('pointercancel',e=>up(e,true));
  cv.addEventListener('wheel',e=>{e.preventDefault();const p=loc(e);zoomAt(Math.exp(-e.deltaY*.0015),p.x,p.y)},{passive:false});
  cv.addEventListener('contextmenu',e=>e.preventDefault());
  box.addEventListener('gesturestart',e=>e.preventDefault());   // iPhone: don't zoom the whole page
  const zc=f=>{const r=box.getBoundingClientRect();zoomAt(f,r.width/2,r.height/2)};
  q('.zIn').onclick=()=>zc(1.5);q('.zOut').onclick=()=>zc(1/1.5);q('.zFit').onclick=()=>{fitView();draw()};
  q('.bpRot').onclick=()=>{const k=kind();if(!k||k[3].length<2)return;rot=(rot+1)%k[3].length;tool='place';ui()};
  q('.bpDel').onclick=()=>{tool=tool==='del'?'place':'del';ui()};
  q('.bpDone').onclick=()=>{if(!active)return;queue({k:'done',v:!isDone()});ui()};
  function feed(t,warn){const f=q('.feed');f.textContent=t||'';f.classList.toggle('warn',!!warn)}
  function queue(op){op.n=++opN;ops.push(op);flush();ui()}
  function flush(){if(!ops.length||!bd)return;lastSend=Date.now();send({input:{id:uid(),kind:'ops',b:seq,ops:ops.map(o=>({...o}))}})}
  setInterval(()=>{if(ops.length&&Date.now()-lastSend>1200)flush()},600);   // resend anything the host hasn't confirmed yet
  // Little pictures of each piece for the tray buttons (SVG shapes, nothing from the network becomes HTML).
  function icon(k,turned){const NS='http://www.w3.org/2000/svg',s=document.createElementNS(NS,'svg');s.setAttribute('viewBox','0 0 40 40');s.setAttribute('aria-hidden','true');
    const add=(tag,a)=>{const e=document.createElementNS(NS,tag);for(const n in a)e.setAttribute(n,a[n]);s.appendChild(e)};
    const R=turned?{transform:'rotate(90 20 20)'}:{};
    if(k==='cube')add('rect',{x:10,y:10,width:20,height:20,rx:2,fill:'#d9a566',stroke:'#5a3a1a','stroke-width':2});
    else if(k==='brick')add('rect',{x:3,y:13,width:34,height:15,rx:2,fill:'#c48a4e',stroke:'#5a3a1a','stroke-width':2,...R});
    else if(k==='plank')add('rect',{x:1,y:17,width:38,height:6,rx:1.5,fill:'#dcb27a',stroke:'#5a3a1a','stroke-width':2,...R});
    else if(k==='roof')add('path',{d:'M4 30 L36 30 L20 12 Z',fill:'#d24b3e',stroke:'#5a1a1a','stroke-width':2});
    else{add('circle',{cx:20,cy:10,r:5,fill:'#6fae4c'});add('rect',{x:14,y:16,width:12,height:13,rx:2,fill:'#6fae4c'});add('rect',{x:11,y:30,width:18,height:4,fill:'#2c5a1c'})}
    return s}
  function ui(){
    const tray=bd?bd.tray:[],sig=tray.map(x=>x[0]).join()+'|'+rot+sel;
    // Start on the first piece you have. When one runs out it stays picked (and says so), so you never place a piece you didn't choose.
    if(bd&&(!sel||!tray.some(x=>x[0]===sel))){const nx=tray.find(x=>left(x)>0)||tray[0];if(nx){sel=nx[0];rot=0}}
    if(sig!==traySig){traySig=tray.map(x=>x[0]).join()+'|'+rot+sel;trayBox.textContent='';
      for(const x of tray){const b=document.createElement('button');b.className='alt';b.dataset.k=x[0];
        const nm=document.createElement('span');nm.textContent=x[1];const ct=document.createElement('small');b.append(icon(x[0],x[0]===sel&&rot===1),nm,ct);
        b.onclick=()=>{if(sel===x[0]&&tool==='place'&&x[3].length>1)rot=(rot+1)%x[3].length;else{sel=x[0];rot=0}tool='place';ui()};trayBox.appendChild(b)}}
    for(const b of trayBox.querySelectorAll('button')){const x=tray.find(t=>t[0]===b.dataset.k);if(!x)continue;const n=left(x);
      b.querySelector('small').textContent=`×${n}`;b.disabled=!active;b.classList.toggle('on',tool==='place'&&sel===x[0]);b.classList.toggle('empty',n<=0)}
    const k=kind(),rb=q('.bpRot');rb.disabled=!active||!k||k[3].length<2||tool!=='place';
    const db=q('.bpDel');db.disabled=!active;db.classList.toggle('on',tool==='del');
    const dn=q('.bpDone'),d=isDone();dn.disabled=!active;dn.textContent=d?'✓ Done':'Done';dn.className=d?'alt bpDone on':'go bpDone';
    const mineN=shown().filter(p=>p.s===(bd&&bd.me)).length;
    q('.hint').textContent=!active?'':tool==='del'?'Tap one of your pieces to take it back':mineN?'':'Drag a piece onto the grid · pinch to zoom';
    draw()}
  function draw(){
    const r=box.getBoundingClientRect(),d=Math.min(2,devicePixelRatio||1);if(!r.width||!r.height)return;
    if(cv.width!==Math.round(r.width*d)||cv.height!==Math.round(r.height*d)){cv.width=Math.round(r.width*d);cv.height=Math.round(r.height*d)}
    g.setTransform(d,0,0,d,0,0);g.clearRect(0,0,r.width,r.height);if(!map||!bd)return;
    if(!vw.z||vw.fit)fitView();
    const z=vw.z,C=map.C,R=map.R,X=c=>vw.ox+c*z,Y=rr=>vw.oy-rr*z;
    g.fillStyle='#2a3552';g.fillRect(X(0),Y(R),C*z,R*z);
    g.fillStyle='#6b4528';g.fillRect(0,Y(0),r.width,r.height);g.fillStyle='#8a5a32';g.fillRect(X(0),Y(0),C*z,r.height);g.fillStyle='#b07a45';g.fillRect(0,Y(0),r.width,3);
    g.lineWidth=1;g.strokeStyle='rgba(255,255,255,.06)';g.beginPath();
    for(let c=0;c<=C;c++){g.moveTo(X(c),Y(0));g.lineTo(X(c),Y(R))}for(let rr=0;rr<=R;rr++){g.moveTo(X(0),Y(rr));g.lineTo(X(C),Y(rr))}g.stroke();
    g.strokeStyle='rgba(255,255,255,.15)';g.beginPath();
    for(let c=0;c<=C;c+=2){g.moveTo(X(c),Y(0));g.lineTo(X(c),Y(R))}for(let rr=0;rr<=R;rr+=2){g.moveTo(X(0),Y(rr));g.lineTo(X(C),Y(rr))}g.stroke();
    const pcCol=s=>(map.pc||{})[s]||'#999';
    for(const p of shown()){const ty=types()[p.t];if(!ty)continue;const x=X(p.c),y=Y(p.r+ty[1]),w=ty[0]*z,h=ty[1]*z,own=p.s===bd.me;
      g.globalAlpha=p.pend?.55:own?1:.8;g.lineWidth=Math.max(1.5,z*.16);g.strokeStyle=pcCol(p.s);
      if(ty[2]==='man'){const cx=x+w/2;g.fillStyle='#6fae4c';g.beginPath();g.arc(cx,y+h*.17,w*.3,0,7);g.fill();g.fillRect(cx-w*.3,y+h*.3,w*.6,h*.5);g.fillStyle=pcCol(p.s);g.fillRect(x+w*.05,y+h*.84,w*.9,h*.16)}
      else if(ty[2]==='tri'){g.beginPath();g.moveTo(x,y+h);g.lineTo(x+w,y+h);g.lineTo(x+w/2,y);g.closePath();g.fillStyle='#c9604a';g.fill();g.stroke()}
      else{g.fillStyle=own?'#d9a566':'#b98d5c';g.fillRect(x,y,w,h);const i=g.lineWidth/2;g.strokeRect(x+i,y+i,w-2*i,h-2*i)}
      g.globalAlpha=1}
    if(delT){const ty=types()[delT.t];if(ty){const x=X(delT.c),y=Y(delT.r+ty[1]),w=ty[0]*z,h=ty[1]*z;g.strokeStyle='#ff4338';g.lineWidth=3;g.strokeRect(x,y,w,h);
      g.beginPath();g.moveTo(x+4,y+4);g.lineTo(x+w-4,y+h-4);g.moveTo(x+w-4,y+4);g.lineTo(x+4,y+h-4);g.stroke()}}
    if(ghost){const ty=types()[ghost.t],x=X(ghost.c),y=Y(ghost.r+ty[1]),w=ty[0]*z,h=ty[1]*z,ok=ghost.ok&&ghost.inside;
      g.globalAlpha=ghost.inside?1:.35;g.fillStyle=ok?'rgba(143,227,107,.5)':'rgba(255,67,56,.45)';g.strokeStyle=ok?'#8fe36b':'#ff4338';g.lineWidth=2.5;
      if(ty[2]==='tri'){g.beginPath();g.moveTo(x,y+h);g.lineTo(x+w,y+h);g.lineTo(x+w/2,y);g.closePath();g.fill();g.stroke()}else{g.fillRect(x,y,w,h);g.strokeRect(x,y,w,h)}
      if(ghost.lift){g.setLineDash([4,5]);g.strokeStyle='rgba(255,255,255,.5)';g.lineWidth=1.5;g.beginPath();g.moveTo(ghost.fx,ghost.fy);g.lineTo(x+w/2,y+h);g.stroke();g.setLineDash([])}
      g.globalAlpha=1}
    g.font='800 14px Barlow,sans-serif';g.fillStyle='rgba(255,138,128,.95)';g.textAlign=bd.dir>0?'right':'left';g.fillText(bd.dir>0?'Enemy this way →':'← Enemy this way',bd.dir>0?r.width-10:10,r.height-8);
  }
  new ResizeObserver(()=>{if(map){if(vw.fit)fitView();else clampView()}draw()}).observe(box);
  function update(v,sh){
    view=v||{};const nb=view.bd||null;map=sh&&sh.k==='build'?sh:null;
    if(nb&&nb.seq!==seq){seq=nb.seq;ops=[];opN=nb.ack||0;vw.fit=true;tool='place';rot=0;sel='';noteK=nb.note?nb.note.k:-1;feed('')}
    bd=nb;active=!!(view.a&&bd&&map);
    const ms=map?map.C+'x'+map.R:'';if(ms!==mapSig){mapSig=ms;vw.fit=true}
    if(bd){ops=ops.filter(o=>o.n>bd.ack);
      if(bd.note&&bd.note.k!==noteK){noteK=bd.note.k;feed(bd.note.t,true);try{navigator.vibrate&&navigator.vibrate(60)}catch(e){}}}
    if(!active){pts.clear();mode=null;ghost=null;delT=null}
    ui();
  }
  return{update};
}
// The on-screen player ("Couch") uses the same controllers, wired straight into the game.
const lpad=$('#lpad'),lSwipe=document.createElement('div'),lSling=document.createElement('div'),lBuild=document.createElement('div');
lSwipe.className=lSling.className=lBuild.className='layout';lSwipe.dataset.layout='swipe';lSling.dataset.layout='sling';lBuild.dataset.layout='build';lpad.append(lSwipe,lSling,lBuild);
const localCtl=Controller(lSwipe,m=>{const p=players.get('local');if(!p)return;
  if(typeof m.aim==='number')p.aim=m.aim;if(m.input)handleInput('local',m.input);push()},{me:()=>'local'});
const localSling=SlingPad(lSling,m=>{if(m.ctl&&players.has('local')&&game.onCtl)game.onCtl('local',m.ctl)});
const localBuild=BuildPad(lBuild,m=>{if(m.input&&players.has('local'))handleInput('local',m.input)});

function watchConn(el){
  let t;const show=ok=>{clearTimeout(t);if(ok){if(/Not connected|Reconnecting/.test(el.textContent))el.textContent=''}else t=setTimeout(()=>{el.textContent='Not connected to the game server yet…'},2500)};
  rr.onConnection(show,e=>{el.textContent='Live play unavailable here ('+e.code+').'});
}

/* ---------- phone ---------- */
// The phone knows no game rules: it shows what the host sends and sends gestures/commands back.
let pid=localStorage.getItem('party-pid');if(!pid){pid=uid()+uid();localStorage.setItem('party-pid',pid)}
let pAim=0,lastRound='',pName='',lastHostSt=null,lastHostAt=0,connecting=false,lastConnect=0,pmenuOpen=false;
const pctl=Controller($('#pctl'),m=>{if(!rr)return;
  if(typeof m.aim==='number'){pAim=m.aim;rr.presence({aim:pAim}).catch(()=>{})}
  if(m.input)rr.presence({input:m.input}).catch(()=>{$('#pnet').textContent='Swing didn’t send. Try again.'});
},{phone:true,me:()=>pid,local:w=>{if(w==='cards')setHand(true)}});
const psl=SlingPad($('#psl'),m=>{if(rr&&m.ctl)rr.presence({ctl:m.ctl}).catch(()=>{})});
const pbd=BuildPad($('#pbd'),m=>{if(rr&&m.input)rr.presence({input:m.input}).catch(()=>{$('#pnet').textContent='That didn’t send. Trying again…'})});
const sendCmd=(c,extra)=>rr&&rr.presence({cmd:{id:uid(),c,...extra}}).catch(()=>{});
function phoneRender(){
  if(!rr)return;const pe=rr.peers();
  const host=pe.find(p=>p.presence&&p.presence.role==='host'&&p.presence.code===code);
  const st=host&&host.presence.st;
  if(st&&st!==lastHostSt){lastHostSt=st;lastHostAt=Date.now()}
  if(!st){$('#pstatus').textContent='Finding the game…';const hosts=pe.filter(p=>p.presence&&p.presence.role==='host').map(p=>p.presence.code);
    $('#psub').textContent=hosts.length?`Code ${code} not found. Open games: ${hosts.join(', ')}`:`No game screen found yet (${pe.length} connected). Keep the big screen open.`;
    pctl.update({},{});$('#pShelf').hidden=true;$('#pBack').hidden=true;$('#pcrown').hidden=true;$('#pMenuBtn').hidden=true;$('#pScoreBtn').hidden=true;$('#pScoreInline').hidden=true;$('#pGo').hidden=true;$('#pOpts').hidden=true;return}
  if(st.round!==lastRound){lastRound=st.round;pctl.resetAim()}
  checkVersion(st.v);
  const mine=(st.pl||[]).find(x=>x.id===pid);
  const v=(st.pv&&st.pv[pid])||st.dv||{t:'Hang tight',s:''};
  document.querySelectorAll('#phone .layout').forEach(l=>{l.hidden=l.dataset.layout!==(st.lay||'swipe')});
  $('#pdot').style.background=mine?mine.c:'#555';$('#pinfo').textContent=`${st.info||''} · Code ${code}`;
  $('#pstatus').textContent=v.t||'';$('#psub').textContent=v.s||'';
  if(st.lay==='sling')psl.update(v);else if(st.lay==='build')pbd.update(v,st.map);else if(st.lay!=='none')pctl.update(v,st.lo,st.map);$('#psub').classList.toggle('warn',!!v.warn);
  // ★ Host controls
  const lead=st.leader===pid,onShelf=st.ph==='shelf';$('#pcrown').hidden=!lead;$('#pMenuBtn').hidden=!lead||onShelf;
  $('#pShelf').hidden=!onShelf;if(onShelf)fillShelf(st,lead);
  $('#pBack').hidden=!(lead&&(st.ph==='lobby'||st.ph==='done'));
  const go=$('#pGo');go.hidden=!(lead&&(st.ph==='lobby'||st.ph==='done'));
  go.textContent=st.ph==='lobby'?'Start game':st.nx||'Next';go.dataset.c=st.ph==='lobby'?'start':'next';
  fillOpts(lead&&st.ph==='lobby'&&st.menu);
  renderHand(v.hand);
  // Scores: shown right on the phone between holes, and behind the Scores button the rest of the time.
  const sc=st.sc,me=mine?mine.n:'';$('#pScoreBtn').hidden=!sc;
  const inl=$('#pScoreInline');inl.hidden=!(sc&&st.ph==='done');if(!inl.hidden)fillScores(inl,sc,me);
  if(!inl.hidden)document.querySelectorAll('#phone .layout').forEach(l=>{l.hidden=true});   // scores take the pad's space
  if(psOpen){if(sc)fillScores($('#pScoreSheet'),sc,me);else setPScores(false)}
  if(!lead&&pmenuOpen)setPMenu(false);
  if(lead&&pmenuOpen)fillPMenu(st.menu);
  try{localStorage.setItem('party-last',JSON.stringify({code,name:pName,t:Date.now()}))}catch(e){}
}
$('#pGo').onclick=e=>sendCmd(e.currentTarget.dataset.c);
$('#pBack').onclick=()=>sendCmd('shelf');
// The shelf on the phone: everyone sees the boxes and which one is pulled out; only the ★ Host can pick and open.
// pSel = the box this phone just tapped, shown until the big screen agrees (or 2.5 s pass).
let pSel=null,pSelAt=0;
function fillShelf(st,lead){
  const list=$('#psList');
  if(!list.childElementCount)GAMES.forEach(([k,t],i)=>{const B=boxOf(k),b=document.createElement('button');b.className='pbox';b.style.setProperty('--c',B.c);
    b.innerHTML=`<svg class="ic"><use href="#ic-${k}"/></svg><span class="pt"><b>${esc(t)}</b><small>${esc(B.p)} · ${esc(B.l)}</small><em>${esc(B.d)}</em></span>`;
    b.onclick=()=>{if(!list.classList.contains('lead'))return;pSel=i;pSelAt=Date.now();sendCmd('browse',{g:i});if(lastHostSt)fillShelf(lastHostSt,true)};list.appendChild(b)});
  if(pSel!==null&&(pSel===st.shelf||Date.now()-pSelAt>2500))pSel=null;
  const sel=pSel??st.shelf??0;list.classList.toggle('lead',lead);
  [...list.children].forEach((b,i)=>{b.classList.toggle('sel',i===sel);b.setAttribute('aria-pressed',i===sel)});
  const o=$('#pOpen'),g=GAMES[sel];o.hidden=!lead||!g;if(g){o.textContent=`Open ${g[1]}`;o.onclick=()=>sendCmd('open',{g:sel})}
}
// Names come from other players: built with textContent, never as HTML.
function fillScores(box,sc,me){
  const key=JSON.stringify(sc)+me;if(box.dataset.k===key)return;box.dataset.k=key;box.innerHTML='';
  const t=document.createElement('table'),hr=t.insertRow();
  for(const [i,c] of ['Player',...sc.cols].entries()){const th=document.createElement('th');th.textContent=c;if(i)th.className='n';hr.appendChild(th)}
  for(const r of sc.rows){const tr=t.insertRow();if(r.n===me)tr.className='me';
    const td=tr.insertCell(),row=document.createElement('span'),dot=document.createElement('span'),nm=document.createElement('span');
    row.className='row';row.style.gap='8px';dot.className='dot';dot.style.background=r.c;nm.textContent=r.n;row.append(dot,nm);td.appendChild(row);
    for(const v of r.v){const c=tr.insertCell();c.className='n';c.textContent=v}}
  box.appendChild(t);
}
/* ---------- phone: 🃏 card hand ----------
   Tap a card → (pick a player → pick a club for Caddie) → confirm. A new card offer opens the sheet by itself. */
let handOpen=false,hand=null,hSel={},hKey='',offerKey='';
const setHand=open=>{handOpen=open;if(open)hSel={};$('#pcards').classList.toggle('on',open);hKey='';drawHand()};
function renderHand(h){hand=h||null;const n=h?h.cards.length:0,b=$('#pCardBtn');
  b.hidden=!(h&&(n||h.offer));b.textContent=h&&h.offer?'🃏 New!':`🃏 ${n}`;b.classList.toggle('glow',!!(h&&h.offer));
  const ok=h&&h.offer?JSON.stringify(h.offer):'';if(ok&&ok!==offerKey){offerKey=ok;setHand(true);try{navigator.vibrate&&navigator.vibrate([60,40,60])}catch(e){}}if(!ok)offerKey='';
  if(handOpen&&!h)setHand(false);else drawHand()}
function drawHand(){
  if(!handOpen)return;const h=hand,box=$('#pcBody'),k=JSON.stringify([h,hSel]);if(k===hKey)return;hKey=k;box.innerHTML='';
  const title=t=>{const e=document.createElement('p');e.className='hT';e.textContent=t;box.appendChild(e)};
  const btn=(t,f,cls='')=>{const b=document.createElement('button');b.className=cls;b.textContent=t;b.onclick=f;box.appendChild(b);return b};
  const sendIn=m=>{if(rr)rr.presence({input:{id:uid(),...m}}).catch(()=>{})};
  if(!h){title('No cards right now.');return}
  if(h.offer){title('You earned a heckle card! Pick one:');
    for(const c of h.offer){const e=cardEl(c,'button');e.onclick=()=>{sendIn({kind:'pick',v:c.k});setHand(false)};box.appendChild(e)}return}
  const card=hSel.card&&h.cards.find(c=>c.k===hSel.card);
  if(!card){title(h.cards.length?'Your cards: tap one to play it':'No cards yet: call shots right to earn them.');
    for(const c of h.cards){const e=cardEl(c,'button');e.onclick=()=>{hSel={card:c.k};hKey='';drawHand()};box.appendChild(e)}return}
  box.appendChild(cardEl(card));
  if(card.to==='other'&&!hSel.t){title('Select player to use card on');
    for(const t of h.targets){const b=btn('',()=>{hSel={...hSel,t:t.id};hKey='';drawHand()},'tgt');const d=document.createElement('span');d.className='dot';d.style.background=t.c;
      const nm=document.createElement('span');nm.textContent=t.n+(t.busy&&card.k!=='mole'?' (heckle waiting)':'');b.append(d,nm);if(t.busy&&card.k!=='mole')b.disabled=true}
    if(!h.targets.length)title('Nobody to play it on right now.');
    btn('Back',()=>{hSel={};hKey='';drawHand()},'alt');return}
  if(card.club&&!hSel.c){title('Pick the club they must use');
    for(const c of h.clubs)btn(c.t,()=>{hSel={...hSel,c:c.v};hKey='';drawHand()},'tgt');
    btn('Back',()=>{hSel={card:hSel.card};hKey='';drawHand()},'alt');return}
  const tg=h.targets.find(t=>t.id===hSel.t),cl=h.clubs.find(c=>c.v===hSel.c);
  title(`Play ${card.t}${tg?` on ${tg.n}`:''}${cl?` (${cl.t} only)`:''}?`);
  const go=btn(h.live?'Confirm':'Wait for the hole to start',()=>{sendIn({kind:'card',v:card.k,t:hSel.t,c:hSel.c});setHand(false)},'go');go.disabled=!h.live;
  btn('Back',()=>{hSel={};hKey='';drawHand()},'alt');
}
$('#pCardBtn').onclick=()=>setHand(true);$('#pcClose').onclick=()=>setHand(false);
let psOpen=false;
const setPScores=open=>{psOpen=open;$('#pscores').classList.toggle('on',open);if(open&&lastHostSt&&lastHostSt.sc){$('#pScoreSheet').dataset.k='';fillScores($('#pScoreSheet'),lastHostSt.sc,(((lastHostSt.pl||[]).find(x=>x.id===pid))||{}).n||'')}};
$('#pScoreBtn').onclick=()=>setPScores(true);$('#psClose').onclick=()=>setPScores(false);
// Pre-match settings on the ★ Host phone, under Start game.
function fillOpts(m){
  const box=$('#pOpts'),list=m&&m.su||[];box.hidden=!list.length;if(list.length)setupUI(box,list,(k,v,all)=>k==='*'?sendCmd('setupDefaults'):sendCmd('setup',{vals:all}));
}
// ★ Host menu on the phone (mirrors the big-screen menu).
const setPMenu=open=>{pmenuOpen=open;$('#pmenu').classList.toggle('on',open);if(open){$('#ptunes').innerHTML='';fillPMenu(lastHostSt&&lastHostSt.menu)}};
$('#pMenuBtn').onclick=()=>setPMenu(true);$('#pmClose').onclick=()=>setPMenu(false);
$('#pmReset').onclick=()=>{sendCmd('reset');setPMenu(false)};
$('#pmSkip').onclick=()=>{sendCmd('skip');setPMenu(false)};
$('#pmLobby').onclick=()=>{sendCmd('lobby');setPMenu(false)};
$('#pmShelf').onclick=()=>{sendCmd('shelf');setPMenu(false)};
$('#pmSound').onclick=()=>sendCmd('sound');
function fillPMenu(m){
  if(!m)return;$('#pmSound').textContent=m.snd?'On':'Off';
  const box=$('#ptunes');
  for(const t of m.t||[]){
    let row=box.querySelector(`[data-k="${CSS.escape(t.k)}"]`);
    if(!row&&t.tg){row=document.createElement('div');row.className='row tgl';row.dataset.k=t.k;
      const l=document.createElement('span'),b=document.createElement('button');l.textContent=t.l;b.className='alt sm';
      b.onclick=()=>sendCmd('tune',{k:t.k,v:+row.dataset.v?0:1});row.append(l,b);box.appendChild(row)}
    if(t.tg){row.dataset.v=t.v;row.querySelector('button').textContent=t.x;continue}
    if(!row){row=document.createElement('label');row.className='tune';row.dataset.k=t.k;
      const l=document.createElement('span'),b=document.createElement('b'),r=document.createElement('input');
      l.textContent=t.l;r.type='range';r.min=t.min;r.max=t.max;r.step=t.step;r.value=t.v;
      r.addEventListener('input',()=>{row.dataset.drag='1';b.textContent=r.value});
      r.addEventListener('change',()=>{row.dataset.drag='';sendCmd('tune',{k:t.k,v:+r.value})});
      row.append(l,b,r);box.appendChild(row)}
    if(!row.dataset.drag){row.querySelector('b').textContent=t.x;row.querySelector('input').value=t.v}
  }
}
// Join (or rejoin) a room. Safe to call again: it drops the old connection and opens a fresh one.
async function connect(){
  if(connecting)return;connecting=true;lastConnect=Date.now();$('#pnet').textContent=rr?'Reconnecting…':'';
  try{if(rr)rr.close();rr=await Net.openRoom(code);
    rr.presence({role:'player',code,name:pName,pid,since:Date.now(),aim:pAim}).catch(e=>{$('#pnet').textContent='Can’t reach the game ('+(e&&e.code||'error')+').'});
    rr.onConnection(ok=>{$('#pnet').textContent=ok?'':'Reconnecting…'});
    rr.onPeers(phoneRender,()=>{$('#pnet').textContent='Reconnecting…'});
    lastHostAt=Date.now();
  }finally{connecting=false}
}
// Watchdog: if the big screen goes quiet (phone slept, connection died), reconnect by itself.
setInterval(()=>{if(mode!=='phone')return;phoneRender();
  if(!connecting&&Date.now()-lastHostAt>7000&&Date.now()-lastConnect>8000)connect()},1500);
// Keep the screen from going to sleep while playing (Screen Wake Lock: iPhone iOS 16.4+, Android Chrome, desktop
// Chrome/Safari). The browser drops it whenever the tab is hidden, so it's asked for again on return.
let wake=null;
async function keepAwake(){try{if('wakeLock' in navigator&&!document.hidden&&(!wake||wake.released))wake=await navigator.wakeLock.request('screen')}catch(e){}}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&mode!=='start')keepAwake()});
document.addEventListener('visibilitychange',()=>{if(mode==='phone'&&!document.hidden)setTimeout(()=>{if(Date.now()-lastHostAt>2500)connect()},1500)});
async function join(c,n){
  code=c;pName=n.slice(0,12);mode='phone';$('#pme').textContent=pName;
  $('#start').classList.remove('on');$('#phone').classList.add('on');
  try{localStorage.setItem('party-last',JSON.stringify({code,name:pName,t:Date.now()}))}catch(e){}
  keepAwake();await connect();
}
$('#bJoin').onclick=()=>{$('#choose').hidden=true;$('#joinForm').hidden=false;$('#code').focus()};
$('#bBack').onclick=()=>{$('#choose').hidden=false;$('#joinForm').hidden=true};
$('#joinForm').addEventListener('submit',e=>{
  e.preventDefault();const c=$('#code').value.trim().toUpperCase(),n=$('#pname').value.trim();
  if(!/^[A-Z]{4}$/.test(c)){$('#jerr').textContent='The code is 4 letters.';return}
  if(!n){$('#jerr').textContent='Add your name.';return}
  if(!room){$('#jerr').textContent='Phones can’t connect in this view.';return}
  $('#jerr').textContent='Joining…';join(c,n);
});

/* ---------- boot ---------- */
resize();requestAnimationFrame(loop);
room=Net.init()||null;
$('#siteUrl').textContent=$('#shelfUrl').textContent=location.host+location.pathname.replace(/index\.html$/,'');
// Title screen: the games' boxes stacked on top of the lid (last game on the bottom).
$('#pile').innerHTML=GAMES.slice().reverse().map(([k,t],i)=>`<i style="--c:${boxOf(k).c};--w:${[78,90,70,84][i%4]}%;--r:${[-1.5,1,-0.5,1.5][i%4]}deg"><svg class="ic"><use href="#ic-${k}"/></svg>${esc(t)}</i>`).join('');
$('#roomNote').textContent=room?'Host on a TV or laptop, then join from each phone.':'Couldn’t load the connection library. Check your internet and reload.';
if(!room)$('#bJoin').disabled=true;
// Offer a one-tap rejoin for a game this phone was in during the last 4 hours.
try{const lastGame=JSON.parse(localStorage.getItem('party-last')||'null');
  if(lastGame&&room&&Date.now()-lastGame.t<4*3600e3&&/^[A-Z]{4}$/.test(lastGame.code)){
    const b=$('#bRejoin');b.hidden=false;b.textContent=`Rejoin ${lastGame.code} as ${lastGame.name}`;b.onclick=()=>join(lastGame.code,String(lastGame.name||'Player'));
    $('#code').value=lastGame.code;$('#pname').value=lastGame.name||''}}catch(e){}
}
