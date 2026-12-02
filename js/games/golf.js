/* Golf — game 1.
   Everything golf-specific lives here: the course (fairway, rough, sand, water, out-of-bounds, trees),
   drawing it, ball physics, wind, clubs, 9-hole rounds, replays, who plays next, and the words
   shown on the big screen and on phones. The party shell (js/party.js) runs it.

   A game module is a function that receives the shell (S) and returns:
     words         labels for the shell's buttons/messages
     layout        which phone controls to show ('swipe' = choices + aim buttons + swipe pad)
     layoutOpts()  settings for that control (swipe: flick speed for full power)
     tunables      sliders for the host menu: [{key,label,min,max,step,def,fmt}]; setTune(key,v)
     W, H          size of the game world in canvas units
     render(ctx)   draw the world (canvas is already scaled to W×H)
     update(dt)    advance the simulation
     newPlayer(p)  set up game fields on a newly joined player
     teeOff / newRound / resetRound / regenerate   round control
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
  {key:'full',label:'Swipe speed for full power',min:1,max:3.5,step:.1,def:2.2,fmt:v=>v<1.8?`${v.toFixed(1)} (easy)`:v>2.6?`${v.toFixed(1)} (hard)`:v.toFixed(1)},
  {key:'dist',label:'Shot distance',min:.7,max:1.3,step:.05,def:1,fmt:v=>`${Math.round(v*100)}%`},
  {key:'putt',label:'Putt strength',min:.6,max:1.4,step:.05,def:1,fmt:v=>`${Math.round(v*100)}%`},
  {key:'curve',label:'Curve from bent swipes',min:0,max:2,step:.1,def:1,fmt:v=>`${Math.round(v*100)}%`},
  {key:'wind',label:'Wind strength',min:0,max:2,step:.1,def:1,fmt:v=>v===0?'off':`${Math.round(v*100)}%`}
];
const T={};for(const t of tunables)T[t.key]=t.def;
const players=S.players;
let card=makeCard(),holeNo=1,hole=null,fly=null,lastShot=null,replay=null,pend=null,ctx=null;

/* ---------- course ---------- */
// A 9-hole card: two par 3s, five par 4s, two par 5s, shuffled (par 36).
function makeCard(){const c=[3,3,4,4,4,4,4,5,5];for(let i=c.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[c[i],c[j]]=[c[j],c[i]]}return c}
const norm=(x,y)=>{const l=Math.hypot(x,y)||1;return{x:x/l,y:y/l}};
// Par 3: tee moved up the map. Par 5: same map, but every full shot carries shorter (k), so it plays longer;
// the whole hole is drawn "zoomed out" (fairway, green, rough, bunkers shrink) so a yard means the same everywhere.
// Layout, like console golf games: fairway → a band of rough → dark out-of-bounds everywhere else.
const ROUGH=70;   // width of the rough band beside the fairway (world units, ×k)
function makeHole(par){
  const k=par===5?.66:1;
  const cup={x:rnd(850,915),y:rnd(110,450)};
  let tee,pts;
  if(par===3){tee={x:rnd(400,480),y:rnd(150,410)};pts=[tee,{x:(tee.x+cup.x)/2,y:clamp((tee.y+cup.y)/2+rnd(-50,50),130,430)},cup]}
  else{tee={x:70,y:rnd(130,430)};pts=[tee,{x:340,y:rnd(130,430)},{x:620,y:rnd(130,430)},cup]}
  // Par 5 keeps a wider fairway and full-width rough than strict zooming would give, so long holes stay fair.
  const fw=110*(par===5?.82:1),gr=72*k,rough=ROUGH;
  // Water sits on or beside the fairway (a carry or a side hazard), never off in the out-of-bounds.
  const wSeg=par===3?0:1,A=pts[wSeg],B=pts[wSeg+1],wt=par===3?rnd(.35,.6):rnd(.2,.8),nv=norm(-(B.y-A.y),B.x-A.x),wo=rnd(-1,1)*(fw/2+rough*.4);
  const wx=A.x+(B.x-A.x)*wt+nv.x*wo,wy=A.y+(B.y-A.y)*wt+nv.y*wo;
  const water=par===3?blob(wx,wy,rnd(50,68),rnd(36,50),[.14,.12,.05]):blob(wx,wy,rnd(62,84)*k,rnd(42,58)*k,[.14,.12,.05]);
  const bunker=(x,y)=>{const r=rnd(22,30)*k;return blob(x,y,r*1.4,r*.85,[.22,.1,.04])};
  // Hazards must not overlap: a new bunker tries up to 12 spots until it's clear of the water and other bunkers.
  const sand=[],clear=b=>[water,...sand].every(o=>Math.hypot(o.x-b.x,o.y-b.y)>blobR(o)+blobR(b)+12);
  const place=spot=>{for(let i=0;i<12;i++){const q=spot(),b=bunker(q.x,q.y);if(clear(b)){sand.push(b);return}}};
  const a0=rnd(0,6.28),gd=gr+24*k;
  for(let i=0;i<2;i++)place(()=>{const a=a0+i*rnd(1.6,2.6)+rnd(-.6,.6);return{x:cup.x+Math.cos(a)*gd,y:clamp(cup.y+Math.sin(a)*gd,30,530)}});
  const side=(P,off)=>()=>{const n=norm(-(P[1].y-P[0].y),P[1].x-P[0].x),sd=Math.random()<.5?-1:1,t=rnd(.45,.9);return{x:P[0].x+(P[1].x-P[0].x)*t+n.x*off*sd,y:P[0].y+(P[1].y-P[0].y)*t+n.y*off*sd}};
  if(par!==3)place(side([pts[1],pts[2]],fw/2+8*k));
  if(par===5)place(side([pts[0],pts[1]],fw/2+8*k));
  // Wind: 0–15 mph, any direction; calm-ish more often than not.
  const mph=Math.round(Math.pow(Math.random(),1.4)*15),wa=rnd(0,Math.PI*2);
  const h={par,k,tee,cup,pts,water,sand,trees:[],fw,gr,rough,wind:{mph,a:wa},art:null};
  placeTrees(h);
  return h;
}
// Is a point inside the playable area (fairway + rough band, green surround, tee)?
function inPlay(h,x,y){
  const P=h.pts;for(let i=0;i<P.length-1;i++)if(segDist({x,y},P[i],P[i+1])<h.fw/2+h.rough)return true;
  return Math.hypot(x-h.cup.x,y-h.cup.y)<h.gr+h.rough*.8;
}
// Trees: a few in the rough along the fairway (in play), plus a dark forest out of bounds (scenery that also blocks).
function placeTrees(h){
  const P=h.pts,want=h.par===3?rnd(3,5)|0:rnd(5,8)|0,out=h.trees,k=h.k;
  const fits=(x,y,r,gap)=>{
    if(x<-10||y<-10||x>W+10||y>H+10)return false;
    for(let j=0;j<P.length-1;j++)if(segDist({x,y},P[j],P[j+1])<h.fw/2+4)return false;
    if(Math.hypot(x-h.cup.x,y-h.cup.y)<h.gr+40*k||Math.hypot(x-h.tee.x,y-h.tee.y)<110*k)return false;
    for(const b of [h.water,...h.sand])if(Math.hypot(x-b.x,y-b.y)<r+90&&(inBlob(b,x,y)||b.pts.some(q=>Math.hypot(q.x-x,q.y-y)<r+6)))return false;
    return out.every(t=>Math.hypot(t.x-x,t.y-y)>t.r+r+gap);
  };
  const add=(x,y,r,gap,dark)=>{if(fits(x,y,r,gap)){out.push({x,y,r,h:55,s:rnd(0,6.28),dark});return true}return false};
  const along=off=>{const j=Math.floor(rnd(0,P.length-1)),t=rnd(.1,.9),A=P[j],B=P[j+1],nv=norm(-(B.y-A.y),B.x-A.x),sd=Math.random()<.5?-1:1;return{x:A.x+(B.x-A.x)*t+nv.x*off*sd,y:A.y+(B.y-A.y)*t+nv.y*off*sd}};
  let inPlayN=0;for(let n=0;n<300&&inPlayN<want;n++){const r=rnd(20,28)*k,q=along(h.fw/2+rnd(14,h.rough-r*.6));if(add(q.x,q.y,r,26,false))inPlayN++}
  for(let n=0;n<500&&out.length<inPlayN+34;n++){const r=rnd(22,32)*k,q=Math.random()<.6?along(h.fw/2+h.rough+rnd(r+6,190)):{x:rnd(0,W),y:rnd(0,H)};
    if(!inPlay(h,q.x,q.y)&&!inPlay(h,q.x+r*.7,q.y)&&!inPlay(h,q.x-r*.7,q.y)&&!inPlay(h,q.x,q.y+r*.7)&&!inPlay(h,q.x,q.y-r*.7))add(q.x,q.y,r,4,true)}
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
  if(inBlob(hole.water,x,y))return'water';
  for(const s of hole.sand)if(inBlob(s,x,y))return'sand';
  if(Math.hypot(x-hole.cup.x,y-hole.cup.y)<hole.gr)return'green';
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
  // rough everywhere, mowing stripes
  ctx.fillStyle='#3c7a33';ctx.fillRect(0,0,W,H);
  ctx.fillStyle='rgba(255,255,255,.04)';for(let x=0;x<W;x+=80)ctx.fillRect(x,0,40,H);
  // out-of-bounds layer: dark, with the playable band cut out of it (soft edge first, then the band)
  const [oc,o]=mk();o.fillStyle='#173318';o.fillRect(0,0,W,H);o.fillStyle='rgba(0,0,0,.18)';for(let x=-H;x<W;x+=14){o.beginPath();o.moveTo(x,0);o.lineTo(x+H,H);o.lineTo(x+H+6,H);o.lineTo(x+6,0);o.fill()}
  o.globalCompositeOperation='destination-out';o.strokeStyle=o.fillStyle='rgba(0,0,0,.5)';bandPath(o,h,6);o.strokeStyle=o.fillStyle='#000';bandPath(o,h,0);
  ctx.drawImage(oc,0,0,W,H);
  const P=h.pts;ctx.lineCap=ctx.lineJoin='round';
  const path=()=>{ctx.beginPath();ctx.moveTo(P[0].x,P[0].y);for(let i=1;i<P.length;i++)ctx.lineTo(P[i].x,P[i].y)};
  path();ctx.strokeStyle='#4f9a3e';ctx.lineWidth=h.fw+10*h.k;ctx.stroke();
  path();ctx.strokeStyle='#62b24c';ctx.lineWidth=h.fw;ctx.stroke();
  path();ctx.strokeStyle='rgba(255,255,255,.06)';ctx.lineWidth=h.fw*.45;ctx.stroke();
  const c=h.cup;circle(c.x,c.y,h.gr+7*h.k,'#57a645');circle(c.x,c.y,h.gr,'#80cf60');circle(c.x,c.y,h.gr*.6,'rgba(255,255,255,.05)');
  for(const s of h.sand){
    blobPath(s,1.12);ctx.fillStyle='#4a9439';ctx.fill();
    blobPath(s,1,0,2.5);ctx.fillStyle='#b59c62';ctx.fill();
    blobPath(s);ctx.fillStyle='#ead79f';ctx.fill();ctx.strokeStyle='#c8b077';ctx.lineWidth=2;ctx.stroke();
    blobPath(s,.55,-4,-3);ctx.fillStyle='rgba(255,255,255,.2)';ctx.fill()}
  const w=h.water;
  blobPath(w,1.07);ctx.fillStyle='#3b7d33';ctx.fill();
  blobPath(w);ctx.fillStyle='#2f8fd2';ctx.fill();
  blobPath(w,.72,3,4);ctx.fillStyle='#1b6fae';ctx.fill();
  blobPath(w,.3,-14,-10);ctx.fillStyle='rgba(255,255,255,.16)';ctx.fill();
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
  drawWind();
}
function update(dt){
  // Four small physics steps per frame keeps fast balls from skipping over the cup.
  if(fly)for(let i=0;i<4&&fly;i++)step(dt/4);
  if(replay)replay.t+=dt*replay.speed;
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
  const pow=clamp(+sw.p||0,.03,1),a=aimDir(p)+clamp(+sw.a||0,-.8,.8)*.35;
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
function newRound(){
  stopAll();
  if(holeNo>=HOLES){card=makeCard();holeNo=1;for(const p of players.values()){p.total=0;p.card=[]}}else holeNo++;
  hole=makeHole(card[holeNo-1]);
  for(const p of players.values()){p.ball={...hole.tee};p.strokes=0;p.holed=false;p.club=null}
}
function resetRound(){stopAll();for(const p of players.values()){if(p.holed&&p.card[holeNo-1]!=null){p.total-=p.card[holeNo-1];p.card[holeNo-1]=null}p.ball={...hole.tee};p.strokes=0;p.holed=false;p.club=null}}
function regenerate(){stopAll();card=makeCard();holeNo=1;hole=makeHole(card[0]);toTee()}

/* ---------- what screens and phones show ---------- */
// Score relative to par for the holes a player has finished.
function toPar(p){let s=0,par=0;p.card.forEach((v,i)=>{if(v!=null){s+=v;par+=card[i]}});const d=s-par;return d===0?'E':d>0?`+${d}`:`${d}`}
const lieTxt=b=>{const l=surf(b.x,b.y);return LIENAME[l]?` · ${LIENAME[l]}`:''};
function banner(p){
  const c=p.club?CLUB[p.club]:null;
  return{title:fly?`${p.name} swings`:replay?'Instant replay':c?`${p.name} · ${c.n}`:`${p.name} is up`,color:p.color,
    sub:`${c?`max ${maxYds(p.club,p.ball)} yds · `:S.phase==='turn'?'picking a club · ':''}pin ${yds(p.ball)} yds${lieTxt(p.ball)} · ${windTxt()} · stroke ${p.strokes+(S.phase==='turn'?1:0)}`,
    meter:fly&&lastShot?lastShot.pow:0};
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
  const ph=S.phase,mine=id&&players.get(id),cur=players.get(S.turn),myTurn=!!id&&S.turn===id&&ph==='turn';
  if(ph==='lobby')return{t:'You’re in!',s:'Waiting to tee off.'};
  if(ph==='done'){
    if(holeNo>=HOLES){const r=standings(),place=mine?r.indexOf(mine)+1:0;
      return{t:place===1?'You win!':'Round complete',s:mine?`${mine.total} strokes (${toPar(mine)}) · ${['','1st','2nd','3rd'][place]||place+'th'} place`:'Check the big screen.'}}
    return{t:'Hole complete',s:mine?`You took ${mine.strokes} · total ${mine.total} (${toPar(mine)})`:'Check the big screen.'};
  }
  if(myTurn){
    const b=mine.ball,d=yds(b),lie=surf(b.x,b.y),w=hole.wind,calm=!T.wind||w.mph<2;
    const v={t:'Your shot',s:`Stroke ${mine.strokes+1} · Par ${hole.par}`,a:true,
      stats:[{l:'To pin',v:`${d} yds`},{l:'Lie',v:lie[0].toUpperCase()+lie.slice(1),w:lie==='rough'||lie==='sand'},{l:'Wind',v:calm?'Calm':`${w.mph} mph ${ARROWS[Math.round(w.a/(Math.PI/4))%8]}`}]};
    if(!mine.club){const rec=recommend(b);return{...v,sel:null,chT:'Pick a club',ch:CLUBS.map(c=>({v:c.id,t:c.n,sk:SKETCH[c.id],rec:c.id===rec}))}}
    const mx=maxYds(mine.club,b);
    return{...v,sel:mine.club,selTxt:CLUB[mine.club].n,selSk:SKETCH[mine.club],pin:Math.round(d/mx*100)};
  }
  if(mine&&mine.holed&&!replay)return{t:'You’re in the hole',s:`${mine.strokes} strokes · waiting for the others`};
  if(mine&&cur===mine&&(fly||ph==='busy'))return{t:replay?'Instant replay':'Nice swing!',s:fly?'Ball in the air…':'Watch the big screen.'};
  const who=cur?cur.name:'';
  return{t:replay?'Instant replay':cur?(cur.away?`Waiting for ${who} to come back`:`${who} is up`):'Hang tight',s:fly?'Ball in the air…':'Watch the big screen.'};
}

hole=makeHole(card[0]);  // first hole (built here, after all helpers exist)
return{
  words:{start:'Tee off',reset:'Reset hole',newRound:'Skip hole',resetToast:'Hole reset'},
  layout:'swipe',layoutOpts:()=>({full:T.full}),
  tunables,setTune:(k,v)=>{if(k in T)T[k]=v},
  W,H,render,update,newPlayer,pickNext,onTurn,onInput,
  teeOff:toTee,newRound,resetRound,regenerate,
  round:()=>`${card.join('')}-${holeNo}`,info:()=>`Hole ${holeNo}/${HOLES}`,hudLabel:()=>`Hole ${holeNo}/${HOLES} · Par ${hole.par}`,
  chip:p=>({text:`${p.strokes}${p.holed?' ✓':''}`,done:p.holed}),
  banner,scores,phoneView,
  _debug:{get hole(){return hole},surf,maxYds,clubAt,CLUBS,recommend}
};
};
