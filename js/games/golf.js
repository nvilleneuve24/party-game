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
     round(), info(), hudLabel(), chip(p), banner(p), scores(), phoneView(id)
   phoneView returns {t,s} status text plus, on your turn: a (controls on), stats ([{l,v,w}] tiles),
   chT + ch (choices: {v,t,sk sketch,rec}), sel (chosen), selTxt, selSk, pin (target as % of full power).
   The shell gives: S.players, S.mode, S.phase ('lobby'|'turn'|'busy'|'done'), S.turn,
   S.toast(msg), S.nextTurn(), S.push(), S.banner(), S.sfx(name). */
window.Games=window.Games||{};
Games.golf=function(S){
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const rnd=(a,b)=>a+Math.random()*(b-a);
// World size, gravity, holes per round, stroke limit before a player picks up. 2 world units = 1 yard.
const W=1000,H=560,G=600,HOLES=9,PICKUP=10;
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
  {key:'wind',label:'Wind strength',min:0,max:2,step:.1,def:1,fmt:v=>v===0?'off':`${Math.round(v*100)}%`},
  {key:'build',label:'Players build each hole',lobby:true,desc:'Before every hole, everyone picks the length, wind, theme or a hazard on their phone.',toggle:true,min:0,max:1,step:1,def:1,fmt:v=>v?'On':'Off'}
];
const T={};for(const t of tunables)T[t.key]=t.def;
const players=S.players;
let card=makeCard(),holeNo=1,hole=null,fly=null,lastShot=null,replay=null,pend=null,ctx=null;

/* ---------- course ---------- */
// A 9-hole card: two par 3s, five par 4s, two par 5s, shuffled (par 36). In builder mode players overwrite each par.
function makeCard(){const c=[3,3,4,4,4,4,4,5,5];for(let i=c.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[c[i],c[j]]=[c[j],c[i]]}return c}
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
  links:{n:'Links',d:'Seaside: no trees, pot bunkers',fw:1.1,rough:1.15,trees:0,forest:false,pots:true,colors:{rough:'#7f9c45',oob:'#5a6a2c',stripe:'rgba(0,0,0,.14)'}}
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
  const par=cfg.par,th=THEMES[cfg.theme]||THEMES.classic,k=par===5?.66:1;
  const cup={x:rnd(850,915),y:rnd(110,450)};
  let tee,pts;
  if(par===3){tee={x:rnd(400,480),y:rnd(150,410)};pts=[tee,{x:(tee.x+cup.x)/2,y:clamp((tee.y+cup.y)/2+rnd(-50,50),130,430)},cup]}
  else{tee={x:70,y:rnd(130,430)};pts=[tee,{x:340,y:rnd(130,430)},{x:620,y:rnd(130,430)},cup]}
  // Par 5 keeps a wider fairway and full-width rough than strict zooming would give, so long holes stay fair.
  const fw=110*(par===5?.82:1)*th.fw,gr=72*k,rough=ROUGH*th.rough;
  const h={par,k,theme:cfg.theme||'classic',tee,cup,pts,L:pathLen(pts),waters:[],streams:[],sand:[],trees:[],fw,gr,rough,
    island:th.island?gr+46*k:0,wind:cfg.wind||randomWind(),picks:cfg.picks||[],art:null};
  for(const hz of cfg.hazards||[])addHazard(h,hz.type,hz.zone);
  // Base bunkers: two by the green (pot bunkers on links), one beside the fairway on longer holes.
  const a0=rnd(0,6.28),gd=gr+24*k;
  if(!h.island)for(let i=0;i<(th.pots?3:2);i++)placeBunker(h,()=>{const a=a0+i*rnd(1.6,2.6)+rnd(-.6,.6);return{x:cup.x+Math.cos(a)*gd,y:clamp(cup.y+Math.sin(a)*gd,30,530)}},th.pots?.7:1);
  const side=(lo,hi)=>()=>{const q=along(pts,h.L*rnd(lo,hi)),sd=Math.random()<.5?-1:1;return{x:q.x+q.n.x*(fw/2+8*k)*sd,y:q.y+q.n.y*(fw/2+8*k)*sd}};
  if(par!==3)placeBunker(h,side(.45,.75));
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
  if(h.island&&Math.hypot(b.x-h.cup.x,b.y-h.cup.y)<h.island+r+gap)return false;
  return true;
}
const bunkerShape=(h,x,y,sz=1)=>{const r=rnd(22,30)*h.k*sz;return blob(x,y,r*1.4,r*.85,[.22,.1,.04])};
// A bunker tries up to 12 spots until it's clear of everything else.
function placeBunker(h,spot,sz=1){for(let i=0;i<12;i++){const q=spot(),b=bunkerShape(h,q.x,q.y,sz);if(clearOf(h,b)&&safeSpot(h,b)){h.sand.push(b);return true}}return false}
// Nothing goes on the tee box or the green.
function safeSpot(h,b){const r=blobR(b);return Math.hypot(b.x-h.tee.x,b.y-h.tee.y)>r+60&&Math.hypot(b.x-h.cup.x,b.y-h.cup.y)>h.gr+r+8}
// Where along the hole a zone is: off the tee, where drives land, or just short of the green.
// `spread` widens the search when the first spots don't fit.
function zoneS(h,zone,spread=1){
  const L=h.L,endS=L-(h.gr+70*h.k);
  const s=zone==='tee'?clamp(L*.28,120,endS-120):zone==='green'?endS:(h.par===3?L*.5:clamp(420*h.k,L*.35,L*.68));
  return clamp(s+rnd(-25,25)*spread,90,L-h.gr-30);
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
      const roomy=Math.hypot(q.x-h.tee.x,q.y-h.tee.y)>110&&Math.hypot(q.x-h.cup.x,q.y-h.cup.y)>h.gr+50&&P.every(p=>Math.hypot(p.x-h.tee.x,p.y-h.tee.y)>60&&Math.hypot(p.x-h.cup.x,p.y-h.cup.y)>h.gr+st.w);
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
        if(Math.hypot(x-h.tee.x,y-h.tee.y)>90&&Math.hypot(x-h.cup.x,y-h.cup.y)>h.gr+30&&h.trees.every(t=>Math.hypot(t.x-x,t.y-y)>t.r+r+10))
          h.trees.push({x,y,r,h:55,s:rnd(0,6.28),dark:false})}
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
  const P=h.pts;for(let i=0;i<P.length-1;i++)if(segDist({x,y},P[i],P[i+1])<h.fw/2+h.rough)return true;
  return Math.hypot(x-h.cup.x,y-h.cup.y)<Math.max(h.gr+h.rough*.8,h.island+h.rough*.5);
}
// Trees: a few in the rough along the fairway (in play), plus a dark forest out of bounds (scenery that also blocks).
function placeTrees(h,th){
  const P=h.pts,k=h.k,out=h.trees,want=Math.round((h.par===3?rnd(3,5):rnd(5,8))*th.trees);
  const fits=(x,y,r,gap)=>{
    if(x<-10||y<-10||x>W+10||y>H+10)return false;
    for(let j=0;j<P.length-1;j++)if(segDist({x,y},P[j],P[j+1])<h.fw/2+4)return false;
    if(Math.hypot(x-h.cup.x,y-h.cup.y)<Math.max(h.gr+40*k,h.island+r)||Math.hypot(x-h.tee.x,y-h.tee.y)<110*k)return false;
    for(const b of [...h.waters,...h.sand])if(Math.hypot(x-b.x,y-b.y)<r+90&&(inBlob(b,x,y)||b.pts.some(q=>Math.hypot(q.x-x,q.y-y)<r+6)))return false;
    if(h.streams.some(st=>polyDist(st.pts,{x,y})<st.w/2+r))return false;
    return out.every(t=>Math.hypot(t.x-x,t.y-y)>t.r+r+gap);
  };
  const add=(x,y,r,gap,dark)=>{if(fits(x,y,r,gap)){out.push({x,y,r,h:55,s:rnd(0,6.28),dark});return true}return false};
  const side=off=>{const q=along(P,rnd(.05,.95)*h.L),sd=Math.random()<.5?-1:1;return{x:q.x+q.n.x*off*sd,y:q.y+q.n.y*off*sd}};
  let n=0;for(let i=0;i<400&&n<want;i++){const r=rnd(20,28)*k,q=side(h.fw/2+rnd(14,Math.max(16,h.rough-r*.6)));if(add(q.x,q.y,r,26,false))n++}
  if(!th.forest)return;
  const base=out.length;
  for(let i=0;i<500&&out.length<base+34;i++){const r=rnd(22,32)*k,q=Math.random()<.6?side(h.fw/2+h.rough+rnd(r+6,190)):{x:rnd(0,W),y:rnd(0,H)};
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
  if(x<0||y<0||x>W||y>H)return'oob';
  for(const w of hole.waters)if(inBlob(w,x,y))return'water';
  for(const st of hole.streams)if(polyDist(st.pts,{x,y})<st.w/2)return'water';
  for(const s of hole.sand)if(inBlob(s,x,y))return'sand';
  const dc=Math.hypot(x-hole.cup.x,y-hole.cup.y);
  if(dc<hole.gr)return'green';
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
  c.beginPath();c.arc(h.cup.x,h.cup.y,h.gr+h.rough*.8+extra,0,7);c.fill();
}
function paintCourse(h){
  const mk=()=>{const c=document.createElement('canvas');c.width=W*ART;c.height=H*ART;const g=c.getContext('2d');g.scale(ART,ART);return[c,g]};
  const [cv,g]=mk();const prev=ctx;ctx=g;
  const col=(THEMES[h.theme]||THEMES.classic).colors||{rough:'#3c7a33',oob:'#173318',stripe:'rgba(0,0,0,.18)'};
  // rough everywhere, mowing stripes
  ctx.fillStyle=col.rough;ctx.fillRect(0,0,W,H);
  ctx.fillStyle='rgba(255,255,255,.04)';for(let x=0;x<W;x+=80)ctx.fillRect(x,0,40,H);
  // out-of-bounds layer: dark, with the playable band cut out of it (soft edge first, then the band)
  const [oc,o]=mk();o.fillStyle=col.oob;o.fillRect(0,0,W,H);o.fillStyle=col.stripe;for(let x=-H;x<W;x+=14){o.beginPath();o.moveTo(x,0);o.lineTo(x+H,H);o.lineTo(x+H+6,H);o.lineTo(x+6,0);o.fill()}
  o.globalCompositeOperation='destination-out';o.strokeStyle=o.fillStyle='rgba(0,0,0,.5)';bandPath(o,h,6);o.strokeStyle=o.fillStyle='#000';bandPath(o,h,0);
  ctx.drawImage(oc,0,0,W,H);
  const P=h.pts;ctx.lineCap=ctx.lineJoin='round';
  const path=()=>{ctx.beginPath();ctx.moveTo(P[0].x,P[0].y);for(let i=1;i<P.length;i++)ctx.lineTo(P[i].x,P[i].y)};
  path();ctx.strokeStyle='#4f9a3e';ctx.lineWidth=h.fw+10*h.k;ctx.stroke();
  path();ctx.strokeStyle='#62b24c';ctx.lineWidth=h.fw;ctx.stroke();
  path();ctx.strokeStyle='rgba(255,255,255,.06)';ctx.lineWidth=h.fw*.45;ctx.stroke();
  const c=h.cup;
  // Island green: a ring of water around the green.
  if(h.island){circle(c.x,c.y,h.island+6,'#3b7d33');circle(c.x,c.y,h.island,'#2f8fd2');circle(c.x,c.y,h.island-8,'#2884c6')}
  circle(c.x,c.y,h.gr+7*h.k,'#57a645');circle(c.x,c.y,h.gr,'#80cf60');circle(c.x,c.y,h.gr*.6,'rgba(255,255,255,.05)');
  for(const s of h.sand){
    blobPath(s,1.12);ctx.fillStyle='#4a9439';ctx.fill();
    blobPath(s,1,0,2.5);ctx.fillStyle='#b59c62';ctx.fill();
    blobPath(s);ctx.fillStyle='#ead79f';ctx.fill();ctx.strokeStyle='#c8b077';ctx.lineWidth=2;ctx.stroke();
    blobPath(s,.55,-4,-3);ctx.fillStyle='rgba(255,255,255,.2)';ctx.fill()}
  for(const w of h.waters){
    blobPath(w,1.07);ctx.fillStyle='#3b7d33';ctx.fill();
    blobPath(w);ctx.fillStyle='#2f8fd2';ctx.fill();
    blobPath(w,.72,3,4);ctx.fillStyle='#1b6fae';ctx.fill();
    blobPath(w,.3,-14,-10);ctx.fillStyle='rgba(255,255,255,.16)';ctx.fill()}
  // Streams: a muddy bank, the water, a glint down the middle.
  for(const st of h.streams){const line=(w,c)=>{ctx.beginPath();st.pts.forEach((q,i)=>i?ctx.lineTo(q.x,q.y):ctx.moveTo(q.x,q.y));ctx.strokeStyle=c;ctx.lineWidth=w;ctx.lineCap=ctx.lineJoin='round';ctx.stroke()};
    line(st.w+8,'#3b6e2f');line(st.w,'#2f8fd2');line(st.w*.3,'rgba(255,255,255,.22)')}
  const t=h.tee,tk=h.k;ctx.fillStyle='#74c25a';ctx.fillRect(t.x-26*tk,t.y-20*tk,52*tk,40*tk);circle(t.x-8*tk,t.y-14*tk,4,'#fff');circle(t.x-8*tk,t.y+14*tk,4,'#fff');
  circle(c.x,c.y,7,'#0b0b0b');
  ctx=prev;return cv;
}
function drawCourse(){if(!hole.art)hole.art=paintCourse(hole);ctx.drawImage(hole.art,0,0,W,H)}
// Top-down tree: shadow, canopy of a few overlapping circles, a highlight.
// Forest trees out of bounds are drawn darker so they sit back.
function drawTree(t){
  ctx.beginPath();ctx.ellipse(t.x+7,t.y+6,t.r*1.05,t.r*.9,0,0,7);ctx.fillStyle='rgba(0,0,0,.28)';ctx.fill();
  for(let i=0;i<5;i++){const a=t.s+i*1.26;circle(t.x+Math.cos(a)*t.r*.38,t.y+Math.sin(a)*t.r*.38,t.r*.66,t.dark?'#0c240e':'#123816')}
  for(let i=0;i<5;i++){const a=t.s+i*1.26;circle(t.x+Math.cos(a)*t.r*.36,t.y+Math.sin(a)*t.r*.36,t.r*.56,t.dark?'#1d4d21':'#2f7d34')}
  circle(t.x,t.y,t.r*.6,t.dark?'#245a28':'#3b9440');circle(t.x-t.r*.22,t.y-t.r*.26,t.r*.32,'rgba(255,255,255,.18)');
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
  const by=y-z*.35,r=6+z*.025;
  if(pulse){ctx.beginPath();ctx.arc(x,by,r+6+Math.sin(performance.now()/180)*3,0,7);ctx.strokeStyle=col;ctx.lineWidth=2;ctx.stroke()}
  circle(x,by,r+2.5,col);circle(x,by,r,'#fff');
  if(label){ctx.font='700 15px Barlow,sans-serif';ctx.textAlign='center';ctx.lineWidth=4;ctx.strokeStyle='rgba(0,0,0,.6)';ctx.strokeText(label,x,by-r-10);ctx.fillStyle='#fff';ctx.fillText(label,x,by-r-10)}
}
function drawTrail(pts,alpha){if(pts.length<2)return;ctx.beginPath();pts.forEach((q,i)=>i?ctx.lineTo(q.x,q.y):ctx.moveTo(q.x,q.y));ctx.strokeStyle=`rgba(255,255,255,${alpha})`;ctx.lineWidth=2.5;ctx.stroke()}
function aimDir(p){return Math.atan2(hole.cup.y-p.ball.y,hole.cup.x-p.ball.x)+(p.aim||0)*Math.PI/180}
function render(g){
  ctx=g;drawCourse();
  if(build){drawBuild();return}
  const turn=S.turn,aiming=S.phase==='turn',cur=players.get(turn);
  for(const [id,p] of players){if(p.holed||(fly&&fly.id===id))continue;drawBall(p.ball.x,p.ball.y,0,p.color,id===turn?p.name:'',id===turn&&aiming)}
  for(const t of hole.trees)drawTree(t);
  // Aim line once a club is picked (drawn above trees so it's never hidden): dashed to the club's full-power distance.
  if(S.mode==='host'&&aiming&&cur&&cur.club){const c=clubAt(cur.club,cur.ball),a=aimDir(cur),reach=maxYds(cur.club,cur.ball)*2*hole.k;
    const ex=cur.ball.x+Math.cos(a)*reach,ey=cur.ball.y+Math.sin(a)*reach;
    ctx.setLineDash([8,8]);ctx.strokeStyle='rgba(255,255,255,.75)';ctx.lineWidth=2.5;ctx.beginPath();ctx.moveTo(cur.ball.x,cur.ball.y);ctx.lineTo(ex,ey);ctx.stroke();ctx.setLineDash([]);
    ctx.beginPath();ctx.arc(ex,ey,10,0,7);ctx.strokeStyle='#fff';ctx.stroke();
    ctx.font='700 13px Barlow,sans-serif';ctx.textAlign='center';ctx.lineWidth=4;ctx.strokeStyle='rgba(0,0,0,.55)';const lb=`${c.n} 100%`;ctx.strokeText(lb,ex,ey-16);ctx.fillStyle='#fff';ctx.fillText(lb,ex,ey-16)}
  drawPin();
  if(fly){drawTrail(fly.trail,.55);const p=players.get(fly.id);drawBall(fly.x,fly.y,fly.z,p?p.color:'#fff','',false)}
  if(replay)drawReplay();
}
function update(dt){
  // Four small physics steps per frame keeps fast balls from skipping over the cup.
  if(fly)for(let i=0;i<4&&fly;i++)step(dt/4);
  if(replay)replay.t+=dt*replay.speed;
  if(build)buildTick();
}

/* ---------- replays ---------- */
// Every shot records its path; good finishes (chip-ins, long putts, holes-in-one) play back in slow motion.
const REC_HZ=60;
function drawReplay(){
  const r=replay,i=Math.min(r.frames.length-1,Math.floor(r.t*REC_HZ)),f=r.frames[i];
  drawTrail(r.frames.slice(Math.max(0,i-90),i+1).map(q=>({x:q.x,y:q.y-q.z*.35})),.8);
  drawBall(f.x,f.y,f.z,r.color,'',false);
  ctx.textAlign='center';ctx.font='400 26px Bungee,sans-serif';ctx.lineWidth=5;ctx.strokeStyle='rgba(0,0,0,.55)';
  const blink=Math.floor(performance.now()/450)%2;ctx.strokeText('REPLAY',W/2,40);ctx.fillStyle=blink?'#ff4338':'#fff';ctx.fillText('REPLAY',W/2,40);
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
  const pow=clamp(+sw.p||0,.03,1),a=aimDir(p)+clamp(+sw.a||0,-.8,.8)*T.acc;
  const hv=c.vz?c.hv*pow:c.hv*Math.sqrt(pow);
  // Trees the ball starts under don't block it, so you can always punch out.
  const under=new Set(hole.trees.filter(t=>Math.hypot(t.x-p.ball.x,t.y-p.ball.y)<t.r+4));
  fly={id,x:p.ball.x,y:p.ball.y,z:0,vx:Math.cos(a)*hv,vy:Math.sin(a)*hv,vz:c.vz,spin:clamp(+sw.c||0,-1,1)*T.curve,air:c.vz>0,
    from:{...p.ball},fromLie:c.lie,fromDist:distTo(p.ball),trail:[],rec:[],recT:0,skip:under,tree:false};
  p.strokes++;S.phase='busy';lastShot={pow,club:c.n,spin:fly.spin};S.sfx(c.vz?'whoosh':'tap');S.banner();S.push();
}
function step(dt){
  const f=fly,sp=Math.hypot(f.vx,f.vy);
  f.recT+=dt;if(f.recT>=1/REC_HZ||!f.rec.length){f.recT=0;f.rec.push({x:f.x,y:f.y,z:f.z})}
  if(f.air){
    if(sp>1){const k=f.spin*190*dt/sp,vx=f.vx;f.vx-=f.vy*k;f.vy+=vx*k}
    const w=windVec();f.vx+=w.x*dt;f.vy+=w.y*dt;
    f.x+=f.vx*dt;f.y+=f.vy*dt;f.z+=f.vz*dt;f.vz-=G*dt;
    // A low ball flying into a tree's canopy loses nearly all its speed and drops.
    for(const t of hole.trees){if(f.skip.has(t)||f.z>t.h||Math.hypot(f.x-t.x,f.y-t.y)>t.r)continue;
      f.skip.add(t);f.tree=true;S.sfx('leaves');
      f.vx=-f.vx*rnd(.05,.18)+rnd(-25,25);f.vy=-f.vy*rnd(.05,.18)+rnd(-25,25);f.vz=Math.min(f.vz,0)*.3}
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
      if(d<tr&&d>0){const nx=dx/d,ny=dy/d,dot=f.vx*nx+f.vy*ny;if(dot<0){f.vx=(f.vx-2*dot*nx)*.5;f.vy=(f.vy-2*dot*ny)*.5;f.x=t.x+nx*tr;f.y=t.y+ny*tr;f.tree=true;S.sfx('thud')}}}
    f.x+=f.vx*dt;f.y+=f.vy*dt;
    if(Math.hypot(f.x-hole.cup.x,f.y-hole.cup.y)<7&&ns<120)return holed();
    if(ns<3)return settle();
  }
  const tl=f.trail[f.trail.length-1];if(!tl||Math.hypot(tl.x-f.x,tl.y-f.y)>4)f.trail.push({x:f.x,y:f.y-f.z*.35});if(f.trail.length>90)f.trail.shift();
}
function scoreName(n){if(n===1)return'Hole in one!';const d=n-hole.par;return({'-3':'Albatross!','-2':'Eagle!','-1':'Birdie!','0':'Par','1':'Bogey','2':'Double bogey'})[d]||`+${d}`}
const later=(fn,ms)=>{clearTimeout(pend);pend=setTimeout(()=>{pend=null;fn()},ms)};
function finishShot(msg,delay=1300){fly=null;S.phase='busy';S.toast(msg);S.push();later(S.nextTurn,delay)}
// Strokes reaching the limit end the hole for that player ("picked up") — penalties count too.
function pickUp(p){p.strokes=Math.min(p.strokes,PICKUP);p.holed=true;p.total+=p.strokes;p.card[holeNo-1]=p.strokes}
function penalty(s){
  const p=players.get(fly.id);let m=s==='water'?'Splash! +1':'Out of bounds! +1';
  S.sfx(s==='water'?'splash':'aww');
  if(p){p.strokes++;p.ball={...fly.from};if(p.strokes>=PICKUP){pickUp(p);m+=' · picked up'}}
  finishShot(m);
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
    fly=null;S.phase='busy';S.toast(m);S.push();
    later(()=>{const sec=startReplay(f.rec,p.color);later(()=>{replay=null;S.nextTurn()},sec*1000+700)},1300);
    return;
  }
  finishShot(m);
}
function settle(){const p=players.get(fly.id);let m='';if(p){p.ball={x:fly.x,y:fly.y};
  if(p.strokes>=PICKUP){pickUp(p);m='Picked up'}else{const s=surf(p.ball.x,p.ball.y);m=s==='green'?'On the green':s==='sand'?'In the sand':s==='rough'?'In the rough':'';if(fly.tree)m=m?`Off the tree · ${m.toLowerCase()}`:'Off the tree'}}
  fly=null;S.phase='busy';if(m)S.toast(m);S.push();later(S.nextTurn,m?1100:600)}

/* ---------- rounds and turns ---------- */
const toTee=()=>{for(const p of players.values())p.ball={...hole.tee}};
const stopAll=()=>{fly=null;replay=null;clearTimeout(pend);pend=null};
function newPlayer(p){p.ball={...hole.tee};p.strokes=0;p.total=0;p.card=[];p.club=null;p.holed=S.phase==='done'}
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
function onTurn(id){const p=players.get(id);if(p){p.club=null;p.aim=0}}
function onInput(id,m){
  const p=players.get(id);if(!p||!m)return;
  if(m.kind==='choose'){p.club=CLUB[m.v]?m.v:null;S.banner();S.push();return}
  if(m.kind==='swing')shoot(id,m);
}
// teeOff/newRound/resetRound return true when players are about to build the hole (the shell then waits).
function teeOff(){build=null;order=shuffle([...players.keys()]);if(T.build){startBuild();return true}toTee();return false}
function newRound(){
  stopAll();build=null;
  if(holeNo>=HOLES){card=makeCard();holeNo=1;order=shuffle([...players.keys()]);for(const p of players.values()){p.total=0;p.card=[]}}else holeNo++;
  if(T.build){startBuild();return true}
  hole=makeHole(randomCfg(card[holeNo-1]));
  for(const p of players.values()){p.ball={...hole.tee};p.strokes=0;p.holed=false;p.club=null}
  return false;
}
function resetRound(){if(build){startBuild();return true}stopAll();for(const p of players.values()){if(p.holed&&p.card[holeNo-1]!=null){p.total-=p.card[holeNo-1];p.card[holeNo-1]=null}p.ball={...hole.tee};p.strokes=0;p.holed=false;p.club=null}}
function regenerate(){stopAll();build=null;card=makeCard();holeNo=1;hole=makeHole(randomCfg(card[0]));toTee()}

/* ---------- players build each hole ---------- */
// Before each hole every player gets a role (shuffled rotation, so everyone gets every role):
// Length (par), Wind, Theme, or Hazard (+ where it goes). 20 s to pick; anything not picked is random.
const BUILD_SECS=20,REVEAL_MS=4500;
const WINDS={calm:{t:'Calm',s:'No wind',r:[0,0]},breezy:{t:'Breezy',s:'4–7 mph',r:[4,7]},strong:{t:'Strong',s:'9–13 mph',r:[9,13]},gale:{t:'Gale',s:'15–20 mph',r:[15,20]}};
const HAZ={pond:{t:'Pond',s:'Water by the fairway'},stream:{t:'Stream',s:'A creek across the hole'},bunkers:{t:'Bunkers',s:'Three sand traps'},trees:{t:'Trees',s:'A clump of trees'}};
const ROLES={
  par:{label:'Length',title:'Pick the length',opts:()=>[{v:'3',t:'Par 3',s:'Short'},{v:'4',t:'Par 4',s:'Medium'},{v:'5',t:'Par 5',s:'Long'}]},
  wind:{label:'Wind',title:'Pick the wind',opts:()=>Object.entries(WINDS).map(([v,w])=>({v,t:w.t,s:w.s}))},
  theme:{label:'Theme',title:'Pick the theme',opts:()=>Object.entries(THEMES).map(([v,t])=>({v,t:t.n,s:t.d}))},
  hazard:{label:'Hazard',title:'Add a hazard',opts:()=>Object.entries(HAZ).map(([v,z])=>({v,t:z.t,s:z.s}))}
};
const ZONE_OPTS=Object.entries(ZONES).map(([v,t])=>({v,t}));
let build=null,order=[];
function shuffle(a){a=a.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a}
// Which roles each player gets this hole, by player count.
function assignRoles(){
  const here=[...players.keys()].filter(id=>!players.get(id).away);
  order=order.filter(id=>here.includes(id));for(const id of shuffle(here))if(!order.includes(id))order.push(id);
  const n=order.length,r=n?(holeNo-1)%n:0,rot=order.slice(r).concat(order.slice(0,r)),bigs=['par','wind','theme'];
  let lists;
  if(n===1)lists=[['par','theme','wind','hazard']];
  else if(n===2){const b=(holeNo-1)%3;lists=[[bigs[b],'hazard'],[bigs[(b+1)%3],'hazard']]}
  else if(n===3)lists=[['par'],[holeNo%2?'wind':'theme'],['hazard']];
  else lists=[['par'],['wind'],['theme'],...Array(Math.min(n-3,5)).fill(['hazard'])];
  const roles=new Map();rot.forEach((id,i)=>{const L=lists[i];if(L)roles.set(id,L.map(key=>({key,v:null,zone:null})))});
  return roles;
}
const pending=list=>list.find(r=>r.v==null||(r.key==='hazard'&&r.zone==null));
const allPicked=()=>[...build.roles.values()].every(l=>!pending(l));
function startBuild(){
  stopAll();
  build={stage:'pick',until:Date.now()+BUILD_SECS*1000,roles:assignRoles()};
  for(const p of players.values()){p.strokes=0;p.holed=false;p.club=null}
  S.phase='setup';S.sfx('turn');S.push();
}
function onSetupInput(id,m){
  if(!build||build.stage!=='pick'||!m||m.kind!=='choose'||m.v==null)return;
  const list=build.roles.get(id),r=list&&pending(list);if(!r)return;
  if(r.key==='hazard'&&r.v!=null){if(ZONES[m.v])r.zone=m.v}
  else if(ROLES[r.key].opts().some(o=>o.v===m.v))r.v=m.v;
  else return;
  S.sfx('tap');if(allPicked())build.until=Math.min(build.until,Date.now()+800);S.push();
}
function pickTxt(r){
  if(r.key==='par')return`Par ${r.v}`;
  if(r.key==='wind')return`${WINDS[r.v].t} wind`;
  if(r.key==='theme')return THEMES[r.v].n;
  return`${HAZ[r.v].t} · ${ZONES[r.zone].toLowerCase()}`;
}
function buildTick(){
  const now=Date.now();
  if(build.stage==='pick'&&now>=build.until){
    // Anyone who didn't pick in time gets a random choice.
    for(const list of build.roles.values())for(const r of list){if(r.v==null)r.v=pick(ROLES[r.key].opts()).v;if(r.key==='hazard'&&r.zone==null)r.zone=pick(ZONE_OPTS).v}
    // Roles nobody had this hole are rolled now, so the reveal can announce them as a surprise.
    const have=new Set([...build.roles.values()].flat().map(r=>r.key));build.extra=[];
    if(!have.has('par'))build.extra.push({key:'par',v:pick(['3','4','4','4','5'])});
    if(!have.has('wind'))build.extra.push({key:'wind',v:pick(['calm','breezy','breezy','strong','gale'])});
    if(!have.has('theme'))build.extra.push({key:'theme',v:pick(['classic','classic','forest','narrow','island','links'])});
    build.stage='reveal';build.until=now+REVEAL_MS;S.sfx('jingle');S.push();
  }else if(build.stage==='reveal'&&now>=build.until)finishBuild();
}
function finishBuild(){
  const cfg={par:null,theme:null,wind:null,hazards:[],picks:[]};
  for(const [id,list] of [...build.roles,['',build.extra||[]]]){const p=players.get(id);for(const r of list){
    if(r.key==='par')cfg.par=+r.v;
    else if(r.key==='theme')cfg.theme=r.v;
    else if(r.key==='wind'){const w=WINDS[r.v];cfg.wind={mph:Math.round(rnd(w.r[0],w.r[1])),a:rnd(0,Math.PI*2)}}
    else cfg.hazards.push({type:r.v,zone:r.zone});
    cfg.picks.push({name:p?p.name:'',txt:pickTxt(r)})}}
  cfg.par=cfg.par||4;cfg.theme=cfg.theme||'classic';cfg.wind=cfg.wind||randomWind();
  card[holeNo-1]=cfg.par;hole=makeHole(cfg);build=null;
  for(const p of players.values()){p.ball={...hole.tee};p.strokes=0;p.holed=false;p.club=null}
  S.phase='busy';S.toast(`Par ${hole.par} · ${THEMES[hole.theme].n}`);S.nextTurn();
}
// Big screen while building: the old hole dimmed, a panel listing who's picking what, then the reveal.
function drawBuild(){
  ctx.fillStyle='rgba(8,10,7,.74)';ctx.fillRect(0,0,W,H);
  const rows=[...build.roles];if(build.stage==='reveal'&&build.extra&&build.extra.length)rows.push(['',build.extra]);
  const pw=640,ph=150+rows.length*46,px=(W-pw)/2,py=Math.max(16,(H-ph)/2);
  ctx.fillStyle='rgba(14,17,13,.96)';ctx.strokeStyle='#30372d';ctx.lineWidth=2;ctx.beginPath();ctx.roundRect(px,py,pw,ph,18);ctx.fill();ctx.stroke();
  const reveal=build.stage==='reveal',secs=Math.max(0,Math.ceil((build.until-Date.now())/1000));
  ctx.textAlign='left';ctx.fillStyle='#fff';ctx.font='400 30px Bungee,sans-serif';ctx.fillText(reveal?`Hole ${holeNo}, built by you`:`Build hole ${holeNo}`,px+28,py+52);
  ctx.font='700 16px Barlow,sans-serif';ctx.fillStyle='#a2ab9c';ctx.fillText(reveal?'Here’s what you made…':`Pick on your phones · ${secs}s`,px+28,py+80);
  if(!reveal){const f=clamp((build.until-Date.now())/(BUILD_SECS*1000),0,1);ctx.fillStyle='#2a2f27';ctx.fillRect(px+28,py+96,pw-56,8);ctx.fillStyle='#ff4338';ctx.fillRect(px+28,py+96,(pw-56)*f,8)}
  rows.forEach(([id,list],i)=>{
    const p=id?players.get(id):{name:'🎲 Surprise',color:'#a2ab9c'},y=py+138+i*46;if(!p)return;
    if(id)circle(px+38,y-6,8,p.color);
    ctx.font='800 19px Barlow,sans-serif';ctx.fillStyle='#fff';ctx.textAlign='left';ctx.fillText(p.name,id?px+56:px+28,y);
    if(reveal){
      // The picks replace the role labels; shrink the text if a long combo wouldn't fit.
      const txt=list.map(pickTxt).join('  ·  '),room=pw-200-28;let fs=19;
      do{ctx.font=`800 ${fs}px Barlow,sans-serif`}while(ctx.measureText(txt).width>room&&--fs>11);
      ctx.fillStyle='#ffd23f';ctx.fillText(txt,px+200,y);return}
    ctx.font='700 16px Barlow,sans-serif';ctx.fillStyle='#a2ab9c';ctx.fillText(list.map(r=>ROLES[r.key].label).join(' + '),px+200,y);
    ctx.textAlign='right';
    {const done=!pending(list);ctx.font='800 16px Barlow,sans-serif';ctx.fillStyle=done?'#8fe36b':'#a2ab9c';ctx.fillText(done?'✓ locked in':'picking…',px+pw-28,y)}
  });
}

/* ---------- what screens and phones show ---------- */
// Score relative to par for the holes a player has finished.
function toPar(p){let s=0,par=0;p.card.forEach((v,i)=>{if(v!=null){s+=v;par+=card[i]}});const d=s-par;return d===0?'E':d>0?`+${d}`:`${d}`}
const lieTxt=b=>{const l=surf(b.x,b.y);return LIENAME[l]?` · ${LIENAME[l]}`:''};
function banner(p){
  const c=p.club?CLUB[p.club]:null;
  const lie=surf(p.ball.x,p.ball.y),w=hole.wind,calm=!T.wind||w.mph<2;
  return{title:fly?`${p.name} swings`:replay?'Instant replay':`${p.name} is up`,color:p.color,
    sub:`${c?c.n:S.phase==='turn'?'Picking a club':''} · Stroke ${p.strokes+(S.phase==='turn'?1:0)} · Par ${hole.par}`,
    // Big tiles: the first thing players look at before swinging.
    stats:[{l:'To pin',v:`${yds(p.ball)} yds`},{l:'Lie',v:lie[0].toUpperCase()+lie.slice(1),w:lie==='rough'||lie==='sand'},
      {l:'Wind',v:calm?'Calm':`${w.mph} mph`,arrow:calm?null:w.a}],
    meter:fly&&lastShot?lastShot.pow:0};
}
// Points the big-screen panel should avoid covering (world units): current ball, the pin, where the aim line ends.
function focus(){
  const pts=[{x:hole.cup.x,y:hole.cup.y}],cur=players.get(S.turn);
  if(fly)pts.push({x:fly.x,y:fly.y});
  if(cur){pts.push({...cur.ball});if(cur.club){const a=aimDir(cur),r=maxYds(cur.club,cur.ball)*2*hole.k;pts.push({x:cur.ball.x+Math.cos(a)*r,y:cur.ball.y+Math.sin(a)*r})}}
  return pts;
}
function standings(){return[...players.values()].sort((a,b)=>a.total-b.total)}
function scores(){
  const rows=standings(),final=holeNo>=HOLES;
  let sub=`Par ${hole.par} · ${HOLES-holeNo} hole${HOLES-holeNo===1?'':'s'} to go`;
  if(final&&rows.length){const best=rows[0].total,win=rows.filter(p=>p.total===best).map(p=>p.name);
    sub=win.length>1?`Tie: ${win.join(' & ')} at ${best}`:`${win[0]} wins with ${best} (${toPar(rows[0])})`;if(rows.length===1)sub=`You shot ${best} (${toPar(rows[0])})`}
  return{title:final?'Final scores':`Hole ${holeNo} complete`,sub,next:final?'Play another round':'Next hole',
    cols:['Hole','Total','To par'],rows:rows.map(p=>({name:p.name,color:p.color,vals:[p.holed?p.strokes:'–',p.total,toPar(p)]}))};
}
// Status for one phone (id = null means a phone that isn't in the game yet).
function phoneView(id){
  if(S.phase==='setup'&&build){
    if(build.stage==='reveal')return{t:'Here comes the hole…',s:'Watch the big screen.'};
    const list=id&&build.roles.get(id),secs=Math.max(0,Math.ceil((build.until-Date.now())/1000));
    if(!list)return{t:`Building hole ${holeNo}`,s:'The others are picking. Watch the big screen.'};
    const r=pending(list);
    if(!r)return{t:'Locked in!',s:`Waiting for the others · ${secs}s`};
    const step=list.length>1?` · pick ${list.indexOf(r)+1} of ${list.length}`:'';
    if(r.key==='hazard'&&r.v!=null)return{t:`Build hole ${holeNo}`,s:`${secs}s left${step}`,a:true,chT:`Where does the ${HAZ[r.v].t.toLowerCase()} go?`,ch:ZONE_OPTS};
    return{t:`Build hole ${holeNo}`,s:`${secs}s left${step}`,a:true,chT:ROLES[r.key].title,ch:ROLES[r.key].opts()};
  }
  const ph=S.phase,mine=id&&players.get(id),cur=players.get(S.turn),myTurn=!!id&&S.turn===id&&ph==='turn';
  if(ph==='lobby')return{t:'You’re in!',s:'Waiting to tee off.'};
  if(ph==='done'){
    if(holeNo>=HOLES){const r=standings(),place=mine?r.indexOf(mine)+1:0;
      return{t:place===1?'You win!':'Round complete',s:mine?`${mine.total} strokes (${toPar(mine)}) · ${['','1st','2nd','3rd'][place]||place+'th'} place`:'Check the big screen.'}}
    return{t:'Hole complete',s:mine?`You took ${mine.strokes} · total ${mine.total} (${toPar(mine)})`:'Check the big screen.'};
  }
  if(myTurn){
    // Distance, lie and wind live on the big screen now; the phone keeps room for the swing pad.
    // inst: picking a club switches the phone straight away (it confirms with the host in the background).
    const b=mine.ball,rec=recommend(b);
    const v={t:'Your shot',s:`Stroke ${mine.strokes+1} · Par ${hole.par} · details on the big screen`,a:true,inst:true,
      chT:'Pick a club',ch:CLUBS.map(c=>({v:c.id,t:c.n,sk:SKETCH[c.id],rec:c.id===rec}))};
    if(!mine.club)return{...v,sel:null};
    return{...v,sel:mine.club,selTxt:CLUB[mine.club].n,selSk:SKETCH[mine.club]};
  }
  if(mine&&mine.holed&&!replay)return{t:'You’re in the hole',s:`${mine.strokes} strokes · waiting for the others`};
  if(mine&&cur===mine&&(fly||ph==='busy'))return{t:replay?'Instant replay':'Nice swing!',s:fly?'Ball in the air…':'Watch the big screen.'};
  const who=cur?cur.name:'';
  return{t:replay?'Instant replay':cur?(cur.away?`Waiting for ${who} to come back`:`${who} is up`):'Hang tight',s:fly?'Ball in the air…':'Watch the big screen.'};
}

hole=makeHole(randomCfg(card[0]));  // first hole (built here, after all helpers exist)
return{
  words:{start:'Tee off',reset:'Reset hole',newRound:'Skip hole',resetToast:'Hole reset'},
  layout:'swipe',layoutOpts:()=>({pull:T.pull,acc:T.acc}),
  tunables,setTune:(k,v)=>{if(k in T)T[k]=v},
  W,H,render,update,newPlayer,pickNext,onTurn,onInput,
  teeOff,newRound,resetRound,regenerate,onSetupInput,
  round:()=>`${card.join('')}-${holeNo}`,info:()=>`Hole ${holeNo}/${HOLES}`,hudLabel:()=>build?`Hole ${holeNo}/${HOLES} · building…`:`Hole ${holeNo}/${HOLES} · Par ${hole.par}${hole.theme!=='classic'?' · '+THEMES[hole.theme].n:''}`,
  chip:p=>({text:`${p.strokes}${p.holed?' ✓':''}`,done:p.holed}),
  banner,focus,scores,phoneView,
  _debug:{get hole(){return hole},setHole:h=>{hole=h},make:makeHole,surf,maxYds,clubAt,CLUBS,recommend}
};
};
