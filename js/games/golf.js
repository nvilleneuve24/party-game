/* Golf — game 1.
   Everything golf-specific lives here: the course (fairway, rough, sand, water, out-of-bounds, trees),
   drawing it, ball physics, wind, clubs, 9-hole rounds, replays, who plays next, and the words
   shown on the big screen and on phones. The party shell (js/party.js) runs it.

   A game module is a function that receives the shell (S) and returns:
     words         labels for the shell's buttons/messages
     layout        which phone controls to show ('swipe' = choices + aim buttons + swipe pad)
     layoutOpts()  settings for that control (swipe: pull length for full power, share of pad height)
     tunables      sliders for the host menu: [{key,label,min,max,step,def,fmt}]; setTune(key,v)
     W, H          size of the game world in canvas units
     render(ctx)   draw the world (canvas is already scaled to W×H)
     update(dt)    advance the simulation
     newPlayer(p)  set up game fields on a newly joined player
     teeOff / newRound / resetRound / regenerate   round control (first three return true when a
                   setup phase starts: players build the hole on their phones, then the game calls S.nextTurn())
     onSetupInput(id,m)  a player's pick during setup (S.phase==='setup')
     pickNext()    id of who plays next, or null when the hole/round is over (skips p.away if it can)
     onTurn(id)    a new turn starts for this player
     onInput(id,m) a player's message (only called on their turn): {kind:'choose',v} or {kind:'swing',p,a,c}
     round(), info(), hudLabel(), barInfo() {t,s} for the big screen's bottom bar, chip(p), banner(p), scores(), phoneView(id)
   phoneView returns {t,s} status text plus, on your turn: a (controls on), stats ([{l,v,w}] tiles),
   chT + ch (choices: {v,t,sk sketch,rec}), sel (chosen), selTxt, selSk, pin (target as % of full power).
   The shell gives: S.players, S.mode, S.phase ('lobby'|'turn'|'busy'|'done'), S.turn,
   S.toast(msg), S.nextTurn(), S.push(), S.banner(), S.sfx(name). */
window.Games=window.Games||{};
Games.golf=function(S){
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const rnd=(a,b)=>a+Math.random()*(b-a);
// World size, gravity. 2 world units = 1 yard.
// World is wider than tall to fill wide TVs/laptops (was 1000). Par 3/4 holes sit centred (OX); par 5s use the full width.
const W=1200,H=560,G=600,OX=(W-1000)/2,K5=.78;
// The ground is painted (and is real, playable ground) past the world edges by this much, so the big screen's
// camera can frame any hole and still fill a screen of any shape. AX..AX+AW × AY..AY+AH is the whole painted area.
const PX=260,PY=200,AX=-PX,AY=-PY,AW=W+2*PX,AH=H+2*PY;
// Tree heights (same units as ball height). A full driver peaks at about 70 and is above 45 for the middle
// ~60% of its flight, so it clears a course tree unless the tree is right in front of you or right where it lands.
const TREE_H=45,BIG_TREE_H=58;
// How each surface treats the ball: land = speed kept on landing, dec = rolling slowdown per second.
const SURF={fairway:{land:.45,dec:170},rough:{land:.25,dec:330},sand:{land:.05,dec:700},green:{land:.35,dec:95}};
// Clubs. hv = ball speed at 100%, vz = launch height speed. Full-power carry: Driver 220 yds, Wedge 120 yds.
// Putter rolls 60 yds at 100% on the green (less on slower grass).
const CLUBS=[
  {id:'driver',n:'Driver',hv:455,vz:290},
  {id:'wedge',n:'Wedge',hv:200,vz:360},
  {id:'putter',n:'Putter',hv:151,vz:0}
];
const CLUB=Object.fromEntries(CLUBS.map(c=>[c.id,c]));
// Distance kept when hitting from a bad lie (rough/sand), per club.
const LIE={rough:{driver:.6,wedge:.8,putter:1},sand:{driver:.35,wedge:.8,putter:.4}};
// Host-menu sliders.
const tunables=[
  // How far you pull down (as a share of the swing pad's height) for 100% power.
  {key:'pull',label:'Pull length for full power',min:.3,max:.85,step:.05,def:.5,fmt:v=>`${Math.round(v*100)}% of pad`},
  {key:'dist',label:'Shot distance',min:.7,max:1.3,step:.05,def:1,fmt:v=>`${Math.round(v*100)}%`},
  {key:'putt',label:'Putt strength',min:.6,max:1.4,step:.05,def:1,fmt:v=>`${Math.round(v*100)}%`},
  // How much a flick that isn't straight up sends the ball off-line (radians of aim per radian of flick).
  {key:'acc',label:'Flick accuracy penalty',min:.2,max:1,step:.05,def:.6,fmt:v=>v<.45?`${Math.round(v*100)}% (forgiving)`:v>.75?`${Math.round(v*100)}% (strict)`:`${Math.round(v*100)}%`},
  {key:'curve',label:'Curve from bent swipes',min:0,max:2,step:.1,def:1,fmt:v=>`${Math.round(v*100)}%`},
  {key:'wind',label:'Wind strength',min:0,max:2,step:.1,def:1,fmt:v=>v===0?'off':`${Math.round(v*100)}%`,
    su:{type:'choice',opts:[[0,'Calm'],[1,'Normal'],[1.6,'Wild']]}},
  // Game setup (lobby). menu:false = only on the setup screen, not in the Tuning menu. Holes change the next round's card.
  {key:'holes',label:'Holes',min:3,max:18,step:1,def:9,menu:false,fmt:v=>`${v} holes`,su:{type:'choice',opts:[[3,'3'],[9,'9'],[18,'18']]}},
  {key:'pickup',label:'Pick up after',desc:'Most strokes on a hole before your ball is picked up.',min:6,max:12,step:1,def:10,menu:false,fmt:v=>`${v} strokes`,su:{type:'choice',opts:[[6,'6'],[8,'8'],[10,'10'],[12,'12']]}},
  {key:'build',label:'Players build each hole',desc:'Before every hole, everyone picks the length, wind, theme or a hazard on their phone.',toggle:true,min:0,max:1,step:1,def:1,fmt:v=>v?'On':'Off',su:{type:'toggle'}},
  {key:'maxHaz',label:'Most hazards per hole',min:1,max:8,step:1,def:5,menu:false,fmt:v=>`${v}`,su:{type:'choice',parent:'build',opts:[1,2,3,4,5,6,7,8].map(n=>[n,String(n)])}},
  {key:'cards',label:'Call the shot & heckle cards',desc:'While you wait, guess where each shot stops. Right guesses earn cards to play on the others.',toggle:true,min:0,max:1,step:1,def:1,fmt:v=>v?'On':'Off',su:{type:'toggle'}},
  {key:'callsPer',label:'Right calls to earn a card',min:1,max:5,step:1,def:3,menu:false,fmt:v=>`${v}`,su:{type:'choice',parent:'cards',opts:[1,2,3,4,5].map(n=>[n,String(n)])}},
  {key:'hand',label:'Cards you can hold',min:1,max:3,step:1,def:2,menu:false,fmt:v=>`${v}`,su:{type:'choice',parent:'cards',opts:[[1,'1'],[2,'2'],[3,'3']]}},
  // Which cards can be dealt: one bit per card (CARD_KEYS order), all on by default. Options are filled in below CARDS.
  {key:'deck',label:'Cards in the deck',desc:'Tap a card to take it out of the game.',min:1,max:255,step:1,def:255,menu:false,fmt:v=>`${v}`,su:{type:'set',parent:'cards',opts:[]}}
];
// The order the Game setup screen lists them in.
const SETUP=['holes','wind','pickup','build','maxHaz','cards','callsPer','hand','deck'];
const T={};for(const t of tunables)T[t.key]=t.def;
const players=S.players;
let card=makeCard(),holeNo=1,hole=null,fly=null,lastShot=null,replay=null,pend=null,ctx=null;

/* ---------- course ---------- */
// The round's pars. 9 holes: two par 3s, five par 4s, two par 5s, shuffled (par 36). 18 = two of those. 3 = one of each.
// In builder mode players overwrite each par.
function makeCard(){
  const mix=c=>{for(let i=c.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[c[i],c[j]]=[c[j],c[i]]}return c},nine=()=>mix([3,3,4,4,4,4,4,5,5]);
  return T.holes<=3?mix([3,4,5]):T.holes>=18?[...nine(),...nine()]:nine()}
const norm=(x,y)=>{const l=Math.hypot(x,y)||1;return{x:x/l,y:y/l}};
const pick=a=>a[Math.floor(Math.random()*a.length)];
// Layout, like console golf games: fairway → a band of rough → dark out-of-bounds everywhere else.
const ROUGH=70;   // width of the rough band beside the fairway (world units)
// Themes change the look and the shape of a hole.
const THEMES={
  classic:{n:'Classic',d:'Fairway, rough, a few trees',fw:1,rough:1,trees:1,forest:true},
  forest:{n:'Forest',d:'Trees crowd the fairway',fw:1,rough:.8,trees:2,forest:true},
  narrow:{n:'Narrow',d:'A thin strip of fairway',fw:.66,rough:.6,trees:.7,forest:true},
  island:{n:'Island green',d:'Water all around the green',fw:1,rough:1,trees:.7,forest:true,island:true},
  links:{n:'Links',d:'Seaside: no trees, pot bunkers',fw:1.1,rough:1.15,trees:0,forest:false,pots:true,colors:{rough:'#7f9c45',oob:'#5a6a2c',stripe:'rgba(0,0,0,.14)'}},
  isles:{n:'Islands',d:'Open water: hop from island to island',fw:1,rough:1,trees:0,forest:false,isles:true}
};
const ZONES={tee:'Off the tee',landing:'Landing zone',green:'By the green'};
// Random setup used when players aren't building (or didn't pick in time).
function randomWind(){const mph=Math.round(Math.pow(Math.random(),1.4)*15);return{mph,a:rnd(0,Math.PI*2)}}
function randomCfg(par){return{par,theme:'classic',wind:randomWind(),hazards:[{type:'pond',zone:pick(['tee','landing','green','landing'])}]}}
// Point at distance s along the fairway line, with its direction (t) and sideways (n) vectors.
function along(P,s){
  for(let i=0;i<P.length-1;i++){const A=P[i],B=P[i+1],l=Math.hypot(B.x-A.x,B.y-A.y);
    if(s<=l||i===P.length-2){const u=clamp(s/l,0,1),t=norm(B.x-A.x,B.y-A.y);return{x:A.x+(B.x-A.x)*u,y:A.y+(B.y-A.y)*u,t,n:{x:-t.y,y:t.x}}}s-=l}
}
const pathLen=P=>P.slice(1).reduce((a,q,i)=>a+Math.hypot(q.x-P[i].x,q.y-P[i].y),0);
// Par 3: tee moved up the map. Par 5: same map, but every full shot carries shorter (k), so it plays longer;
// greens, bunkers and ponds are drawn "zoomed out" so a yard means the same everywhere.
function makeHole(cfg){
  const par=cfg.par,th=THEMES[cfg.theme]||THEMES.classic,k=par===5?K5:1;
  // The green: an irregular blob around gc (its centre); the cup sits somewhere on it, not always in the middle.
  const gc={x:par===5?rnd(W-150,W-90):rnd(850,915)+OX,y:rnd(110,450)},gr=72*k;
  const green=blob(gc.x,gc.y,gr*rnd(1.15,1.38),gr*rnd(.82,.98),[.16,.12,.05]),gR=blobR(green);
  // Keep the whole green, plus room around it, on screen (the screen edge counts as out of bounds).
  {const m=th.isles?105*k+15:th.island?60*k+20:40*k+12,xs=green.pts.map(q=>q.x),ys=green.pts.map(q=>q.y);
   const dx=Math.min(0,W-m-Math.max(...xs))+Math.max(0,m-Math.min(...xs)),dy=Math.min(0,H-m-Math.max(...ys))+Math.max(0,m-Math.min(...ys));
   gc.x+=dx;gc.y+=dy;green.x+=dx;green.y+=dy;for(const q of green.pts){q.x+=dx;q.y+=dy}}
  let cup=gc;for(let i=0;i<40;i++){const a=rnd(0,6.28),d=rnd(0,gr*.55),q={x:gc.x+Math.cos(a)*d,y:gc.y+Math.sin(a)*d};
    if(inBlob(green,q.x,q.y)&&[0,1,2,3,4,5,6,7].every(j=>inBlob(green,q.x+Math.cos(j*.785)*16,q.y+Math.sin(j*.785)*16))){cup=q;break}}
  let tee,pts;
  if(par===3){tee={x:rnd(400,480)+OX,y:rnd(150,410)};pts=[tee,{x:(tee.x+gc.x)/2,y:clamp((tee.y+gc.y)/2+rnd(-50,50),130,430)},gc]}
  else if(par===5){tee={x:70,y:rnd(130,430)};pts=[tee,{x:70+(gc.x-70)*.34,y:rnd(130,430)},{x:70+(gc.x-70)*.67,y:rnd(130,430)},gc]}
  else{tee={x:70+OX,y:rnd(130,430)};pts=[tee,{x:340+OX,y:rnd(130,430)},{x:620+OX,y:rnd(130,430)},gc]}
  // Par 5 keeps a wider fairway and full-width rough than strict zooming would give, so long holes stay fair.
  const fw=110*(par===5?.82:1)*th.fw,rough=ROUGH*th.rough;
  const h={par,k,theme:cfg.theme||'classic',tee,cup,gc,green,gR,pts,L:pathLen(pts),waters:[],streams:[],sand:[],trees:[],fw,gr,rough,
    island:th.island?gR+40*k:0,isles:null,wind:cfg.wind||randomWind(),picks:cfg.picks||[],art:null};
  // Islands theme: open water everywhere; a tee island, landing islands spaced about one good shot apart,
  // and a green island. Each island is rough with a fairway in its middle.
  if(th.isles){
    const sb=(b,s)=>({x:b.x,y:b.y,pts:b.pts.map(q=>({x:b.x+(q.x-b.x)*s,y:b.y+(q.y-b.y)*s}))});
    const isle=(x,y,rx,ry,fw)=>{const o=blob(x,y,rx,ry,[.16,.1,.05]);return{o,f:fw?sb(o,.66):null}};
    const ik=Math.max(k,.85);h.isles=[isle(tee.x,tee.y,80*ik,62*ik,true)];
    const n=Math.max(1,Math.round(h.L/(320*k))-1);
    // landing islands shrink with the gap between them so there's always water to carry
    const gap=h.L/(n+1),lk=Math.min(ik,gap/250);
    for(let i=1;i<=n;i++){const q=along(pts,h.L*i/(n+1)),j=rnd(-30,30);h.isles.push(isle(q.x+q.n.x*j,q.y+q.n.y*j,rnd(105,125)*lk,rnd(80,95)*lk,true))}
    h.isles.push(isle(gc.x,gc.y,gR+52*k,gR+40*k,false));
    // Islands never touch: a landing island that comes within ~25 units of another shrinks until there's water between.
    const near=(a,b)=>{const g=sb(b.o,1+25/blobR(b.o));return a.o.pts.some(q=>inBlob(g,q.x,q.y))||b.o.pts.some(q=>inBlob(sb(a.o,1+25/blobR(a.o)),q.x,q.y))};
    // (it shrinks a little and slides back toward the tee each step; short holes need the slide, the green island is big)
    const back=norm(tee.x-gc.x,tee.y-gc.y),mv=(b,dx,dy)=>({x:b.x+dx,y:b.y+dy,pts:b.pts.map(q=>({x:q.x+dx,y:q.y+dy}))});
    for(let i=1;i<h.isles.length-1;i++)for(let t=0;t<30&&h.isles.some((o,j)=>j!==i&&near(h.isles[i],o));t++){
      const hitsGreen=near(h.isles[i],h.isles[h.isles.length-1]),o=mv(sb(h.isles[i].o,!hitsGreen?.92:t<8?.93:.98),hitsGreen?back.x*10:0,hitsGreen?back.y*10:0);h.isles[i]={o,f:sb(o,.66)}}
  }
  for(const hz of cfg.hazards||[])addHazard(h,hz.type,hz.zone);
  // Base bunkers: two by the green (pot bunkers on links), one beside the fairway on longer holes.
  const a0=rnd(0,6.28),gd=gR+20*k;
  if(!h.island&&!th.isles)for(let i=0;i<(th.pots?3:2);i++)placeBunker(h,()=>{const a=a0+i*rnd(1.6,2.6)+rnd(-.6,.6);return{x:gc.x+Math.cos(a)*gd,y:clamp(gc.y+Math.sin(a)*gd,30,530)}},th.pots?.7:1);
  const side=(lo,hi)=>()=>{const q=along(pts,h.L*rnd(lo,hi)),sd=Math.random()<.5?-1:1;return{x:q.x+q.n.x*(fw/2+8*k)*sd,y:q.y+q.n.y*(fw/2+8*k)*sd}};
  if(par!==3&&!th.isles)placeBunker(h,side(.45,.75));
  if(th.pots)for(let i=0;i<4;i++)placeBunker(h,side(.2,.85),.65);
  placeTrees(h,th);
  return h;
}
// Does a new shape keep clear of water, streams and sand already on the hole?
function clearOf(h,b,gap=12){
  const r=blobR(b);
  if(h.waters.some(o=>Math.hypot(o.x-b.x,o.y-b.y)<blobR(o)+r+gap))return false;
  if(h.sand.some(o=>Math.hypot(o.x-b.x,o.y-b.y)<blobR(o)+r+gap))return false;
  if(h.streams.some(st=>polyDist(st.pts,b)<st.w/2+r+gap))return false;
  if(h.island&&Math.hypot(b.x-h.gc.x,b.y-h.gc.y)<h.island+r+gap)return false;
  return true;
}
const bunkerShape=(h,x,y,sz=1)=>{const r=rnd(22,30)*h.k*sz;return blob(x,y,r*1.4,r*.85,[.22,.1,.04])};
// A bunker tries up to 12 spots until it's clear of everything else.
function placeBunker(h,spot,sz=1){for(let i=0;i<12;i++){const q=spot(),b=bunkerShape(h,q.x,q.y,sz);if(clearOf(h,b)&&safeSpot(h,b)){h.sand.push(b);return true}}return false}
// Nothing goes on the tee box or the green.
function safeSpot(h,b){const r=blobR(b);return Math.hypot(b.x-h.tee.x,b.y-h.tee.y)>r+60&&Math.hypot(b.x-h.gc.x,b.y-h.gc.y)>h.gR+r+8}
// Where along the hole a zone is: off the tee, where drives land, or just short of the green.
// `spread` widens the search when the first spots don't fit.
function zoneS(h,zone,spread=1){
  const L=h.L,endS=L-(h.gR+60*h.k);
  const s=zone==='tee'?clamp(L*.28,120,endS-120):zone==='green'?endS:(h.par===3?L*.5:clamp(420*h.k,L*.35,L*.68));
  return clamp(s+rnd(-25,25)*spread,90,L-h.gR-30);
}
// Hazards players can add (or the random course uses).
// A player's pick should always show up: keep trying wider spots, and late on, clear a bunker out of the way.
function addHazard(h,type,zone,fallback=true){
  const k=h.k,fw=h.fw,clearSand=(test)=>{h.sand=h.sand.filter(b=>!test(b))};
  for(let tries=0;tries<40;tries++){
    const late=tries>=20,q=along(h.pts,zoneS(h,zone,1+tries/8));
    if(type==='pond'){
      const sz=tries>30?.8:1,off=rnd(-1,1)*(fw/2+20),b=blob(q.x+q.n.x*off,q.y+q.n.y*off,rnd(55,78)*k*sz,rnd(38,52)*k*sz,[.14,.12,.05]);
      if(late&&safeSpot(h,b))clearSand(o=>Math.hypot(o.x-b.x,o.y-b.y)<blobR(o)+blobR(b)+6);
      if(safeSpot(h,b)&&clearOf(h,b,6)){h.waters.push(b);return true}
    }else if(type==='stream'){
      // A thin wavy creek straight across the hole: you have to carry it.
      const span=fw/2+h.rough+40,ph=rnd(0,6.28),P=[];
      for(let i=-14;i<=14;i++){const u=i/14*span,w=Math.sin(i*.55+ph)*14;P.push({x:q.x+q.n.x*u+q.t.x*w,y:q.y+q.n.y*u+q.t.y*w})}
      const st={pts:P,w:18*Math.max(k,.8)};
      const roomy=Math.hypot(q.x-h.tee.x,q.y-h.tee.y)>110&&Math.hypot(q.x-h.gc.x,q.y-h.gc.y)>h.gR+50&&P.every(p=>Math.hypot(p.x-h.tee.x,p.y-h.tee.y)>60&&Math.hypot(p.x-h.gc.x,p.y-h.gc.y)>h.gR+st.w);
      if(roomy&&late)clearSand(o=>polyDist(P,o)<blobR(o)+st.w);
      if(roomy&&!h.waters.some(o=>polyDist(P,o)<blobR(o)+10)&&!h.streams.some(o=>polyDist(P,o.pts[14])<120)&&!h.sand.some(o=>polyDist(P,o)<blobR(o)+st.w)){h.streams.push(st);return true}
    }else if(type==='bunkers'){
      const spots=[[-1,-35],[1,15],[0,60]];let n=0;
      for(const [sd,dl] of spots){const off=sd*(fw/2-6),x=q.x+q.n.x*off+q.t.x*dl,y=q.y+q.n.y*off+q.t.y*dl;
        n+=placeBunker(h,()=>({x:x+rnd(-12,12),y:y+rnd(-12,12)}),sd===0?.75:1)?1:0}
      if(n)return true;
    }else if(type==='trees'){
      // A cluster in the rough on both sides, one leaning over the fairway edge.
      for(let i=0;i<6;i++){const sd=i%2?1:-1,off=i===5?fw/2-10:fw/2+rnd(10,h.rough-14),dl=rnd(-80,80),r=rnd(20,27)*k;
        const x=q.x+q.n.x*off*sd+q.t.x*dl,y=q.y+q.n.y*off*sd+q.t.y*dl;
        if(Math.hypot(x-h.tee.x,y-h.tee.y)>90&&Math.hypot(x-h.gc.x,y-h.gc.y)>h.gR+30&&h.trees.every(t=>Math.hypot(t.x-x,t.y-y)>t.r+r+10))
          h.trees.push({x,y,r,h:TREE_H,s:rnd(0,6.28),dark:false})}
      return true;
    }
  }
  // Didn't fit where it was asked for: put it in another zone rather than lose it.
  if(fallback)for(const z of Object.keys(ZONES))if(z!==zone&&addHazard(h,type,z,false))return true;
  return false;
}
function polyDist(P,p){let d=Infinity;for(let i=0;i<P.length-1;i++)d=Math.min(d,segDist(p,P[i],P[i+1]));return d}
// Is a point inside the playable area (fairway + rough band, green surround, tee)?
function inPlay(h,x,y){
  if(h.isles)return h.isles.some(s=>inBlob(s.o,x,y));
  const P=h.pts;for(let i=0;i<P.length-1;i++)if(segDist({x,y},P[i],P[i+1])<h.fw/2+h.rough)return true;
  return Math.hypot(x-h.gc.x,y-h.gc.y)<Math.max(h.gR+h.rough*.7,h.island+h.rough*.5);
}
// Trees: a few in the rough along the fairway (in play), plus a dark forest out of bounds (scenery that also blocks).
function placeTrees(h,th){
  const P=h.pts,k=h.k,out=h.trees,want=Math.round((h.par===3?rnd(3,5):rnd(5,8))*th.trees);
  const fits=(x,y,r,gap)=>{
    if(x<AX-10||y<AY-10||x>AX+AW+10||y>AY+AH+10)return false;
    for(let j=0;j<P.length-1;j++)if(segDist({x,y},P[j],P[j+1])<h.fw/2+4)return false;
    if(Math.hypot(x-h.gc.x,y-h.gc.y)<Math.max(h.gR+40*k,h.island+r)||Math.hypot(x-h.tee.x,y-h.tee.y)<110*k)return false;
    for(const b of [...h.waters,...h.sand])if(Math.hypot(x-b.x,y-b.y)<r+90&&(inBlob(b,x,y)||b.pts.some(q=>Math.hypot(q.x-x,q.y-y)<r+6)))return false;
    if(h.streams.some(st=>polyDist(st.pts,{x,y})<st.w/2+r))return false;
    return out.every(t=>Math.hypot(t.x-x,t.y-y)>t.r+r+gap);
  };
  const add=(x,y,r,gap,dark)=>{if(fits(x,y,r,gap)){out.push({x,y,r,h:dark?55:TREE_H,s:rnd(0,6.28),dark});return true}return false};
  const side=off=>{const q=along(P,rnd(.05,.95)*h.L),sd=Math.random()<.5?-1:1;return{x:q.x+q.n.x*off*sd,y:q.y+q.n.y*off*sd}};
  let n=0;for(let i=0;i<400&&n<want;i++){const r=rnd(20,28)*k,q=side(h.fw/2+rnd(14,Math.max(16,h.rough-r*.6)));if(add(q.x,q.y,r,26,false))n++}
  if(!th.forest)return;
  const base=out.length;
  const forest=Math.round(34*AW*AH/(1000*560));
  for(let i=0;i<1500&&out.length<base+forest;i++){const r=rnd(22,32)*k,q=Math.random()<.35?side(h.fw/2+h.rough+rnd(r+6,190)):{x:rnd(AX,AX+AW),y:rnd(AY,AY+AH)};
    if([[0,0],[.7,0],[-.7,0],[0,.7],[0,-.7]].every(([a,b])=>!inPlay(h,q.x+a*r,q.y+b*r)))add(q.x,q.y,r,4,true)}
}
// Rough radius of a blob (farthest outline point from its centre).
const blobR=b=>Math.max(...b.pts.map(q=>Math.hypot(q.x-b.x,q.y-b.y)));
function blob(cx,cy,rx,ry,amp){
  const rot=rnd(0,6.28),ph=[rnd(0,6.28),rnd(0,6.28),rnd(0,6.28)],n=40,pts=[];
  for(let i=0;i<n;i++){const a=i/n*Math.PI*2,r=1+amp[0]*Math.sin(2*a+ph[0])+amp[1]*Math.sin(3*a+ph[1])+amp[2]*Math.sin(5*a+ph[2]);
    const x=Math.cos(a)*rx*r,y=Math.sin(a)*ry*r;pts.push({x:cx+x*Math.cos(rot)-y*Math.sin(rot),y:cy+x*Math.sin(rot)+y*Math.cos(rot)})}
  return{x:cx,y:cy,pts};
}
function inBlob(b,x,y){let ins=false;const P=b.pts;for(let i=0,j=P.length-1;i<P.length;j=i++){const a=P[i],c=P[j];if((a.y>y)!==(c.y>y)&&x<(c.x-a.x)*(y-a.y)/(c.y-a.y)+a.x)ins=!ins}return ins}
function segDist(p,a,b){const dx=b.x-a.x,dy=b.y-a.y,t=clamp(((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy),0,1);return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy)}
function surf(x,y){
  if(x<AX||y<AY||x>AX+AW||y>AY+AH)return hole.isles?'water':'oob';
  for(const w of hole.waters)if(inBlob(w,x,y))return'water';
  for(const st of hole.streams)if(polyDist(st.pts,{x,y})<st.w/2)return'water';
  for(const s of hole.sand)if(inBlob(s,x,y))return'sand';
  const dc=Math.hypot(x-hole.gc.x,y-hole.gc.y);
  if(dc<hole.gR&&inBlob(hole.green,x,y))return'green';
  if(hole.isles){for(const s of hole.isles)if(inBlob(s.o,x,y))return s.f&&inBlob(s.f,x,y)?'fairway':'rough';return'water'}
  if(hole.island&&dc<hole.island)return'water';
  const P=hole.pts;for(let i=0;i<P.length-1;i++)if(segDist({x,y},P[i],P[i+1])<hole.fw/2)return'fairway';
  return inPlay(hole,x,y)?'rough':'oob';
}
const distTo=b=>Math.hypot(hole.cup.x-b.x,hole.cup.y-b.y);
const yds=b=>Math.round(distTo(b)/2/hole.k);
// Club as hit from this ball's lie: speed includes hole scale, tuning and lie penalty.
function clubAt(id,b){
  const c=CLUB[id],lie=surf(b.x,b.y),pen=(LIE[lie]||{})[id]??1;
  if(!c.vz)return{...c,lie,pen,hv:c.hv*Math.sqrt(hole.k)*T.putt*pen};
  return{...c,lie,pen,hv:c.hv*hole.k*T.dist*pen};
}
// Full-power distance in yards: carry in the air for driver/wedge (no wind, no roll); roll for the putter.
function maxYds(id,b){
  const c=clubAt(id,b);
  const units=c.vz?c.hv*2*c.vz/G:c.hv*c.hv/(2*SURF[c.lie==='sand'?'sand':c.lie==='rough'?'rough':c.lie==='fairway'?'fairway':'green'].dec);
  return Math.max(1,Math.round(units/2/hole.k));
}
const LIENAME={rough:'from the rough',sand:'from the sand'};
// Little flight pictures for the club buttons (x along 0–100, h = height): arc, bounces, roll.
const SKETCH={driver:{air:[66,15],hops:[[78,5],[86,2]],roll:98},wedge:{air:[40,30],hops:[[45,2]],roll:49},putter:{roll:64}};
// Suggested club: putter on the green (or a short putt from the fairway), wedge if it can reach, else driver.
function recommend(b){
  const lie=surf(b.x,b.y),d=yds(b);
  if(lie==='green'||(lie==='fairway'&&d<=maxYds('putter',b)*.6))return'putter';
  return d<=maxYds('wedge',b)*1.05?'wedge':'driver';
}
// Wind as an acceleration on the ball while it's in the air (≈7 units/s² per mph).
const windVec=()=>{const w=hole.wind,s=w.mph*7*T.wind*hole.k;return{x:Math.cos(w.a)*s,y:Math.sin(w.a)*s}};
const ARROWS=['→','↘','↓','↙','←','↖','↑','↗'];
const windTxt=()=>{const w=hole.wind;if(!T.wind||w.mph<2)return'calm';return`wind ${w.mph} mph ${ARROWS[Math.round(w.a/(Math.PI/4))%8]}`};

/* ---------- drawing ---------- */
// The ground never changes during a hole, so it's painted once into an off-screen picture (hole.art).
const ART=2;   // picture resolution (2 pixels per world unit)
function bandPath(c,h,extra){
  const P=h.pts;c.lineCap=c.lineJoin='round';c.lineWidth=(h.fw/2+h.rough+extra)*2;
  c.beginPath();c.moveTo(P[0].x,P[0].y);for(let i=1;i<P.length;i++)c.lineTo(P[i].x,P[i].y);c.stroke();
  c.beginPath();c.arc(h.gc.x,h.gc.y,Math.max(h.gR+h.rough*.7,h.island+h.rough*.5)+extra,0,7);c.fill();
}
function paintCourse(h){
  const mk=()=>{const c=document.createElement('canvas');c.width=AW*ART;c.height=AH*ART;const g=c.getContext('2d');g.scale(ART,ART);g.translate(-AX,-AY);return[c,g]};
  const [cv,g]=mk();const prev=ctx;ctx=g;
  const col=(THEMES[h.theme]||THEMES.classic).colors||{rough:'#3c7a33',oob:'#173318',stripe:'rgba(0,0,0,.18)'};
  const P=h.pts;ctx.lineCap=ctx.lineJoin='round';
  if(h.isles){
    // open water with soft wave lines, then each island: beach, rough, fairway
    ctx.fillStyle='#2479b8';ctx.fillRect(AX,AY,AW,AH);ctx.strokeStyle='rgba(255,255,255,.07)';ctx.lineWidth=3;
    for(let y=AY+10;y<AY+AH;y+=26){ctx.beginPath();for(let x=AX;x<=AX+AW;x+=20)ctx.lineTo(x,y+Math.sin(x*.03+y)*4);ctx.stroke()}
    for(const s of h.isles){blobPath(s.o,1+14/blobR(s.o));ctx.fillStyle='rgba(120,200,235,.35)';ctx.fill();
      blobPath(s.o,1+6/blobR(s.o));ctx.fillStyle='#e3cf95';ctx.fill();blobPath(s.o);ctx.fillStyle='#3c7a33';ctx.fill();
      if(s.f){blobPath(s.f,1.04);ctx.fillStyle='#4f9a3e';ctx.fill();blobPath(s.f);ctx.fillStyle='#62b24c';ctx.fill()}}
  }else{
  // rough everywhere, mowing stripes
  ctx.fillStyle=col.rough;ctx.fillRect(AX,AY,AW,AH);
  ctx.fillStyle='rgba(255,255,255,.04)';for(let x=AX;x<AX+AW;x+=80)ctx.fillRect(x,AY,40,AH);
  // out-of-bounds layer: dark, with the playable band cut out of it (soft edge first, then the band)
  const [oc,o]=mk();o.fillStyle=col.oob;o.fillRect(AX,AY,AW,AH);o.fillStyle=col.stripe;
  for(let x=AX-AH;x<AX+AW;x+=14){o.beginPath();o.moveTo(x,AY);o.lineTo(x+AH,AY+AH);o.lineTo(x+AH+6,AY+AH);o.lineTo(x+6,AY);o.fill()}
  o.globalCompositeOperation='destination-out';o.strokeStyle=o.fillStyle='rgba(0,0,0,.5)';bandPath(o,h,6);o.strokeStyle=o.fillStyle='#000';bandPath(o,h,0);
  ctx.drawImage(oc,AX,AY,AW,AH);
  const path=()=>{ctx.beginPath();ctx.moveTo(P[0].x,P[0].y);for(let i=1;i<P.length;i++)ctx.lineTo(P[i].x,P[i].y)};
  path();ctx.strokeStyle='#4f9a3e';ctx.lineWidth=h.fw+10*h.k;ctx.stroke();
  path();ctx.strokeStyle='#62b24c';ctx.lineWidth=h.fw;ctx.stroke();
  path();ctx.strokeStyle='rgba(255,255,255,.06)';ctx.lineWidth=h.fw*.45;ctx.stroke();
  }
  const c=h.cup;
  // Island green: a ring of water around the green.
  if(h.island){const g=h.gc;circle(g.x,g.y,h.island+6,'#3b7d33');circle(g.x,g.y,h.island,'#2f8fd2');circle(g.x,g.y,h.island-8,'#2884c6')}
  // Shaped green: a darker fringe, the putting surface, a soft lighter middle.
  blobPath(h.green,1+8/h.gR);ctx.fillStyle='#57a645';ctx.fill();
  blobPath(h.green);ctx.fillStyle='#80cf60';ctx.fill();
  blobPath(h.green,.6);ctx.fillStyle='rgba(255,255,255,.05)';ctx.fill();
  for(const s of h.sand){
    blobPath(s,1.12);ctx.fillStyle='#4a9439';ctx.fill();
    blobPath(s,1,0,2.5);ctx.fillStyle='#b59c62';ctx.fill();
    blobPath(s);ctx.fillStyle='#ead79f';ctx.fill();ctx.strokeStyle='#c8b077';ctx.lineWidth=2;ctx.stroke();
    blobPath(s,.55,-4,-3);ctx.fillStyle='rgba(255,255,255,.2)';ctx.fill();
    if(s.by){blobPath(s,1+4/blobR(s));ctx.strokeStyle=s.by;ctx.lineWidth=3;ctx.stroke()}}
  for(const w of h.waters){
    blobPath(w,1.07);ctx.fillStyle='#3b7d33';ctx.fill();
    blobPath(w);ctx.fillStyle='#2f8fd2';ctx.fill();
    blobPath(w,.72,3,4);ctx.fillStyle='#1b6fae';ctx.fill();
    blobPath(w,.3,-14,-10);ctx.fillStyle='rgba(255,255,255,.16)';ctx.fill();
    if(w.by){blobPath(w,1+4/blobR(w));ctx.strokeStyle=w.by;ctx.lineWidth=3;ctx.stroke()}}
  // Streams: a muddy bank, the water, a glint down the middle.
  for(const st of h.streams){const line=(w,c)=>{ctx.beginPath();st.pts.forEach((q,i)=>i?ctx.lineTo(q.x,q.y):ctx.moveTo(q.x,q.y));ctx.strokeStyle=c;ctx.lineWidth=w;ctx.lineCap=ctx.lineJoin='round';ctx.stroke()};
    if(st.by)line(st.w+15,st.by);line(st.w+8,'#3b6e2f');line(st.w,'#2f8fd2');line(st.w*.3,'rgba(255,255,255,.22)')}
  const t=h.tee,tk=h.k;ctx.fillStyle='#74c25a';ctx.fillRect(t.x-26*tk,t.y-20*tk,52*tk,40*tk);circle(t.x-8*tk,t.y-14*tk,4,'#fff');circle(t.x-8*tk,t.y+14*tk,4,'#fff');
  circle(c.x,c.y,7,'#0b0b0b');
  ctx=prev;return cv;
}
function drawCourse(){if(!hole.art)hole.art=paintCourse(hole);ctx.drawImage(hole.art,AX,AY,AW,AH)}
// What the big-screen camera should frame: the whole playable hole (fairway + rough band, green surround,
// islands) with a little margin. While building, the whole world (the build panels are laid out on it).
function holeBox(h){
  if(h.bb)return h.bb;
  let x0=1e9,y0=1e9,x1=-1e9,y1=-1e9;const add=(x,y,r=0)=>{x0=Math.min(x0,x-r);y0=Math.min(y0,y-r);x1=Math.max(x1,x+r);y1=Math.max(y1,y+r)};
  if(h.isles)for(const s of h.isles)for(const q of s.o.pts)add(q.x,q.y,8);
  else{for(const q of h.pts)add(q.x,q.y,h.fw/2+h.rough);add(h.gc.x,h.gc.y,Math.max(h.gR+h.rough*.7,h.island+h.rough*.5))}
  const m=30;x0-=m;y0-=m;x1+=m;y1+=m;
  // don't zoom in too far on short holes
  const minW=700,minH=360;if(x1-x0<minW){const c=(x0+x1)/2;x0=c-minW/2;x1=c+minW/2}if(y1-y0<minH){const c=(y0+y1)/2;y0=c-minH/2;y1=c+minH/2}
  return h.bb={x:x0,y:y0,w:x1-x0,h:y1-y0};
}
function view(){const lim={x:AX,y:AY,w:AW,h:AH};return build?{x:0,y:0,w:W,h:H,lim}:{...holeBox(hole),lim}}
// Top-down tree: shadow, canopy of a few overlapping circles, a highlight.
// Forest trees out of bounds are drawn darker so they sit back.
function drawTree(t){
  const sh=(t.h||TREE_H)*.15;ctx.beginPath();ctx.ellipse(t.x+sh,t.y+sh*.85,t.r*1.05,t.r*.9,0,0,7);ctx.fillStyle='rgba(0,0,0,.28)';ctx.fill();
  for(let i=0;i<5;i++){const a=t.s+i*1.26;circle(t.x+Math.cos(a)*t.r*.38,t.y+Math.sin(a)*t.r*.38,t.r*.66,t.dark?'#0c240e':'#123816')}
  for(let i=0;i<5;i++){const a=t.s+i*1.26;circle(t.x+Math.cos(a)*t.r*.36,t.y+Math.sin(a)*t.r*.36,t.r*.56,t.dark?'#1d4d21':'#2f7d34')}
  circle(t.x,t.y,t.r*.6,t.dark?'#245a28':'#3b9440');circle(t.x-t.r*.22,t.y-t.r*.26,t.r*.32,'rgba(255,255,255,.18)');
  if(t.by){ctx.beginPath();ctx.arc(t.x,t.y,t.r*1.06,0,7);ctx.strokeStyle=t.by;ctx.lineWidth=3;ctx.stroke()}   // who planted it
}
function drawWind(){
  if(build)return;
  const w=hole.wind,x=48,y=48,calm=!T.wind||w.mph<2;
  ctx.fillStyle='rgba(9,11,8,.72)';ctx.beginPath();ctx.roundRect(14,14,150,68,12);ctx.fill();
  ctx.save();ctx.translate(x,y);
  if(calm){circle(0,0,5,'rgba(255,255,255,.6)')}else{
    ctx.rotate(w.a);ctx.strokeStyle='#fff';ctx.fillStyle='#fff';ctx.lineWidth=4;ctx.lineCap='round';
    ctx.beginPath();ctx.moveTo(-18,0);ctx.lineTo(12,0);ctx.stroke();ctx.beginPath();ctx.moveTo(20,0);ctx.lineTo(6,-10);ctx.lineTo(6,10);ctx.fill()}
  ctx.restore();
  ctx.textAlign='left';ctx.fillStyle='#fff';ctx.font='700 13px Barlow,sans-serif';ctx.fillText('WIND',80,40);
  ctx.font='400 20px Bungee,sans-serif';ctx.fillText(calm?'Calm':`${w.mph} mph`,80,64);
}
// Card effects on the big screen: gust streaks, fog, the mole.
function drawCardFx(cfx,cur){
  const t=performance.now()/1000,bb=holeBox(hole);
  if(gustOn&&(cur||fly)){const w=hole.wind,dx=Math.cos(w.a),dy=Math.sin(w.a);ctx.strokeStyle='rgba(255,255,255,.55)';ctx.lineCap='round';ctx.lineWidth=3;
    for(let i=0;i<26;i++){const u=((i*97.3)%1000)/1000,v=((i*53.7)%1000)/1000,ph=(t*0.9+u)%1,L=Math.max(bb.w,bb.h);
      const x=bb.x+bb.w*v+dx*(ph-.5)*L,y=bb.y+bb.h*u+dy*(ph-.5)*L,len=40+30*v;ctx.globalAlpha=Math.sin(ph*Math.PI);
      ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+dx*len,y+dy*len);ctx.stroke()}ctx.globalAlpha=1}
  if(cfx.fog&&cur){ctx.fillStyle='rgba(215,222,226,.76)';ctx.fillRect(AX,AY,AW,AH);
    for(let i=0;i<14;i++){const x=bb.x+((i*131+t*25)%(bb.w+200))-100,y=bb.y+((i*71)%bb.h),r=90+(i%4)*30;
      const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba(240,244,246,.55)');g.addColorStop(1,'rgba(240,244,246,0)');ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,r,0,7);ctx.fill()}
    drawBall(cur.ball.x,cur.ball.y,0,cur.color,cur.name,true)}
  if(moleFx){const e=(performance.now()-moleFx.t0)/1000,end=moleFx.hit?2.8:2.2;if(e>end)moleFx=null;else{const m=moleFx,pop=Math.min(1,e*3)*(e>end-.6?Math.max(0,(end-e)/.6):1);
    ctx.setLineDash([5,6]);ctx.strokeStyle='rgba(255,255,255,.8)';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(m.x0,m.y0);ctx.lineTo(m.x1,m.y1);ctx.stroke();ctx.setLineDash([]);
    circle(m.x0,m.y0+4,16,'#6b4a2b');circle(m.x0,m.y0+4,11,'#3d2a17');
    if(pop>0){const y=m.y0-8*pop;circle(m.x0,y,10*pop,'#5c4636');circle(m.x0-4*pop,y-3*pop,1.8*pop,'#111');circle(m.x0+4*pop,y-3*pop,1.8*pop,'#111');circle(m.x0,y+3*pop,3*pop,'#f29bb0')}
    if(m.hit){const out=clamp((e-.3)/.6,0,1),back=clamp((e-1.7)/.6,0,1),f=out*(1-back),bx=m.x0+(m.x1-m.x0)*f,by=m.y0+(m.y1-m.y0)*f;
      if(e>.9&&e<1.9){const q=(e-.9),col=m.hit==='water'?'rgba(170,220,255,':m.hit==='sand'?'rgba(240,220,160,':'rgba(255,90,80,';
        for(let i=0;i<3;i++){ctx.beginPath();ctx.arc(m.x1,m.y1,6+(q*30+i*8)%26,0,7);ctx.strokeStyle=col+(.8-q*.7)+')';ctx.lineWidth=2.5;ctx.stroke()}
        ctx.font='800 20px Barlow,sans-serif';ctx.textAlign='center';ctx.lineWidth=4;ctx.strokeStyle='rgba(0,0,0,.6)';ctx.strokeText('+1',m.x1,m.y1-18-q*10);ctx.fillStyle='#ff6b5f';ctx.fillText('+1',m.x1,m.y1-18-q*10)}
      if(e<.9||e>1.7)circle(bx,by,5,'#fff')}}}
}
function drawPin(){const c=hole.cup;ctx.strokeStyle='rgba(0,0,0,.3)';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(c.x,c.y);ctx.lineTo(c.x+18,c.y+8);ctx.stroke();
  ctx.strokeStyle='#f2f2f2';ctx.lineWidth=2.5;ctx.beginPath();ctx.moveTo(c.x,c.y);ctx.lineTo(c.x,c.y-44);ctx.stroke();
  ctx.fillStyle='#ff4338';ctx.beginPath();ctx.moveTo(c.x,c.y-44);ctx.lineTo(c.x+24,c.y-37);ctx.lineTo(c.x,c.y-30);ctx.fill();}
function blobPath(b,k=1,dx=0,dy=0){
  const P=b.pts.map(p=>({x:b.x+(p.x-b.x)*k+dx,y:b.y+(p.y-b.y)*k+dy})),n=P.length,m=(p,q)=>({x:(p.x+q.x)/2,y:(p.y+q.y)/2});
  ctx.beginPath();const s0=m(P[n-1],P[0]);ctx.moveTo(s0.x,s0.y);
  for(let i=0;i<n;i++){const q=m(P[i],P[(i+1)%n]);ctx.quadraticCurveTo(P[i].x,P[i].y,q.x,q.y)}ctx.closePath();
}
function circle(x,y,r,f){ctx.beginPath();ctx.arc(x,y,r,0,7);ctx.fillStyle=f;ctx.fill()}
function drawBall(x,y,z,col,label,pulse){
  ctx.beginPath();ctx.ellipse(x+z*.25,y+z*.12,6,4,0,0,7);ctx.fillStyle='rgba(0,0,0,.35)';ctx.fill();
  const by=y-z*.35,r=6+z*.04;
  if(pulse){ctx.beginPath();ctx.arc(x,by,r+6+Math.sin(performance.now()/180)*3,0,7);ctx.strokeStyle=col;ctx.lineWidth=2;ctx.stroke()}
  circle(x,by,r+2.5,col);circle(x,by,r,'#fff');
  if(label){ctx.font='700 15px Barlow,sans-serif';ctx.textAlign='center';ctx.lineWidth=4;ctx.strokeStyle='rgba(0,0,0,.6)';ctx.strokeText(label,x,by-r-10);ctx.fillStyle='#fff';ctx.fillText(label,x,by-r-10)}
}
function drawTrail(pts,alpha){if(pts.length<2)return;ctx.beginPath();pts.forEach((q,i)=>i?ctx.lineTo(q.x,q.y):ctx.moveTo(q.x,q.y));ctx.strokeStyle=`rgba(255,255,255,${alpha})`;ctx.lineWidth=2.5;ctx.stroke()}
function aimDir(p){return Math.atan2(hole.cup.y-p.ball.y,hole.cup.x-p.ball.x)+(p.aim||0)*Math.PI/180}
function render(g){
  ctx=g;drawCourse();
  // While building: once the hole's shape exists, show its trees so players can see what's already there.
  if(build){if(build.stage!=='shape')for(const t of hole.trees)drawTree(t);drawBuild();return}
  const turn=S.turn,aiming=S.phase==='turn',cur=players.get(turn);
  for(const [id,p] of players){if(p.holed||(fly&&fly.id===id))continue;drawBall(p.ball.x,p.ball.y,0,p.color,id===turn?p.name:'',id===turn&&aiming)}
  // A ball that's down inside a tree's canopy is drawn under the leaves; above the treetop it's drawn over them.
  const fp=fly&&players.get(fly.id),inLeaves=fly&&fly.z>0&&hole.trees.some(t=>fly.z<=t.h&&Math.hypot(fly.x-t.x,fly.y-t.y)<t.r);
  if(inLeaves)drawBall(fly.x,fly.y,fly.z,fp?fp.color:'#fff','',false);
  for(const t of hole.trees)drawTree(t);
  // Aim line once a club is picked (drawn above trees so it's never hidden): dashed to the club's full-power distance.
  const cfx=(aiming&&cur&&cur.fx)||{};
  if(S.mode==='host'&&aiming&&cur&&cur.club&&!cfx.fog){const c=clubAt(cur.club,cur.ball),a=aimDir(cur)+(cfx.shaky?shakeAt(performance.now()):0),reach=maxYds(cur.club,cur.ball)*2*hole.k*(cfx.power?1.25:1);
    const ex=cur.ball.x+Math.cos(a)*reach,ey=cur.ball.y+Math.sin(a)*reach;
    ctx.setLineDash([8,8]);ctx.strokeStyle=cfx.power?'rgba(255,210,63,.9)':'rgba(255,255,255,.75)';ctx.lineWidth=2.5;ctx.beginPath();ctx.moveTo(cur.ball.x,cur.ball.y);ctx.lineTo(ex,ey);ctx.stroke();ctx.setLineDash([]);
    ctx.beginPath();ctx.arc(ex,ey,10,0,7);ctx.strokeStyle='#fff';ctx.stroke();
    ctx.font='700 13px Barlow,sans-serif';ctx.textAlign='center';ctx.lineWidth=4;ctx.strokeStyle='rgba(0,0,0,.55)';const lb=cfx.power?`${c.n} ⚡125%`:`${c.n} 100%`;ctx.strokeText(lb,ex,ey-16);ctx.fillStyle=cfx.power?'#ffd23f':'#fff';ctx.fillText(lb,ex,ey-16)}
  drawPin();
  if(fly){drawTrail(fly.trail,.55);if(!inLeaves)drawBall(fly.x,fly.y,fly.z,fp?fp.color:'#fff','',false)}
  drawCardFx(cfx,aiming&&cur);
  if(replay)drawReplay();
}
function update(dt){
  // Four small physics steps per frame keeps fast balls from skipping over the cup.
  if(fly)for(let i=0;i<4&&fly;i++)step(dt/4);
  if(replay)replay.t+=dt*replay.speed;
  if(build)buildTick();
  if(T.cards)cardTick();
}

/* ---------- replays ---------- */
// Every shot records its path; good finishes (chip-ins, long putts, holes-in-one) play back in slow motion.
const REC_HZ=60;
function drawReplay(){
  const r=replay,i=Math.min(r.frames.length-1,Math.floor(r.t*REC_HZ)),f=r.frames[i];
  drawTrail(r.frames.slice(Math.max(0,i-90),i+1).map(q=>({x:q.x,y:q.y-q.z*.35})),.8);
  drawBall(f.x,f.y,f.z,r.color,'',false);
  ctx.textAlign='center';ctx.font='400 26px Bungee,sans-serif';ctx.lineWidth=5;ctx.strokeStyle='rgba(0,0,0,.55)';
  const blink=Math.floor(performance.now()/450)%2;const bb=holeBox(hole),rx=bb.x+bb.w/2,ry=bb.y+34;ctx.strokeText('REPLAY',rx,ry);ctx.fillStyle=blink?'#ff4338':'#fff';ctx.fillText('REPLAY',rx,ry);
}
function startReplay(frames,color){
  replay={frames,color,t:0,speed:.55};
  const sec=frames.length/REC_HZ/replay.speed;
  S.banner();S.push();return sec;
}

/* ---------- physics ---------- */
// Power maps straight to distance: 75% power ≈ 75% of the club's full distance (air carry, or putt roll).
function shoot(id,sw){
  const p=players.get(id);if(!p||!p.club)return;
  const c=clubAt(p.club,p.ball);
  // Cards waiting on this shot: Shaky hands wobbles it, Power swing allows up to 125%.
  const fx=p.fx||{},shaky=!!fx.shaky,boost=fx.power?1.25:1;p.fx={};endFx=fx;
  p.prev={ball:{...p.ball},strokes:p.strokes,hole};   // for a Mulligan
  const pow=clamp((+sw.p||0)*boost,.03,boost),a=aimDir(p)+clamp(+sw.a||0,-.8,.8)*T.acc+(shaky?shakeAt(performance.now()):0);
  // Driver: a soft swing flies lower as well as shorter (a "bump": low, under the wind, then it runs).
  // Carry still scales with power (speed × height), so the power → distance feel is unchanged.
  const lo=c.id==='driver'?Math.pow(pow,.65):1,hv=c.vz?c.hv*pow/lo:c.hv*Math.sqrt(pow),vz=c.vz*lo;
  // Trees the ball starts under don't block it, so you can always punch out.
  const under=new Set(hole.trees.filter(t=>Math.hypot(t.x-p.ball.x,t.y-p.ball.y)<t.r+4));
  fly={id,x:p.ball.x,y:p.ball.y,z:0,vx:Math.cos(a)*hv,vy:Math.sin(a)*hv,vz,spin:clamp(+sw.c||0,-1,1)*T.curve,air:c.vz>0,wk:Math.sqrt(pow),  // soft shots get pushed around less by the wind (no lobs blowing backwards)
    
    from:{...p.ball},fromLie:c.lie,fromDist:distTo(p.ball),trail:[],rec:[],recT:0,skip:under,tree:false};
  callsOpen=false;p.strokes++;S.phase='busy';lastShot={pow,club:c.n,spin:fly.spin};S.sfx(c.vz?'whoosh':'tap');S.banner();S.push();
}
function step(dt){
  const f=fly,sp=Math.hypot(f.vx,f.vy);
  f.recT+=dt;if(f.recT>=1/REC_HZ||!f.rec.length){f.recT=0;f.rec.push({x:f.x,y:f.y,z:f.z})}
  if(f.air){
    if(sp>1){const k=f.spin*190*dt/sp,vx=f.vx;f.vx-=f.vy*k;f.vy+=vx*k}
    const w=windVec();f.vx+=w.x*dt*f.wk;f.vy+=w.y*dt*f.wk;
    f.x+=f.vx*dt;f.y+=f.vy*dt;f.z+=f.vz*dt;f.vz-=G*dt;
    // Flying into a canopy below the treetop. Clipping the outer branches or the top: the ball keeps going,
    // slowed and knocked a little off line. Hitting the thick middle: it drops nearly straight down under the tree.
    // Either way it never bounces back toward you.
    for(const t of hole.trees){const d=Math.hypot(f.x-t.x,f.y-t.y);if(f.skip.has(t)||f.z>t.h||d>t.r)continue;
      f.skip.add(t);S.sfx('leaves');
      // How close its path passes to the trunk (not where it first touched the leaves) decides clip vs hit.
      const miss=Math.abs((t.x-f.x)*f.vy-(t.y-f.y)*f.vx)/Math.max(1,Math.hypot(f.vx,f.vy));
      if(miss>t.r*.55||f.z>t.h*.8){const keep=rnd(.45,.7),turn=rnd(-.25,.25),c=Math.cos(turn),s=Math.sin(turn),vx=f.vx;
        f.vx=(vx*c-f.vy*s)*keep;f.vy=(vx*s+f.vy*c)*keep;if(f.vz>0)f.vz*=.5;if(!f.tree)f.tree='clip'}
      else{f.vx=f.vx*rnd(.03,.1)+rnd(-12,12);f.vy=f.vy*rnd(.03,.1)+rnd(-12,12);f.vz=Math.min(f.vz,0)*.3;f.tree='hit'}}
    if(f.z<=0){f.z=0;f.air=false;const s=surf(f.x,f.y);
      if(s==='water'||s==='oob')return penalty(s);
      S.sfx(s==='sand'?'sand':'thud');
      if(Math.hypot(f.x-hole.cup.x,f.y-hole.cup.y)<8&&sp<260)return holed();
      f.vx*=SURF[s].land;f.vy*=SURF[s].land;}
  }else{
    const s=surf(f.x,f.y);if(s==='water'||s==='oob')return penalty(s);
    const ns=Math.max(0,sp-SURF[s].dec*dt);
    if(sp>0){f.vx*=ns/sp;f.vy*=ns/sp;const k=f.spin*25*dt/Math.max(sp,1),vx=f.vx;f.vx-=f.vy*k;f.vy+=vx*k}
    // Rolling into a trunk bounces off it.
    for(const t of hole.trees){const dx=f.x-t.x,dy=f.y-t.y,d=Math.hypot(dx,dy),tr=t.r*.3;
      if(d<tr&&d>0){const nx=dx/d,ny=dy/d,dot=f.vx*nx+f.vy*ny;if(dot<0){f.vx=(f.vx-2*dot*nx)*.5;f.vy=(f.vy-2*dot*ny)*.5;f.x=t.x+nx*tr;f.y=t.y+ny*tr;f.tree='hit';S.sfx('thud')}}}
    f.x+=f.vx*dt;f.y+=f.vy*dt;
    if(Math.hypot(f.x-hole.cup.x,f.y-hole.cup.y)<7&&ns<120)return holed();
    if(ns<3)return settle();
  }
  const tl=f.trail[f.trail.length-1];if(!tl||Math.hypot(tl.x-f.x,tl.y-f.y)>4)f.trail.push({x:f.x,y:f.y-f.z*.35});if(f.trail.length>90)f.trail.shift();
}
function scoreName(n){if(n===1)return'Hole in one!';const d=n-hole.par;return({'-3':'Albatross!','-2':'Eagle!','-1':'Birdie!','0':'Par','1':'Bogey','2':'Double bogey'})[d]||`+${d}`}
// Shaky hands: the aim line sways steadily left↔right (one full sway every 2 s, up to ~6°). The shot goes wherever the
// line points at the moment of the swing, so you can time it.
const SHAKE_AMP=.1,SHAKE_MS=2000,shakeAt=t=>Math.sin(t/SHAKE_MS*Math.PI*2)*SHAKE_AMP;
const later=(fn,ms)=>{clearTimeout(pend);pend=setTimeout(()=>{pend=null;fn()},ms)};
function finishShot(msg,delay=1300,res){const sub=judgeCalls(res);fly=null;S.phase='busy';S.toast(msg,sub);S.push();later(advance,delay+(sub?500:0))}
// Strokes reaching the limit end the hole for that player ("picked up") — penalties count too.
function pickUp(p){p.strokes=Math.min(p.strokes,T.pickup);p.holed=true;p.total+=p.strokes;p.card[holeNo-1]=p.strokes}
function penalty(s){
  const p=players.get(fly.id);let m=s==='water'?'Splash! +1':'Out of bounds! +1';
  S.sfx(s==='water'?'splash':'aww');
  if(p){p.strokes++;p.ball={...fly.from};if(p.strokes>=T.pickup){pickUp(p);m+=' · picked up'}}
  finishShot(m,1300,'pen');
}
function holed(){
  const f=fly,p=players.get(f.id);let m='In!';
  f.rec.push({x:hole.cup.x,y:hole.cup.y,z:0});
  if(p){p.holed=true;p.ball={...hole.cup};p.total+=p.strokes;p.card[holeNo-1]=p.strokes;m=scoreName(p.strokes)}
  const diff=p?p.strokes-hole.par:0;
  S.sfx('cup');if(p&&diff<0)S.sfx('jingle');
  // Worth a replay: holed from off the green, or a long putt.
  const worth=f.fromLie!=='green'||f.fromDist>95;
  if(worth&&p){
    const sub=judgeCalls('green');fly=null;S.phase='busy';S.toast(m,sub);S.push();
    later(()=>{const sec=startReplay(f.rec,p.color);later(()=>{replay=null;advance()},sec*1000+700)},1300);
    return;
  }
  finishShot(m,1300,'green');
}
function settle(){const p=players.get(fly.id);let m='';if(p){p.ball={x:fly.x,y:fly.y};
  if(p.strokes>=T.pickup){pickUp(p);m='Picked up'}else{const s=surf(p.ball.x,p.ball.y);m=s==='green'?'On the green':s==='sand'?'In the sand':s==='rough'?'In the rough':'';if(fly.tree){const t=fly.tree==='clip'?'Through the branches':'Into the tree';m=m?`${t} · ${m.toLowerCase()}`:t}}}
  const sub=judgeCalls(p?callKey(surf(p.ball.x,p.ball.y)):null);fly=null;S.phase='busy';if(m||sub)S.toast(m||'',sub);S.push();later(advance,(m?1100:600)+(sub?600:0))}

/* ---------- rounds and turns ---------- */
const toTee=()=>{for(const p of players.values())p.ball={...hole.tee}};
const stopAll=()=>{fly=null;replay=null;clearTimeout(pend);pend=null};
function newPlayer(p){p.ball={...hole.tee};p.strokes=0;p.total=0;p.card=[];p.club=null;p.holed=S.phase==='done';p.calls=0;p.cards=[];p.note='';p.fx={};p.offer=null;p.bonusHaz=false;p.prev=null}
// Farthest from the pin plays next. Ties (e.g. everyone on the tee): fewer strokes this hole first,
// then the best score on the previous hole ("honours"), then join order. Away players wait if anyone else can play.
function pickNext(){
  const left=[...players.entries()].filter(([,p])=>!p.holed);
  if(!left.length)return null;
  const here=left.filter(([,p])=>!p.away),pool=here.length?here:left;
  const prev=p=>p.card[holeNo-2]??99;
  pool.sort((a,b)=>{const d=distTo(b[1].ball)-distTo(a[1].ball);if(Math.abs(d)>1)return d;
    return(a[1].strokes-b[1].strokes)||(prev(a[1])-prev(b[1]))});
  return pool[0][0];
}
function onTurn(id){const p=players.get(id);if(p){p.club=null;p.aim=0}
  endGust();endFx=null;calls=new Map();
  // Cards waiting on this player: a Gust starts now; a Caddie has already picked their club.
  if(p&&p.fx){if(p.fx.gust)startGust();if(p.fx.caddie)p.club=p.fx.caddie.club;
    const hd=p.fx.hidden;if(hd){delete p.fx.hidden;revealHeckle(p,hd)}}
  // Others call the shot, except on putts (too easy) and when nobody else is here.
  callsOpen=!!T.cards&&!!p&&surf(p.ball.x,p.ball.y)!=='green'&&[...players].some(([k,o])=>k!==id&&!o.away);
}
/* ---------- call the shot + heckle cards ----------
   While someone lines up a shot (not a putt), everyone else calls where it will stop. Every 3 right calls
   earns a card: the phone (and the big screen) offers 2, the player picks 1 (hold up to 2).
   Cards are played from the phone's 🃏 hand: tap a card → pick a player (→ pick a club for Caddie) → confirm.
   "Their next shot" cards wait on that player until they swing (one heckle waiting per player at a time). */
const CALLS={green:'Green',fairway:'Fairway',rough:'Rough',sand:'Sand',pen:'Splash / OB'};
const CARDS={
  shaky:{t:'Shaky hands',i:'🫨',s:'Their next shot: the aim line sways side to side',to:'other'},
  gust:{t:'Gust',i:'💨',s:'Their next shot: +8 mph wind',to:'other'},
  fog:{t:'Fog',i:'🌫️',s:'Their next shot: fog hides the course and aim line',to:'other'},
  caddie:{t:'Caddie',i:'🎒',s:'You pick the club for their next shot',to:'other',club:true},
  mole:{t:'Mole',i:'🕳️',s:'Shoves their ball a random way, right now. Into a hazard = +1 stroke',to:'other'},
  mulligan:{t:'Mulligan',i:'↩️',s:'Undo your last shot: ball back, stroke back',to:'self'},
  power:{t:'Power swing',i:'⚡',s:'Your shot can go up to 125% power (this one if you’re up)',to:'self'},
  hazard:{t:'Extra hazard',i:'🚧',s:'Place a 2nd hazard when the next hole is built',to:'self'}};
const HECKLES=['shaky','gust','fog','caddie'],CARD_KEYS=Object.keys(CARDS);
tunables.find(t=>t.key==='deck').su.opts=CARD_KEYS.map((k,i)=>[1<<i,`${CARDS[k].i} ${CARDS[k].t}`,CARDS[k].s,k==='hazard'?'build':'']);
// Cards that can be dealt right now (switched on in Game setup; Extra hazard only when players build holes).
const deckPool=()=>CARD_KEYS.filter((k,i)=>(T.deck>>i&1)&&(k!=='hazard'||T.build));
const OFFER_SECS=25,NOTICE_MS=3200;
// The game waits while anyone who's here has a card offer to pick from (nobody's turn starts under them).
// An away player's offer is auto-picked after OFFER_SECS so the game can't stall.
const picking=()=>[...players.values()].filter(p=>p.offer&&!p.away);
function advance(){if(picking().length){waitPick=true;S.banner();S.push();return}waitPick=false;S.nextTurn()}
let waitPick=false,calls=new Map(),callsOpen=false,gustOn=null,notice=null,moleFx=null,endFx=null;
const setNote=(p,m)=>{p.note=m;p.noteAt=Date.now()},noteOf=p=>p&&p.note&&Date.now()-p.noteAt<9000?p.note:'';
const callKey=s=>s==='water'||s==='oob'?'pen':CALLS[s]?s:'rough';
const cardFace=(k,extra)=>({k,i:CARDS[k].i,t:CARDS[k].t,s:CARDS[k].s,...extra});
const showNotice=(n,ms=NOTICE_MS)=>{notice={...n,until:Date.now()+ms};S.push()};
function judgeCalls(res){
  if(!calls.size||!res){calls=new Map();return''}
  const right=[];
  for(const [id,v] of calls){const p=players.get(id);if(!p)continue;
    if(v!==res){setNote(p,`You called ${CALLS[v]}. It was ${CALLS[res]}.`);continue}
    p.calls++;right.push(p.name);const left=T.callsPer-p.calls%T.callsPer;
    const earned=p.calls%T.callsPer===0;
    if(earned&&p.cards.length<T.hand&&!p.offer&&deckPool().length)offerCards(p);
    else setNote(p,'Called it!'+(!earned?` ${left} more for a heckle card.`:deckPool().length?' Your hand is full of cards.':''))}
  calls=new Map();
  return right.length?`🎯 Called it: ${right.join(', ')}`:'';
}
// Earned a card: offer 2 different ones (1 if the deck only has one); the player picks on their phone. The game waits
// for the pick (advance); the big-screen pop-up stays until they choose.
function offerCards(p){
  const pool=shuffle(deckPool());p.offer={cards:pool.slice(0,2),until:Date.now()+OFFER_SECS*1000};
  setNote(p,'Called it! You earned a heckle card. Pick one!');S.sfx('jingle');
  showNotice({title:`${p.name} earned a heckle card!`,sub:'Picking one on their phone… the game waits for them',color:p.color,cards:p.offer.cards.map(k=>cardFace(k))},10*60000);
}
function takeCard(p,k){
  if(!p.offer||!p.offer.cards.includes(k))return;const all=p.offer.cards;p.offer=null;p.cards.push(k);
  setNote(p,`You got ${CARDS[k].t}! Tap 🃏 Cards to play it.`);
  showNotice({title:`${p.name} took ${CARDS[k].t}`,sub:'',color:p.color,cards:all.map(c=>cardFace(c,{on:c===k,off:c!==k}))});
}
function endGust(){if(gustOn&&gustOn.hole===hole)hole.wind=gustOn.wind;gustOn=null}
function startGust(){const w=hole.wind;gustOn={wind:w,hole};hole.wind={mph:Math.min(25,w.mph+8),a:w.mph<2?rnd(0,6.28):w.a}}
// Play a card. m: {v: card, t: target player id, c: club (Caddie)}. Returns '' or why it can't be played.
function playCard(id,m){
  const p=players.get(id),k=m.v,C=CARDS[k];if(!p||!C||!p.cards.includes(k))return'You don’t have that card.';
  if(S.phase!=='turn'&&S.phase!=='busy')return'Cards can be played once the hole is underway.';
  let t=p,msg='';
  if(C.to==='other'){
    t=players.get(m.t);if(!t||t===p)return'Pick another player.';
    if(t.holed)return`${t.name} has finished this hole.`;
    if(fly&&fly.id===m.t)return`Wait until ${t.name}’s ball stops.`;
    if(HECKLES.includes(k)&&HECKLES.some(h=>t.fx[h]))return`${t.name} already has a heckle waiting. Pick someone else.`;
    if(k==='caddie'&&!CLUB[m.c])return'Pick a club.';
  }else{
    if(k==='mulligan'){if(!p.prev||p.prev.hole!==hole||p.holed)return p.strokes?'Nothing to undo: Mulligan only undoes your most recent shot.':'Nothing to undo: you haven’t hit a shot this hole yet.';if(fly&&fly.id===id)return'Wait until your ball stops.'}
    if(k==='hazard'&&!T.build)return'Hole building is off this game.';
  }
  p.cards.splice(p.cards.indexOf(k),1);
  const up=[...players].find(([,o])=>o===t),tid=up&&up[0],onTurn=S.turn===tid&&S.phase==='turn'&&!fly;
  if(k==='shaky'||k==='fog'||k==='gust'){t.fx[k]=id;if(k==='gust'&&onTurn)startGust()}
  if(k==='caddie'){t.fx.caddie={by:id,club:m.c};if(onTurn)t.club=m.c}
  // A heckle on someone who isn't up yet stays a surprise: the big screen and their phone hear about it on their turn.
  if(HECKLES.includes(k)&&!onTurn){t.fx.hidden={k,by:id,club:m.c};setNote(p,`${C.t} is set for ${t.name}’s next shot. Shh!`);
    S.sfx('jingle');S.banner();S.push();return''}
  if(k==='power')p.fx.power=true;
  if(k==='hazard')p.bonusHaz=true;
  let moleMsg='';
  if(k==='mole'){const r=moleShove(t);moleMsg=r?` · ${r}! +1 stroke, ball back where it was`:''}
  if(k==='mulligan'){p.ball={...p.prev.ball};p.strokes=p.prev.strokes;p.prev=null}
  const who=t===p?'':` on ${t.name}`;
  if(t!==p)setNote(t,`${p.name} played ${C.t} on you!${k==='caddie'?` You must use the ${CLUB[m.c].n}.`:''}`);
  setNote(p,k==='power'&&S.turn===id&&S.phase==='turn'?'This shot can go up to 125%!':`You played ${C.t}${who}.`);
  S.sfx(k==='gust'?'whoosh':k==='mole'?'thud':k==='mulligan'||k==='power'?'jingle':'aww');
  if(moleMsg)setNote(t,`${p.name}’s mole knocked your ball ${moleShove.last}! +1 stroke.`);
  showNotice({title:`${p.name}: ${C.t}!`,sub:t===p?(k==='power'&&S.turn===id&&S.phase==='turn'?'This shot can go up to 125% power':C.s):`on ${t.name}${k==='caddie'?` · ${CLUB[m.c].n} only`:''}${moleMsg}`,color:p.color,cards:[cardFace(k,{on:true})]});
  S.banner();S.push();return'';
}
// Mole: shoves the ball 14–24 yds in a random direction. If it rolls into sand, water or out of bounds on the way
// (a hazard it wasn't already in), that costs a stroke and the ball goes back where it was. Returns the hazard name or ''.
function moleShove(t){
  const b=t.ball,s0=surf(b.x,b.y),NAME={sand:'into the sand',water:'into the water',oob:'out of bounds'};let a=0,d=0,end=null;
  for(let i=0;i<20;i++){a=rnd(0,6.28);d=rnd(28,48)*hole.k;end={x:b.x+Math.cos(a)*d,y:b.y+Math.sin(a)*d};if(Math.hypot(end.x-hole.cup.x,end.y-hole.cup.y)>12)break}
  let hit=null;for(let u=3;u<d+3;u+=3){u=Math.min(u,d);const x=b.x+Math.cos(a)*u,y=b.y+Math.sin(a)*u,sf=surf(x,y);if(NAME[sf]&&sf!==s0){hit={x,y,sf};break}}
  if(!hit){moleFx={x0:b.x,y0:b.y,x1:end.x,y1:end.y,t0:performance.now()};t.ball=end;return''}
  moleFx={x0:b.x,y0:b.y,x1:hit.x,y1:hit.y,hit:hit.sf,t0:performance.now()};
  t.strokes++;if(t.strokes>=T.pickup){pickUp(t);const id=[...players].find(([,o])=>o===t)[0];if(S.turn===id&&S.phase==='turn'){S.phase='busy';later(advance,2500)}}
  return moleShove.last=NAME[hit.sf];
}
// A heckle played earlier on this player, announced now that they're up.
function revealHeckle(t,hd){const by=players.get(hd.by),C=CARDS[hd.k],bn=by?by.name:'Someone';
  setNote(t,`${bn} played ${C.t} on you!${hd.k==='caddie'&&CLUB[hd.club]?` You must use the ${CLUB[hd.club].n}.`:''}`);
  S.sfx(hd.k==='gust'?'whoosh':'aww');
  showNotice({title:`${bn}: ${C.t}!`,sub:`on ${t.name}${hd.k==='caddie'&&CLUB[hd.club]?` · ${CLUB[hd.club].n} only`:''}`,color:by?by.color:t.color,cards:[cardFace(hd.k,{on:true})]})}
// Input that isn't a shot: calls (from players who aren't up) and cards (anyone, any time during play).
function onSideInput(id,m){
  const p=players.get(id);if(!m||!p||!T.cards)return;
  if(m.kind==='call'&&id!==S.turn&&callsOpen&&CALLS[m.v]){calls.set(id,m.v);S.push()}
  if(m.kind==='pick'){takeCard(p,m.v);S.push()}
  if(m.kind==='card'){const e=playCard(id,m);if(e){setNote(p,e);S.push()}}
}
function cardTick(){
  const now=Date.now();
  for(const p of players.values())if(p.offer&&p.away&&now>p.offer.until)takeCard(p,p.offer.cards[0]);
  for(const p of players.values())if(p.offer&&!p.away)p.offer.until=now+OFFER_SECS*1000;
  if(waitPick&&!picking().length&&!pend){waitPick=false;later(S.nextTurn,700)}
  if(notice&&now>notice.until){notice=null;S.push()}
}
// What the player's phone needs for its 🃏 hand: cards, an offer to pick from, who/what can be targeted.
function handOf(id){
  const p=players.get(id);if(!p||!T.cards)return null;
  return{cards:p.cards.map(k=>cardFace(k,{to:CARDS[k].to,club:!!CARDS[k].club})),offer:p.offer?p.offer.cards.map(k=>cardFace(k)):null,
    targets:[...players].filter(([k,o])=>k!==id&&!o.holed).map(([k,o])=>({id:k,n:o.name,c:o.color,busy:HECKLES.some(h=>o.fx[h])})),
    clubs:CLUBS.map(c=>({v:c.id,t:c.n})),live:S.phase==='turn'||S.phase==='busy'};
}
function onInput(id,m){
  const p=players.get(id);if(!p||!m)return;
  if(m.kind==='choose'){if(p.fx&&p.fx.caddie)return;   // a Caddie card picked this shot's club
    p.club=CLUB[m.v]?m.v:null;S.banner();S.push();return}
  if(m.kind==='swing')shoot(id,m);
}
// teeOff/newRound/resetRound return true when players are about to build the hole (the shell then waits).
function teeOff(){build=null;order=shuffle([...players.keys()]);if(T.build){startBuild();return true}toTee();return false}
function newRound(){
  stopAll();build=null;
  if(holeNo>=card.length){card=makeCard();holeNo=1;order=shuffle([...players.keys()]);for(const p of players.values()){p.total=0;p.card=[]}}else holeNo++;
  if(T.build){startBuild();return true}
  hole=makeHole(randomCfg(card[holeNo-1]));
  for(const p of players.values()){p.ball={...hole.tee};p.strokes=0;p.holed=false;p.club=null}
  return false;
}
function resetRound(){if(build){startBuild();return true}stopAll();for(const p of players.values()){if(p.holed&&p.card[holeNo-1]!=null){p.total-=p.card[holeNo-1];p.card[holeNo-1]=null}p.ball={...hole.tee};p.strokes=0;p.holed=false;p.club=null}}
function regenerate(){stopAll();build=null;card=makeCard();holeNo=1;hole=makeHole(randomCfg(card[0]));toTee()}

/* ---------- players build each hole ---------- */
// Two quick stages before each hole:
//  1. Shape: Length (par), Theme and Wind are handed out by shuffled rotation (12 s).
//  2. Hazards: EVERY player picks a hazard and taps where it goes on a map of the hole on their phone (25 s).
// Anything not picked in time is random. Then a short reveal, and play starts.
const SHAPE_SECS=20,SHOW_MS=1800,PLACE_SECS=35,REVEAL_MS=3500;
const WINDS={calm:{t:'Calm',s:'No wind',r:[0,0]},breezy:{t:'Breezy',s:'4–7 mph',r:[4,7]},strong:{t:'Strong',s:'9–13 mph',r:[9,13]},gale:{t:'Gale',s:'15–20 mph',r:[15,20]}};
const HAZ={tree:{t:'Tree',s:'One big, annoying tree',sym:'T'},bunker:{t:'Bunker',s:'A sand trap',sym:'B'},pond:{t:'Pond',s:'A patch of water',sym:'P'},stream:{t:'Stream',s:'A creek across the hole',sym:'S'}};
const ROLES={
  par:{label:'Length',title:'Pick the length',opts:()=>[{v:'3',t:'Par 3',s:'Short'},{v:'4',t:'Par 4',s:'Medium'},{v:'5',t:'Par 5',s:'Long'}]},
  theme:{label:'Theme',title:'Pick the theme',opts:()=>Object.entries(THEMES).map(([v,t])=>({v,t:t.n,s:t.d}))},
  wind:{label:'Wind',title:'Pick the wind',opts:()=>Object.entries(WINDS).map(([v,w])=>({v,t:w.t,s:w.s}))}
};
const HAZ_OPTS=()=>Object.entries(HAZ).map(([v,z])=>({v,t:z.t,s:z.s}));
let build=null,order=[];
function shuffle(a){a=a.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a}
const secsLeft=()=>Math.max(0,Math.ceil((build.until-Date.now())/1000));
// Who picks Length / Theme / Wind this hole (rotates every hole so everyone gets every role).
function assignShape(here){
  order=order.filter(id=>here.includes(id));for(const id of shuffle(here))if(!order.includes(id))order.push(id);
  const n=order.length,r=n?(holeNo-1)%n:0,rot=order.slice(r).concat(order.slice(0,r)),bigs=['par','theme','wind'],off=(holeNo-1)%3,roles=new Map();
  for(let i=0;i<3&&n;i++){const id=rot[i%n];if(!roles.has(id))roles.set(id,[]);roles.get(id).push({key:bigs[(i+off)%3],v:null})}
  return roles;
}
const pending=list=>list.find(r=>r.v==null);
function startBuild(){
  stopAll();
  const here=[...players.keys()].filter(id=>!players.get(id).away);
  const roles=assignShape(here);
  // At most T.maxHaz hazards per hole (Game setup; big groups ran out of room). Players without a shape pick go first,
  // then shape pickers in rotation, so with up to 8 players everyone gets to build something.
  const r=(holeNo-1)%Math.max(1,here.length),rot=here.slice(r).concat(here.slice(0,r));
  const placers=[...rot.filter(id=>!roles.has(id)),...rot.filter(id=>roles.has(id))].slice(0,T.maxHaz);
  build={stage:'shape',until:Date.now()+SHAPE_SECS*1000,roles,sitOut:new Set(here.filter(id=>!placers.includes(id))),place:new Map(placers.map(id=>[id,{type:null,x:null,y:null,locked:false,err:''}]))};
  // Extra hazard cards are used here: that player places a bonus hazard (key "<id>+").
  for(const id of here){const p=players.get(id);if(p.bonusHaz){p.bonusHaz=false;build.place.set(id+'+',{type:null,x:null,y:null,locked:false,err:'',bonus:true})}}
  for(const p of players.values()){p.strokes=0;p.holed=false;p.club=null}
  S.phase='setup';S.sfx('turn');S.push();
}
// Is (x,y) an OK spot for this hazard? Returns '' or the reason it isn't.
const owner=k=>players.get(String(k).replace(/\+$/,''));
// Which of a player's placements they're working on: their own, then their bonus one.
function myPlaceKey(id){for(const k of [id,id+'+']){const e=build.place.get(k);if(e&&!e.locked)return k}return null}
function placeErr(type,x,y){
  const h=hole;
  if(!inPlay(h,x,y))return'Put it on the course, not out of bounds.';
  if(type==='stream'&&Math.hypot(x-h.tee.x,y-h.tee.y)<120)return'Too close to the tee.';
  return'';
}
// Tee and green rules use the hazard's real shape against the real tee box and green outline, so a bunker
// can hug the green (like a real greenside bunker) and small holes still have room.
function shapeErr(sh){
  const h=hole;
  if(touches(sh,{x:h.tee.x,y:h.tee.y,r:36*h.k+8},0))return'Too close to the tee.';
  if(touches(sh,{b:h.green},sh.type==='pond'||sh.type==='stream'?20:10))return'Too close to the green.';
  if(h.island&&touches(sh,{x:h.gc.x,y:h.gc.y,r:h.island},4))return'Too close to the island green.';
  return'';
}
// The exact shape a hazard will have, made the moment you tap, so previews (phones + big screen) match the real thing.
function hazShape(type,x,y){
  const h=hole,k=h.k,sz=build&&build.place.size>=5?.8:1;
  if(type==='tree')return{type,x,y,r:34*k*sz};
  if(type==='bunker'){const r=30*k*sz;return{type,x,y,b:blob(x,y,r*1.45,r*.9,[.2,.1,.04])}}
  if(type==='pond')return{type,x,y,b:blob(x,y,64*k*sz,46*k*sz,[.14,.12,.05])};
  // Stream: straight across the hole at that spot, square to the fairway.
  let best=null;for(let s=0;s<h.L;s+=6){const q=along(h.pts,s),d=Math.hypot(q.x-x,q.y-y);if(!best||d<best.d)best={q,d}}
  const q=best.q,span=h.fw/2+h.rough+40,ph=rnd(0,6.28),P=[];
  for(let i=-14;i<=14;i++){const u=i/14*span,w=Math.sin(i*.55+ph)*14;P.push({x:x+q.n.x*u+q.t.x*w,y:y+q.n.y*u+q.t.y*w})}
  return{type,x,y,st:{pts:P,w:18*Math.max(k,.8)*sz}};
}
// Do two shapes touch (allowing a small gap)? A shape is a blob {b}, a stream {st}, or a circle {x,y,r}.
function touches(A,B,gap=8){
  const near=(S,p,extra)=>S.b?(inBlob(S.b,p.x,p.y)||S.b.pts.some(q=>Math.hypot(q.x-p.x,q.y-p.y)<extra))
    :S.st?polyDist(S.st.pts,p)<S.st.w/2+extra:Math.hypot(S.x-p.x,S.y-p.y)<S.r+extra;
  const circ=S=>!S.b&&!S.st;
  if(circ(A))return near(B,A,A.r+gap);
  if(circ(B))return near(A,B,B.r+gap);
  const pts=S=>S.b?S.b.pts:S.st.pts;
  return pts(A).some(p=>near(B,p,gap))||pts(B).some(p=>near(A,p,gap));
}
// Hazards can sit right next to each other but never overlap water or another player's hazard.
function overlapErr(id,sh){
  // gap 1: hazards may sit right against each other (a wall of trees), they just can't overlap
  if(hole.waters.some(w=>touches(sh,{b:w},1))||hole.streams.some(st=>touches(sh,{st},1)))return'That’s on top of the water. Move it over a bit.';
  for(const [oid,o] of build.place){if(oid===id||!o.shape)continue;
    if(touches(sh,o.shape,1)){const p=owner(oid);if(owner(id)===p)return'That overlaps your other hazard. Move it over a bit.';return`That overlaps ${p?p.name+'’s':'another'} ${HAZ[o.type].t.toLowerCase()}. Move it over a bit.`}}
  return'';
}
function onSetupInput(id,m){
  if(!build||!m)return;
  if(build.stage==='shape'){
    if(m.kind!=='choose'||m.v==null)return;
    const list=build.roles.get(id),r=list&&pending(list);if(!r||!ROLES[r.key].opts().some(o=>o.v===m.v))return;
    r.v=m.v;S.sfx('tap');if([...build.roles.values()].every(l=>!pending(l)))build.until=Math.min(build.until,Date.now()+600);S.push();return;
  }
  if(build.stage!=='place')return;
  // Someone who was away when building started (phone asleep, reconnecting) still gets to place one.
  if(!build.place.has(id)&&players.has(id)&&!build.sitOut.has(id)&&[...build.place.keys()].filter(k=>!k.endsWith('+')).length<T.maxHaz)build.place.set(id,{type:null,x:null,y:null,locked:false,err:''});
  // Their bonus hazard (extra hazard card) comes after their first one is locked in.
  const key=myPlaceKey(id),pl=key&&build.place.get(key);id=key;
  if(!pl||pl.locked)return;
  if(m.kind==='choose'){
    if(m.v==='back'){pl.type=null;pl.x=pl.y=null;pl.shape=null;pl.err=''}
    else if(m.v==='lock'){if(pl.x!=null)pl.locked=true}
    else if(HAZ[m.v]){pl.type=m.v;pl.x=pl.y=null;pl.shape=null;pl.err=''}
  }else if(m.kind==='tap'&&pl.type){
    const x=+m.x,y=+m.y;let e=placeErr(pl.type,x,y),sh=null;
    if(!e){sh=hazShape(pl.type,x,y);e=shapeErr(sh)||overlapErr(id,sh)}
    pl.err=e;if(!e){pl.x=x;pl.y=y;pl.shape=sh}
  }else return;
  S.sfx('tap');if([...build.place.values()].every(p=>p.locked))build.until=Math.min(build.until,Date.now()+600);S.push();
}
function pickTxt(r){
  if(r.key==='par')return`Par ${r.v}`;
  if(r.key==='wind')return`${WINDS[r.v].t} wind`;
  return THEMES[r.v].n;
}
// A random legal spot (for anyone who ran out of time).
function randomSpot(id,type){
  const bb=holeBox(hole);
  for(let i=0;i<300;i++){let x,y;if(i%2){const q=along(hole.pts,hole.L*rnd(.15,.9)),o=rnd(-1,1)*(hole.fw/2+hole.rough*.5);x=q.x+q.n.x*o;y=q.y+q.n.y*o}
    else{x=bb.x+rnd(0,bb.w);y=bb.y+rnd(0,bb.h)}
    if(placeErr(type,x,y))continue;const sh=hazShape(type,x,y);if(!shapeErr(sh)&&!overlapErr(id,sh))return sh}
  return null;
}
function buildTick(){
  const now=Date.now();if(now<build.until)return;
  if(build.stage==='shape'){
    for(const list of build.roles.values())for(const r of list)if(r.v==null)r.v=pick(ROLES[r.key].opts()).v;
    // Build the hole's shape now so everyone can see it (and place hazards on it).
    const cfg={par:4,theme:'classic',wind:null,hazards:[]};
    for(const list of build.roles.values())for(const r of list){
      if(r.key==='par')cfg.par=+r.v;else if(r.key==='theme')cfg.theme=r.v;
      else{const w=WINDS[r.v];cfg.wind={mph:Math.round(rnd(w.r[0],w.r[1])),a:rnd(0,Math.PI*2)}}}
    card[holeNo-1]=cfg.par;hole=makeHole(cfg);
    build.stage='show';build.until=now+SHOW_MS;S.sfx('jingle');S.push();
  }else if(build.stage==='show'){build.stage='place';build.until=now+PLACE_SECS*1000;S.sfx('turn');S.push()}
  else if(build.stage==='place'){
    for(const [id,pl] of build.place){if(!pl.type)pl.type=pick(Object.keys(HAZ));if(!pl.shape){const sh=randomSpot(id,pl.type);if(sh){pl.x=sh.x;pl.y=sh.y;pl.shape=sh}}pl.locked=true}
    realizeHazards();build.stage='reveal';build.until=now+REVEAL_MS;S.sfx('jingle');S.push();
  }else finishBuild();
}
// Turn placements into real hazards (the exact shapes previewed). Plain bunkers/trees already on the hole
// that a new hazard covers are cleared away; players' own hazards never overlap (checked when placed).
function realizeHazards(){
  const h=hole,moved=[];
  for(const [pid,pl] of build.place){const sh=pl.shape;if(!sh)continue;const by=(owner(pid)||{}).color||null;
    if(sh.b)sh.b.by=by;if(sh.st)sh.st.by=by;
    h.sand=h.sand.filter(o=>o.player||!touches(sh,{b:o},2));
    h.trees=h.trees.filter(t=>{if(t.dark||t.player||!touches(sh,{x:t.x,y:t.y,r:t.r},2))return true;moved.push(t);return false});
    if(sh.type==='tree')h.trees.push({x:sh.x,y:sh.y,r:sh.r,h:BIG_TREE_H,s:rnd(0,6.28),dark:false,player:true,by});
    else if(sh.type==='bunker'){sh.b.player=true;h.sand.push(sh.b)}
    else if(sh.type==='pond')h.waters.push(sh.b);
    else h.streams.push(sh.st)}
  // Course trees a new hazard landed on aren't lost: each moves to the nearest clear spot in the rough.
  const P=h.pts,ok=c=>inPlay(h,c.x,c.y)&&P.every((q,j)=>j===P.length-1||segDist(c,q,P[j+1])>h.fw/2+4)
    &&Math.hypot(c.x-h.tee.x,c.y-h.tee.y)>90&&Math.hypot(c.x-h.gc.x,c.y-h.gc.y)>h.gR+30
    &&!h.waters.some(b=>touches(c,{b}))&&!h.sand.some(b=>touches(c,{b}))&&!h.streams.some(st=>touches(c,{st}))
    &&h.trees.every(o=>Math.hypot(o.x-c.x,o.y-c.y)>o.r+c.r+6);
  for(const t of moved)for(let i=0;i<500;i++){const d=20+i*.7,a=rnd(0,6.28),c={x:t.x+Math.cos(a)*d,y:t.y+Math.sin(a)*d,r:t.r};
    if(ok(c)){h.trees.push({...t,x:c.x,y:c.y});break}}
  h.art=null;
}
function finishBuild(){
  build=null;endGust();
  for(const p of players.values()){p.ball={...hole.tee};p.strokes=0;p.holed=false;p.club=null}
  S.phase='busy';S.toast(`Par ${hole.par} · ${THEMES[hole.theme].n}`);S.nextTurn();
}
// The map phones show while placing: the hole as simple shapes, no-go zones, and everyone's hazards so far.
const R=v=>Math.round(v);
function mapOps(){
  if(!build||(build.stage!=='place'&&build.stage!=='reveal'))return null;
  const h=hole,col=(THEMES[h.theme]||THEMES.classic).colors||{rough:'#3c7a33',oob:'#173318'},line=P=>P.map(q=>[R(q.x),R(q.y)]),poly=b=>b.pts.filter((q,i)=>i%3===0).map(q=>[R(q.x),R(q.y)]);
  const ops=h.isles?[{k:'fill',c:'#2479b8'},...h.isles.flatMap(s=>[{k:'poly',pts:poly(s.o),c:'#3c7a33'},...(s.f?[{k:'poly',pts:poly(s.f),c:'#62b24c'}]:[])])]
    :[{k:'fill',c:col.oob},{k:'line',pts:line(h.pts),w:R((h.fw/2+h.rough)*2),c:col.rough},{k:'circle',x:R(h.gc.x),y:R(h.gc.y),r:R(Math.max(h.gR+h.rough*.7,h.island+h.rough*.5)),c:col.rough},
    {k:'line',pts:line(h.pts),w:R(h.fw),c:'#62b24c'}];
  if(h.island)ops.push({k:'circle',x:R(h.gc.x),y:R(h.gc.y),r:R(h.island),c:'#2f8fd2'});
  ops.push({k:'poly',pts:poly(h.green),c:'#80cf60'});
  for(const w of h.waters)ops.push({k:'poly',pts:poly(w),c:'#2f8fd2'});
  for(const st of h.streams)ops.push({k:'line',pts:line(st.pts),w:R(st.w),c:'#2f8fd2'});
  for(const b of h.sand)ops.push({k:'poly',pts:poly(b),c:'#ead79f'});
  for(const t of h.trees)if(!t.dark)ops.push({k:'circle',x:R(t.x),y:R(t.y),r:R(t.r),c:'#2a6b2e'});
  ops.push({k:'circle',x:R(h.tee.x),y:R(h.tee.y),r:14,c:'#9ee07f'},{k:'circle',x:R(h.cup.x),y:R(h.cup.y),r:6,c:'#111'});
  // No-go zones (dashed red): no part of a hazard may cross them. Tee: the shapeErr circle. Green: its outline pushed
  // out by the bunker/tree margin (ponds and streams need a bit more); island green: the water ring.
  ops.push({k:'ring',x:R(h.tee.x),y:R(h.tee.y),r:R(36*h.k+8),c:'#ff6b5f'});
  if(h.island)ops.push({k:'ring',x:R(h.gc.x),y:R(h.gc.y),r:R(h.island+4),c:'#ff6b5f'});
  else ops.push({k:'dpoly',pts:h.green.pts.filter((q,i)=>i%2===0).map(q=>{const d=Math.hypot(q.x-h.green.x,q.y-h.green.y)||1,m=10;return[R(q.x+(q.x-h.green.x)/d*m),R(q.y+(q.y-h.green.y)/d*m)]}),c:'#ff6b5f'});
  if(build.stage==='place'){
    // each placed hazard outlined in its placer's colour (o), like on the big screen
    for(const [pid,pl] of build.place){const sh=pl.shape;if(!sh)continue;const o=(owner(pid)||{}).color||'';
      if(sh.b)ops.push({k:'poly',pts:poly(sh.b),c:sh.type==='pond'?'#2f8fd2':'#ead79f',o});
      else if(sh.st)ops.push({k:'line',pts:line(sh.st.pts),w:R(sh.st.w),c:'#2f8fd2',o});
      else ops.push({k:'circle',x:R(sh.x),y:R(sh.y),r:R(sh.r),c:'#1e5523',o})}
    for(const [id,pl] of build.place){const p=owner(id);if(p&&pl.x!=null)ops.push({k:'mark',x:R(pl.x),y:R(pl.y),c:p.color,sym:HAZ[pl.type].sym,id})}
  }
  const bb=holeBox(h);return{x:R(bb.x),y:R(bb.y),w:R(bb.w),h:R(bb.h),ops};   // phone map frames just the hole (bigger to tap)
}
// Big screen while building.
function panel(title,sub,rows,top){
  const pw=640,ph=96+rows.length*42,px=(W-pw)/2,py=top?16:Math.max(16,(H-ph)/2);
  ctx.fillStyle='rgba(14,17,13,.95)';ctx.strokeStyle='#30372d';ctx.lineWidth=2;ctx.beginPath();ctx.roundRect(px,py,pw,ph,18);ctx.fill();ctx.stroke();
  ctx.textAlign='left';ctx.fillStyle='#fff';ctx.font='400 28px Bungee,sans-serif';ctx.fillText(title,px+26,py+44);
  ctx.font='700 16px Barlow,sans-serif';ctx.fillStyle='#a2ab9c';ctx.fillText(sub,px+26,py+70);
  rows.forEach((r,i)=>{const y=py+104+i*42;if(r.c)circle(px+36,y-6,8,r.c);
    ctx.textAlign='left';ctx.font='800 19px Barlow,sans-serif';ctx.fillStyle='#fff';ctx.fillText(r.n,r.c?px+54:px+26,y);
    const room=pw-210-26;let fs=r.big?19:16;do{ctx.font=`800 ${fs}px Barlow,sans-serif`}while(ctx.measureText(r.v).width>room&&--fs>11);
    ctx.fillStyle=r.col||'#a2ab9c';ctx.fillText(r.v,px+210,y)});
}
function timerBar(top){const f=clamp((build.until-Date.now())/((build.stage==='shape'?SHAPE_SECS:PLACE_SECS)*1000),0,1),px=(W-640)/2+26,py=top?16+80:0;ctx.fillStyle='#2a2f27';ctx.fillRect(px,py,588,6);ctx.fillStyle='#ff4338';ctx.fillRect(px,py,588*f,6)}
function drawBuild(){
  const st=build.stage;
  if(st==='shape'){
    ctx.fillStyle='rgba(8,10,7,.74)';ctx.fillRect(0,0,W,H);
    const rows=[...build.roles].map(([id,list])=>{const p=players.get(id),done=!pending(list);return{n:p?p.name:'',c:p&&p.color,v:list.map(r=>ROLES[r.key].label).join(' + ')+(done?'  ✓':'  · picking…'),col:done?'#8fe36b':'#a2ab9c'}});
    panel(`Build hole ${holeNo}`,`Step 1: pick the shape on your phones · ${secsLeft()}s`,rows,false);return;
  }
  const shape=[...build.roles].flatMap(([,l])=>l).map(pickTxt).join(' · ');
  if(st==='show'){panel(`Hole ${holeNo}: ${shape}`,'Next: everyone places a hazard!',[],true);return}
  if(st==='place'){
    // Live previews of everyone's hazards on the real hole.
    for(const [id,pl] of build.place){const p=owner(id);if(!p||pl.x==null)continue;
      const sh=pl.shape;ctx.globalAlpha=.75;
      if(sh&&sh.b){blobPath(sh.b);ctx.fillStyle=sh.type==='pond'?'#2f8fd2':'#ead79f';ctx.fill()}
      else if(sh&&sh.st){ctx.beginPath();sh.st.pts.forEach((q,i)=>i?ctx.lineTo(q.x,q.y):ctx.moveTo(q.x,q.y));ctx.strokeStyle='#2f8fd2';ctx.lineWidth=sh.st.w;ctx.lineCap=ctx.lineJoin='round';ctx.stroke()}
      else if(sh){drawTree({x:sh.x,y:sh.y,r:sh.r,s:0,dark:false})}
      ctx.globalAlpha=1;ctx.strokeStyle=p.color;ctx.lineWidth=4;ctx.beginPath();ctx.arc(pl.x,pl.y,16,0,7);ctx.stroke();
      ctx.font='800 14px Barlow,sans-serif';ctx.textAlign='center';ctx.lineWidth=4;ctx.strokeStyle='rgba(0,0,0,.6)';ctx.strokeText(p.name,pl.x,pl.y-24);ctx.fillStyle='#fff';ctx.fillText(p.name,pl.x,pl.y-24)}
    const names=[...build.place].map(([id,pl])=>{const p=owner(id);return p?`${p.name}${pl.bonus?' (bonus)':''}${pl.locked?' ✓':''}`:''}).filter(Boolean).join('   ');
    panel(`Place your hazards · ${secsLeft()}s`,names,[],true);timerBar(true);return;
  }
  // reveal: the finished hole underneath, a summary on top
  const rows=[...build.place].map(([id,pl])=>{const p=owner(id),sh=(build.roles.get(id)||[]).map(pickTxt);return{n:p?p.name+(pl.bonus?' 🃏':''):'',c:p&&p.color,v:[...sh,pl.type?HAZ[pl.type].t:''].filter(Boolean).join('  ·  '),col:'#ffd23f',big:true}});
  panel(`Hole ${holeNo}`,shape,rows,false);
}

/* ---------- what screens and phones show ---------- */
// Score relative to par for the holes a player has finished.
function toPar(p){let s=0,par=0;p.card.forEach((v,i)=>{if(v!=null){s+=v;par+=card[i]}});const d=s-par;return d===0?'E':d>0?`+${d}`:`${d}`}
const lieTxt=b=>{const l=surf(b.x,b.y);return LIENAME[l]?` · ${LIENAME[l]}`:''};
const fxLabels=fx=>fx?[fx.shaky&&'🫨 Shaky hands',fx.gust&&'💨 Gust',fx.fog&&'🌫️ Fog',fx.caddie&&`🎒 Caddie: ${CLUB[fx.caddie.club].n} only`,fx.power&&'⚡ Power swing'].filter(Boolean):[];
function banner(p){
  const c=p.club?CLUB[p.club]:null;
  const lie=surf(p.ball.x,p.ball.y),w=hole.wind,calm=!T.wind||w.mph<2,wp=waitPick?picking():[];
  if(wp.length)return{title:`Waiting for ${wp.map(o=>o.name).join(' & ')}`,color:wp[0].color,sub:'Picking a heckle card · the game goes on once they choose',
    stats:[{l:'To pin',v:`${yds(p.ball)} yds`},{l:'Lie',v:lie[0].toUpperCase()+lie.slice(1)},{l:'Wind',v:calm?'Calm':`${w.mph} mph`,arrow:calm?null:w.a}],meter:0};
  return{title:fly?`${p.name} swings`:replay?'Instant replay':`${p.name} is up`,color:p.color,
    sub:[c?c.n:S.phase==='turn'?'Picking a club':'',`Stroke ${p.strokes+(S.phase==='turn'?1:0)}`,...fxLabels(p.fx)].filter(Boolean).join(' · '),
    // Big tiles: the first thing players look at before swinging.
    stats:[{l:'To pin',v:`${yds(p.ball)} yds`},{l:'Lie',v:lie[0].toUpperCase()+lie.slice(1),w:lie==='rough'||lie==='sand'},
      {l:'Wind',v:calm?'Calm':`${w.mph} mph`,arrow:calm?null:w.a}],
    meter:fly&&lastShot?lastShot.pow:0};
}
// Points the big-screen panel should avoid covering (world units): current ball, the pin, where the aim line ends.
function focus(){
  const pts=[{x:hole.cup.x,y:hole.cup.y}],cur=players.get(S.turn);
  if(fly)pts.push({x:fly.x,y:fly.y});
  if(cur){pts.push({...cur.ball});if(cur.club){const a=aimDir(cur),r=maxYds(cur.club,cur.ball)*2*hole.k*(cur.fx&&cur.fx.power?1.25:1);pts.push({x:cur.ball.x+Math.cos(a)*r,y:cur.ball.y+Math.sin(a)*r})}}
  return pts;
}
function standings(){return[...players.values()].sort((a,b)=>a.total-b.total)}
function scores(){
  const rows=standings(),final=holeNo>=card.length;
  let sub=`Par ${hole.par} · ${card.length-holeNo} hole${card.length-holeNo===1?'':'s'} to go`;
  if(final&&rows.length){const best=rows[0].total,win=rows.filter(p=>p.total===best).map(p=>p.name);
    sub=win.length>1?`Tie: ${win.join(' & ')} at ${best}`:`${win[0]} wins with ${best} (${toPar(rows[0])})`;if(rows.length===1)sub=`You shot ${best} (${toPar(rows[0])})`}
  return{title:final?'Final scores':`Hole ${holeNo} complete`,sub,next:final?'Play another round':'Next hole',
    cols:['Hole','Total','To par','🎯'],rows:rows.map(p=>({name:p.name,color:p.color,vals:[p.holed?p.strokes:'–',p.total,toPar(p),p.calls||0]}))};
}
// Status for one phone (id = null means a phone that isn't in the game yet).
// Every phone also gets its 🃏 hand (cards, a card offer to pick from) during play.
function phoneView(id){const v=viewFor(id);if(id&&S.phase!=='lobby'&&S.phase!=='setup'||(id&&players.get(id)&&players.get(id).offer)){const h=handOf(id);if(h)v.hand=h}return v}
function viewFor(id){
  if(S.phase==='setup'&&build){
    const st=build.stage,secs=secsLeft();
    if(st==='shape'){
      const list=id&&build.roles.get(id);
      if(!list)return{t:`Build hole ${holeNo}`,s:id&&build.sitOut.has(id)?'Others are building this one. Watch the big screen!':'Others are picking the shape. Get ready to place a hazard!'};
      const r=pending(list);if(!r)return{t:'Locked in!',s:`Waiting for the others · ${secs}s`};
      const step=list.length>1?` · pick ${list.indexOf(r)+1} of ${list.length}`:'';
      return{t:`Build hole ${holeNo}`,s:`${secs}s left${step}`,a:true,chT:ROLES[r.key].title,ch:ROLES[r.key].opts()};
    }
    if(st==='show')return{t:'Here’s the hole…',s:'Look at the big screen. Next: place a hazard!'};
    if(st==='reveal')return{t:'Here comes the hole…',s:'Watch the big screen.'};
    if(id&&build.sitOut.has(id)&&!build.place.has(id+'+'))return{t:'Sit back this time',s:`The others are placing hazards · ${secs}s`};
    const pk=id&&myPlaceKey(id),pl=id&&(pk?build.place.get(pk):players.has(id)&&!build.place.has(id)&&!build.sitOut.has(id)?{type:null,x:null}:null);
    if(!pl)return{t:'Locked in!',s:`Waiting for the others · ${secs}s`};
    if(pl.bonus&&!pl.type)return{t:'Bonus hazard!',s:`Your extra hazard card · ${secs}s left`,a:true,chT:'Pick your bonus hazard',ch:HAZ_OPTS()};
    if(pl.locked)return{t:'Locked in!',s:`Waiting for the others · ${secs}s`};
    if(!pl.type)return{t:'Add a hazard',s:`${secs}s left`,a:true,chT:'Pick your hazard',ch:HAZ_OPTS()};
    // map: tap to place (tap again to move), then lock it in
    const ch=[{v:'back',t:'Change hazard'}];if(pl.x!=null)ch.unshift({v:'lock',t:'Lock it in'});
    return{t:`Place your ${HAZ[pl.type].t.toLowerCase()}`,s:pl.err||(pl.x==null?`Tap the map · ${secs}s`:`Tap again to move it · ${secs}s`),warn:!!pl.err,a:true,map:true,chT:'',ch};
  }
  const ph=S.phase,mine=id&&players.get(id),cur=players.get(S.turn),myTurn=!!id&&S.turn===id&&ph==='turn';
  if(ph==='lobby')return{t:'You’re in!',s:'Waiting to tee off.'};
  if(ph==='done'){
    if(holeNo>=card.length){const r=standings(),place=mine?r.indexOf(mine)+1:0;
      return{t:place===1?'You win!':'Round complete',s:mine?`${mine.total} strokes (${toPar(mine)}) · ${['','1st','2nd','3rd'][place]||place+'th'} place`:'Check the big screen.'}}
    return{t:'Hole complete',s:mine?`You took ${mine.strokes} · total ${mine.total} (${toPar(mine)})`:'Check the big screen.'};
  }
  if(waitPick&&(ph==='busy'||ph==='turn')){const wp=picking();
    if(mine&&mine.offer)return{t:'Pick your card!',s:'Everyone’s waiting on you. Tap 🃏 New! if you closed it.'};
    if(wp.length)return{t:`Waiting for ${wp.map(o=>o.name).join(' & ')}`,s:'They’re picking a heckle card.'}}
  if(myTurn){
    // Distance, lie and wind live on the big screen now; the phone keeps room for the swing pad.
    // inst: picking a club switches the phone straight away (it confirms with the host in the background).
    const b=mine.ball,rec=recommend(b);
    const fl=fxLabels(mine.fx),hk=[noteOf(mine),...fl].filter(Boolean).join(' · '),cad=mine.fx&&mine.fx.caddie;
    const v={t:'Your shot',boost:mine.fx&&mine.fx.power?1.25:1,s:`${hk?hk+' · ':''}Stroke ${mine.strokes+1} · Par ${hole.par}`,warn:fl.some(x=>!/Power/.test(x)),a:true,inst:!cad,
      chT:'Pick a club',ch:CLUBS.filter(c=>!cad||c.id===cad.club).map(c=>({v:c.id,t:c.n,sk:SKETCH[c.id],rec:!cad&&c.id===rec}))};
    if(!mine.club)return{...v,sel:null};
    return{...v,sel:mine.club,selTxt:CLUB[mine.club].n,selSk:SKETCH[mine.club]};
  }
  const who=cur?cur.name:'';
  const base={t:replay?'Instant replay':cur?(cur.away?`Waiting for ${who} to come back`:`${who} is up`):'Hang tight',s:fly?'Ball in the air…':noteOf(mine)||'Watch the big screen.'};
  // While someone else lines up: call the shot, and play a heckle card if you have one.
  if(mine&&cur&&cur!==mine&&ph==='turn'&&!cur.away){
    const ch=[];const myCall=calls.get(id);
    if(callsOpen)for(const [v,t] of Object.entries(CALLS))ch.push({v,t,k:'call',on:myCall===v});
    if(T.cards&&mine.cards.length)ch.push({v:'cards',t:`🃏 Play a card (${mine.cards.length})`,local:'cards',card:true});
    const myCards=(mine.cards||[]).length,prog=`${mine.calls%T.callsPer}/${T.callsPer} to a card`;
    const s=[noteOf(mine),callsOpen?(myCall?`You called ${CALLS[myCall]} · ${prog}`:`Where will it stop? · ${prog}`):''].filter(Boolean).join(' · ');
    if(ch.length)return{...base,s,side:true,chT:callsOpen?'Call the shot':'',ch,cards:myCards};
    return{...base,s:s||base.s};
  }
  if(mine&&mine.holed&&!replay)return{t:'You’re in the hole',s:noteOf(mine)||`${mine.strokes} strokes · waiting for the others`};
  if(mine&&cur===mine&&(fly||ph==='busy'))return{t:replay?'Instant replay':'Nice swing!',s:fly?'Ball in the air…':'Watch the big screen.'};
  return base;
}

hole=makeHole(randomCfg(card[0]));  // first hole (built here, after all helpers exist)
return{
  words:{start:'Tee off',reset:'Reset hole',newRound:'Skip hole',resetToast:'Hole reset'},
  layout:'swipe',layoutOpts:()=>({pull:T.pull,acc:T.acc}),
  tunables,setup:SETUP,setTune:(k,v)=>{if(!(k in T))return;T[k]=v;
    // In the lobby the holes setting re-deals the card right away (the hole on screen stays as hole 1).
    if(k==='holes'&&S.phase==='lobby'&&!build){card=makeCard();const i=card.indexOf(hole.par);if(i>0)[card[0],card[i]]=[card[i],card[0]];holeNo=1}},
  W,H,view,render,update,newPlayer,pickNext,onTurn,onInput,onSideInput,
  teeOff,newRound,resetRound,regenerate,onSetupInput,sharedMap:mapOps,
  round:()=>`${card.join('')}-${holeNo}`,info:()=>`Hole ${holeNo}/${card.length}`,hudLabel:()=>build?`Hole ${holeNo}/${card.length} · building…`:`Hole ${holeNo}/${card.length} · Par ${hole.par}${hole.theme!=='classic'?' · '+THEMES[hole.theme].n:''}`,
  barInfo:()=>({t:`Hole ${holeNo}`,s:build?'Building…':`Par ${hole.par}${hole.theme!=='classic'?' · '+THEMES[hole.theme].n:''}`}),
  chip:p=>({text:`${p.strokes}${p.holed?' ✓':''}${(p.cards||[]).length?' '+'🃏'.repeat(p.cards.length):''}`,done:p.holed}),
  banner,focus,scores,phoneView,notice:()=>notice&&{title:notice.title,sub:notice.sub,color:notice.color,cards:notice.cards},
  _debug:{get build(){return build},get fly(){return fly},get hole(){return hole},setHole:h=>{hole=h},make:makeHole,surf,maxYds,clubAt,CLUBS,recommend}
};
};
