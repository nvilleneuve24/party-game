/* Tanks — game 2. Side-view artillery on ground that gets blown away.
   EVERYONE AIMS AT ONCE: each volley has a timer; players drag back on their phone's slingshot pad to aim
   (direction = angle, length = power), can drive a little, and tap Ready. When everyone's ready (or time's up)
   all shells fly together. Last tank standing wins the round; a match is several rounds, most round wins takes it.

   Same module interface as golf (see js/games/golf.js), plus:
     simultaneous turns: the game calls S.allTurn() to open a volley (shell phase 'all': anyone may send input)
                         and S.nextTurn() when a round is over (pickNext() is always null → scoreboard).
     onCtl(id,c)  the player's live controller state from the 'sling' layout: {a angle°, p power 0–1, d drive −1/0/1,
                  ok = volley number they're ready for, s = which aim reset (seq) the phone is answering}.
     bannerAll()  the big-screen bottom bar while nobody in particular is up. */
window.Games=window.Games||{};
Games.tanks=function(S){
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const rnd=(a,b)=>a+Math.random()*(b-a);
const shuffle=a=>{for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a};
// World (canvas units, y grows downward). Gravity, top shell speed at 100% power.
// A 100% shot at 45° on flat ground travels about 1300 units (a bit more than the world is wide) and takes ~3 s.
const W=1280,H=640,G=250,VMAX=570;
const BED=H-6;         // the ground can be dug down to here, never through the bottom
const HIT_R=17;        // a shell this close to a tank's middle hits it
const DRIVE_SPEED=45;  // units per second while a Drive button is held
const tunables=[
  {key:'rounds',label:'Rounds',desc:'Win the most rounds to win the match.',min:1,max:7,step:1,def:3,menu:false,fmt:v=>`${v}`,su:{type:'choice',opts:[[3,'3'],[5,'5'],[7,'7']]}},
  {key:'time',label:'Time to aim',desc:'Each volley fires when everyone’s ready, or when this runs out.',min:10,max:60,step:5,def:20,fmt:v=>`${v} s`,su:{type:'choice',opts:[[15,'15 s'],[20,'20 s'],[30,'30 s'],[45,'45 s']]}},
  {key:'wind',label:'Wind strength',min:0,max:2,step:.1,def:1,fmt:v=>v===0?'off':`${Math.round(v*100)}%`,su:{type:'choice',opts:[[0,'Calm'],[1,'Normal'],[1.6,'Wild']]}},
  {key:'fuel',label:'Driving per volley',desc:'How far your tank can drive before each shot.',min:0,max:200,step:10,def:70,fmt:v=>v?`${v}`:'off',su:{type:'choice',opts:[[0,'Off'],[70,'Short'],[140,'Long']]}},
  {key:'speed',label:'Shot speed',min:.7,max:1.3,step:.05,def:1,fmt:v=>`${Math.round(v*100)}%`},
  {key:'blast',label:'Blast size',min:20,max:70,step:5,def:40,fmt:v=>`${v}`},
  {key:'dmg',label:'Damage',min:.5,max:2,step:.1,def:1,fmt:v=>`${Math.round(v*100)}%`},
];
const SETUP=['rounds','time','wind','fuel'];
const T={};for(const t of tunables)T[t.key]=t.def;
const players=S.players;

// state: 'lobby' | 'intro' (tanks drop in) | 'aim' (timer running) | 'fly' (volley in the air) | 'over' (round won) | 'done'
let state='lobby',roundNo=1,volley=0,aimLeft=0,lastSec=-1,wind=0,stateT=0,readyHold=0;
let ground=null,art=null,artDirty=true,bg=null;
let shells=[],fx=[],nums=[],shake=0,result=null,clock=0,lobbySig='';
let ctx=null;

/* ---------- terrain ---------- */
// Ground height (top surface y) for every whole x. Rolling hills from a few overlapping waves, sometimes a big
// mountain or valley in the middle so the arcs matter.
function makeGround(){
  const g=new Float32Array(W+1),waves=[];
  for(let i=0;i<4;i++)waves.push({a:rnd(14,60)/(i*.7+1),f:rnd(.6,1.4)*(i+1),p:rnd(0,7)});
  const style=Math.random(),base=H*rnd(.6,.7);
  for(let x=0;x<=W;x++){
    let y=base;for(const w of waves)y+=Math.sin(x/W*Math.PI*2*w.f+w.p)*w.a;
    const m=Math.exp(-Math.pow((x-W/2)/(W*.16),2));
    if(style<.35)y-=m*H*.28;          // mountain in the middle
    else if(style<.55)y+=m*H*.14;     // valley in the middle
    g[x]=clamp(y,H*.25,H*.9);
  }
  return g;
}
const gAt=x=>{if(x<=0)return ground[0];if(x>=W)return ground[W];const i=Math.floor(x),f=x-i;return ground[i]*(1-f)+ground[i+1]*f};
// Blow a round hole in the ground. Dirt above the hole falls in, so each column just gets shorter by however much
// of the circle was underground there.
function crater(cx,cy,r){
  for(let x=Math.max(0,Math.ceil(cx-r));x<=Math.min(W,Math.floor(cx+r));x++){
    const dy=Math.sqrt(r*r-(x-cx)*(x-cx)),top=cy-dy,bot=cy+dy,g=ground[x];
    const gone=Math.max(0,Math.min(H,bot)-Math.max(g,top));
    if(gone>0)ground[x]=Math.min(BED,g+gone);
  }
  artDirty=true;
}
// Even out a patch so a tank sits flat-ish where it starts.
function flatten(cx,r){
  const x0=Math.max(0,Math.round(cx-r)),x1=Math.min(W,Math.round(cx+r));let s=0;for(let x=x0;x<=x1;x++)s+=ground[x];const avg=s/(x1-x0+1);
  for(let x=Math.max(0,x0-20);x<=Math.min(W,x1+20);x++){const k=x<x0?(x-(x0-20))/20:x>x1?((x1+20)-x)/20:1;ground[x]=ground[x]*(1-k)+avg*k}
  artDirty=true;
}
// The ground is painted into its own picture and only repainted after a crater.
function paintGround(){
  if(!art){art=document.createElement('canvas');art.width=W;art.height=H}
  const g=art.getContext('2d');g.clearRect(0,0,W,H);
  g.beginPath();g.moveTo(0,H);for(let x=0;x<=W;x+=2)g.lineTo(x,ground[x]);g.lineTo(W,ground[W]);g.lineTo(W,H);g.closePath();
  const gr=g.createLinearGradient(0,H*.25,0,H);gr.addColorStop(0,'#8a5a32');gr.addColorStop(.5,'#5e3b20');gr.addColorStop(1,'#2d1c10');g.fillStyle=gr;g.fill();
  // grass edge
  g.beginPath();for(let x=0;x<=W;x+=2)x?g.lineTo(x,ground[x]):g.moveTo(x,ground[x]);
  g.strokeStyle='#6dbb45';g.lineWidth=5;g.lineJoin='round';g.stroke();
  g.strokeStyle='rgba(255,255,255,.18)';g.lineWidth=1.5;g.stroke();
  artDirty=false;
}
// Distant hills and stars behind everything (made once per round).
function makeBackdrop(){
  const hills=[];for(let k=0;k<2;k++){const pts=[],a=rnd(20,50),f=rnd(1,2.5),p=rnd(0,7),b=H*(.42+k*.1);
    for(let x=-400;x<=W+400;x+=20)pts.push([x,b+Math.sin(x/W*Math.PI*2*f+p)*a+Math.sin(x/W*Math.PI*7+p*2)*a*.3]);hills.push(pts)}
  const stars=[];for(let i=0;i<70;i++)stars.push([rnd(-400,W+400),rnd(-200,H*.45),rnd(.5,1.6)]);
  return{hills,stars};
}

/* ---------- tanks ---------- */
const tk=p=>p.tk;
function newPlayer(p){
  p.tk={x:W/2,y:0,vy:0,falling:false,fallFrom:0,hp:100,alive:false,ang:45,pow:.6,seq:1,fuel:0,drive:0,ready:false,
    shotAt:0,wins:p.tk?p.tk.wins:0,dmg:0,kos:0,inRound:false};
  if(state==='lobby')placeAll();
}
// Spread the tanks evenly across the map in a random order.
function placeAll(){
  const list=shuffle([...players.values()].filter(p=>p.tk)),n=list.length,gap=(W-160)/Math.max(1,n);
  list.forEach((p,i)=>{const t=tk(p),x=clamp(80+gap*(i+.5)+rnd(-.22,.22)*gap,40,W-40);t.x=x;flatten(x,18);
    t.y=gAt(x);t.ang=x<W/2?rnd(45,65):rnd(115,135);t.pow=.6;t.seq++});
  lobbySig=[...players.keys()].join();
}
const tilt=t=>Math.atan2(gAt(t.x+12)-gAt(t.x-12),24);
// Where the barrel turns (world): above the tank's middle, following the slope it sits on.
function pivot(t){const a=tilt(t);return{x:t.x+Math.sin(a)*12,y:t.y-Math.cos(a)*12}}
const rad=deg=>deg*Math.PI/180;
const centre=t=>({x:t.x,y:t.y-8});
function aliveIds(){return[...players].filter(([,p])=>p.tk.alive).map(([id])=>id)}
function inRoundIds(){return[...players].filter(([,p])=>p.tk.inRound).map(([id])=>id)}

/* ---------- rounds and volleys ---------- */
function startRound(){
  ground=makeGround();bg=makeBackdrop();artDirty=true;shells=[];fx=[];nums=[];result=null;volley=0;
  placeAll();
  for(const p of players.values()){const t=tk(p);t.hp=100;t.alive=true;t.inRound=true;t.falling=true;t.vy=0;t.fallFrom=-9999;t.y=-60-Math.random()*120;t.ready=false;t.drive=0}
  state='intro';stateT=2.2;S.phase='busy';S.toast(`Round ${roundNo}`,T.rounds>1?`of ${T.rounds}`:'');S.sfx('turn');S.banner();S.push();
}
function startAim(){
  volley++;state='aim';aimLeft=T.time;lastSec=-1;readyHold=0;
  // Wind changes every volley: mostly light, sometimes strong.
  const m=Math.pow(Math.random(),1.3)*10*T.wind;wind=Math.round((Math.random()<.5?-1:1)*m);
  for(const p of players.values()){const t=tk(p);t.ready=false;t.drive=0;t.fuel=T.fuel}
  S.allTurn();
}
function fire(){
  state='fly';S.phase='busy';stateT=0;shells=[];
  // Everyone who's here fires; tanks of away players sit this one out. Launches are a beat apart so you can follow them.
  const shooters=shuffle([...players].filter(([,p])=>p.tk.alive&&!p.away));
  shooters.forEach(([id,p],i)=>{const t=tk(p),a=rad(t.ang),pv=pivot(t),v=VMAX*T.speed*clamp(t.pow,.05,1);t.drive=0;
    shells.push({id,color:p.color,x:pv.x+Math.cos(a)*20,y:pv.y-Math.sin(a)*20,vx:Math.cos(a)*v,vy:-Math.sin(a)*v,delay:i*.18,age:0,trail:[],live:true})});
  if(!shooters.length)stateT=.5;
  S.banner();S.push();
}
// The volley is over when every shell has landed and no tank is still falling.
function settled(){return!shells.some(s=>s.live)&&![...players.values()].some(p=>p.tk.falling)}
function endVolley(){
  const alive=aliveIds();
  if(alive.length<=1&&inRoundIds().length>1||alive.length===0){
    const w=alive.length===1?players.get(alive[0]):null;
    if(w)w.tk.wins++;
    result={winner:w?w.name:null,color:w?w.color:'#fff'};state='over';stateT=2.6;
    S.toast(w?`${w.name} wins the round!`:'Nobody survived!',w?'':'No winner this round');S.sfx(w?'jingle':'aww');S.banner();S.push();
    return;
  }
  startAim();
}
function matchOver(){
  if(roundNo>=T.rounds)return true;
  // Stop early once nobody can catch the leader.
  const w=[...players.values()].map(p=>p.tk.wins).sort((a,b)=>b-a);return w.length>1&&w[0]>w[1]+(T.rounds-roundNo);
}

/* ---------- simulation ---------- */
function explode(s,x,y){
  s.live=false;const R=T.blast;crater(x,y,R);shake=Math.min(14,shake+6+R/10);
  fx.push({k:'boom',x,y,r:R,t:0,c:s.color});
  for(let i=0;i<14;i++){const a=rnd(Math.PI*1.05,Math.PI*1.95),v=rnd(80,260);fx.push({k:'dirt',x,y,vx:Math.cos(a)*v,vy:Math.sin(a)*v,t:0,life:rnd(.6,1.1)})}
  S.sfx('boom');
  const shooter=players.get(s.id);
  for(const [id,p] of players){const t=tk(p);if(!t.alive)continue;
    const c=centre(t),d=Math.hypot(c.x-x,c.y-y);if(d>R+12)continue;
    const dmg=Math.round(55*T.dmg*clamp(1-Math.max(0,d-6)/(R+12),0,1));if(dmg<=0)continue;
    hurt(id,p,dmg,s.id,shooter);
  }
}
function hurt(id,p,dmg,byId,by){
  const t=tk(p);t.hp=Math.max(0,t.hp-dmg);nums.push({x:t.x,y:t.y-40,v:`-${dmg}`,c:'#ff6b5c',t:0});
  if(by&&byId!==id)by.tk.dmg+=dmg;
  if(t.hp<=0&&t.alive){t.alive=false;fx.push({k:'boom',x:t.x,y:t.y-8,r:30,t:0,c:'#ffd23f'});
    nums.push({x:t.x,y:t.y-62,v:'K.O.',c:'#ffd23f',t:-.2,big:true});
    if(by&&byId!==id)by.tk.kos++;
    S.toast(by&&byId!==id?`${by.name} knocks out ${p.name}!`:`${p.name} is out!`);S.sfx('boom')}
  S.banner();
}
function update(dt){
  clock+=dt;if(!ground)return;
  if(state==='lobby'&&[...players.keys()].join()!==lobbySig)placeAll();
  // Tanks drop onto the ground when it's dug out from under them (falling far hurts).
  for(const [id,p] of players){const t=tk(p);const g=gAt(t.x);
    if(t.y<g-.5&&(t.alive||state!=='lobby')){if(!t.falling){t.falling=true;t.fallFrom=t.y;t.vy=0}t.vy+=G*1.4*dt;t.y=Math.min(g,t.y+t.vy*dt)}
    if(t.falling&&t.y>=g-.5){t.y=g;t.falling=false;const fall=t.fallFrom>-999?t.y-t.fallFrom:0;t.vy=0;
      if(t.alive&&fall>35&&state!=='intro'){hurt(id,p,Math.min(30,Math.round((fall-35)*.3)),null,null);S.sfx('thud')}}
    else if(!t.falling)t.y=g;
  }
  if(state==='intro'){stateT-=dt;if(stateT<=0&&![...players.values()].some(p=>p.tk.falling))startAim()}
  else if(state==='aim'){
    aimLeft-=dt;
    // driving
    for(const p of players.values()){const t=tk(p);if(!t.alive||!t.drive||t.fuel<=0||t.falling)continue;
      const step=Math.min(t.fuel,DRIVE_SPEED*dt),nx=clamp(t.x+t.drive*step,20,W-20);
      if(gAt(t.x)-gAt(nx)>step*1.6)continue;   // too steep to climb (y grows downward, so this is the rise)
      t.fuel-=Math.abs(nx-t.x);t.x=nx}
    const sec=Math.max(0,Math.ceil(aimLeft));if(sec!==lastSec){lastSec=sec;if(sec<=3&&sec>0)S.sfx('tap');S.banner();S.push()}
    const here=[...players.values()].filter(p=>p.tk.alive&&!p.away),allReady=here.length&&here.every(p=>p.tk.ready);
    readyHold=allReady?readyHold+dt:0;
    if(aimLeft<=0||readyHold>.7)fire();
  }
  else if(state==='fly'){
    stateT+=dt;const n=4,h=dt/n,ax=wind*5;
    for(const s of shells){if(!s.live)continue;
      if(s.delay>0){s.delay-=dt;if(s.delay<=0)S.sfx('fire');continue}
      for(let k=0;k<n&&s.live;k++){
        s.age+=h;s.vx+=ax*h;s.vy+=G*h;s.x+=s.vx*h;s.y+=s.vy*h;
        if(s.x<-60||s.x>W+60||s.y>H+20){s.live=false;break}
        if(s.x>=0&&s.x<=W&&s.y>=gAt(s.x)){explode(s,s.x,gAt(s.x));break}
        for(const [id,p] of players){const t=tk(p);if(!t.alive||(id===s.id&&s.age<.35))continue;const c=centre(t);
          if(Math.hypot(c.x-s.x,c.y-s.y)<HIT_R){explode(s,s.x,s.y);break}}
      }
      s.trail.push([s.x,s.y]);if(s.trail.length>40)s.trail.shift();
    }
    if(settled()&&!fx.some(f=>f.k==='boom'&&f.t<.5)){state='settle';stateT=.9}
  }
  else if(state==='settle'){stateT-=dt;if(stateT<=0&&settled())endVolley()}
  else if(state==='over'){stateT-=dt;if(stateT<=0){state='done';S.nextTurn()}}
  // effects
  for(const f of fx){f.t+=dt;if(f.k==='dirt'){f.vy+=G*1.2*dt;f.x+=f.vx*dt;f.y+=f.vy*dt}}
  fx=fx.filter(f=>f.k==='boom'?f.t<.9:f.t<f.life);
  for(const m of nums)m.t+=dt;nums=nums.filter(m=>m.t<1.6);
  shake=Math.max(0,shake-dt*30);
}

/* ---------- drawing ---------- */
function render(c){
  ctx=c;if(!ground)return;if(artDirty)paintGround();
  ctx.save();if(shake>0)ctx.translate(rnd(-shake,shake)*.5,rnd(-shake,shake)*.5);
  // sky (drawn well past the world edges so any screen shape is filled)
  const sk=ctx.createLinearGradient(0,-300,0,H);sk.addColorStop(0,'#0b1024');sk.addColorStop(.55,'#2a2550');sk.addColorStop(1,'#6b3f55');
  ctx.fillStyle=sk;ctx.fillRect(-2000,-2000,W+4000,H+2000);
  for(const [x,y,r] of bg.stars){ctx.globalAlpha=.4+.3*Math.sin(clock*1.5+x);ctx.fillStyle='#fff';ctx.fillRect(x,y,r,r)}ctx.globalAlpha=1;
  bg.hills.forEach((pts,i)=>{ctx.beginPath();ctx.moveTo(-2000,H);for(const [x,y] of pts)ctx.lineTo(x,y);ctx.lineTo(W+2000,pts[pts.length-1][1]);ctx.lineTo(W+2000,H);ctx.closePath();ctx.fillStyle=i?'#2c2340':'#3a2c4a';ctx.fill()});
  // ground beyond the edges continues the edge height
  ctx.fillStyle='#4a2f1a';ctx.fillRect(-2000,ground[0],2000,H*2);ctx.fillRect(W,ground[W],2000,H*2);ctx.fillStyle='#2d1c10';ctx.fillRect(-2000,H,W+4000,2000);
  ctx.drawImage(art,0,0);
  drawWind();
  for(const [id,p] of players)drawTank(id,p);
  for(const s of shells)drawShell(s);
  for(const f of fx)drawFx(f);
  for(const m of nums){const a=clamp(1.6-m.t,0,1);if(m.t<0)continue;ctx.globalAlpha=a;ctx.font=`900 ${m.big?30:22}px Barlow,sans-serif`;ctx.textAlign='center';
    ctx.lineWidth=4;ctx.strokeStyle='rgba(0,0,0,.7)';ctx.strokeText(m.v,m.x,m.y-m.t*26);ctx.fillStyle=m.c;ctx.fillText(m.v,m.x,m.y-m.t*26);ctx.globalAlpha=1}
  ctx.restore();
  // Last seconds of a volley: big countdown.
  if(state==='aim'&&aimLeft<=5&&aimLeft>0){ctx.font='400 90px Bungee,sans-serif';ctx.textAlign='center';ctx.fillStyle='rgba(255,255,255,.85)';ctx.fillText(String(Math.ceil(aimLeft)),W/2,150)}
  if(state==='over'&&result){ctx.font='400 54px Bungee,sans-serif';ctx.textAlign='center';ctx.lineWidth=8;ctx.strokeStyle='rgba(0,0,0,.6)';
    const txt=result.winner?`${result.winner} wins!`:'No winner';ctx.strokeText(txt,W/2,150);ctx.fillStyle=result.color;ctx.fillText(txt,W/2,150)}
}
function drawWind(){
  const x=W/2,y=34;ctx.textAlign='center';ctx.font='800 16px Barlow,sans-serif';ctx.fillStyle='rgba(255,255,255,.75)';
  if(state==='lobby')return;
  if(!wind){ctx.fillText('No wind',x,y+5);return}
  const len=18+Math.abs(wind)*9,d=Math.sign(wind);
  ctx.strokeStyle='#fff';ctx.lineWidth=4;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(x-d*len/2,y);ctx.lineTo(x+d*len/2,y);ctx.stroke();
  ctx.beginPath();ctx.moveTo(x+d*len/2+d*4,y);ctx.lineTo(x+d*len/2-d*8,y-8);ctx.lineTo(x+d*len/2-d*8,y+8);ctx.closePath();ctx.fillStyle='#fff';ctx.fill();
  ctx.fillText(`Wind ${Math.abs(wind)}`,x,y+26);
  // drifting specks show the wind across the sky
  ctx.fillStyle='rgba(255,255,255,.25)';for(let i=0;i<24;i++){const px=((i*97+clock*wind*12)%(W+200)+W+200)%(W+200)-100,py=60+(i*53)%260;ctx.fillRect(px,py,6,1.5)}
}
function drawTank(id,p){
  const t=tk(p);if(state!=='lobby'&&!t.inRound)return;
  const a=tilt(t),pv=pivot(t),dead=!t.alive&&state!=='lobby';
  const col=dead?'#4a4a4a':p.color;
  // barrel (absolute angle so everyone can read it)
  if(!dead){const b=rad(t.ang);ctx.strokeStyle='#1d1f1c';ctx.lineWidth=6;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(pv.x,pv.y);ctx.lineTo(pv.x+Math.cos(b)*22,pv.y-Math.sin(b)*22);ctx.stroke();
    ctx.strokeStyle=col;ctx.lineWidth=2.5;ctx.stroke()}
  ctx.save();ctx.translate(t.x,t.y);ctx.rotate(a);
  ctx.fillStyle='#1d1f1c';ctx.beginPath();ctx.roundRect(-18,-8,36,9,4.5);ctx.fill();          // treads
  ctx.fillStyle='#3a3d38';for(let i=-13;i<=13;i+=6.5){ctx.beginPath();ctx.arc(i,-3.5,2.4,0,7);ctx.fill()}
  ctx.fillStyle=col;ctx.beginPath();ctx.moveTo(-16,-7);ctx.lineTo(16,-7);ctx.lineTo(12,-14);ctx.lineTo(-12,-14);ctx.closePath();ctx.fill();   // hull
  ctx.beginPath();ctx.arc(0,-12,8,Math.PI,0);ctx.fill();   // turret
  ctx.fillStyle='rgba(255,255,255,.25)';ctx.fillRect(-11,-13,22,2);
  ctx.restore();
  if(dead){if(Math.random()<.3)fx.push({k:'smoke',x:t.x+rnd(-4,4),y:t.y-14,vx:rnd(-6,6),vy:-rnd(20,35),t:0,life:1.4});}
  // name, health bar, ready tick
  const y=t.y-36;ctx.textAlign='center';ctx.font='800 15px Barlow,sans-serif';ctx.lineWidth=4;ctx.strokeStyle='rgba(0,0,0,.65)';
  const label=(state==='aim'&&t.alive&&t.ready?'✓ ':'')+p.name+(p.away?' (away)':'');
  ctx.strokeText(label,t.x,y-8);ctx.fillStyle=dead?'#999':state==='aim'&&t.ready?'#8fe36b':'#fff';ctx.fillText(label,t.x,y-8);
  if(state!=='lobby'&&!dead){ctx.fillStyle='rgba(0,0,0,.6)';ctx.fillRect(t.x-20,y-2,40,6);ctx.fillStyle=t.hp>60?'#8fe36b':t.hp>30?'#ffd23f':'#ff4338';ctx.fillRect(t.x-19,y-1,38*t.hp/100,4)}
}
function drawShell(s){
  if(!s.live&&!s.trail.length)return;
  if(s.trail.length>1){ctx.strokeStyle=s.color;ctx.lineCap='round';
    for(let i=1;i<s.trail.length;i++){ctx.globalAlpha=i/s.trail.length*.7;ctx.lineWidth=3;ctx.beginPath();ctx.moveTo(...s.trail[i-1]);ctx.lineTo(...s.trail[i]);ctx.stroke()}ctx.globalAlpha=1}
  if(!s.live){s.trail.shift();return}
  if(s.delay>0)return;
  if(s.y<-20){   // above the top of the screen: a marker at the top edge
    ctx.fillStyle=s.color;ctx.beginPath();ctx.moveTo(s.x,-14);ctx.lineTo(s.x-8,0);ctx.lineTo(s.x+8,0);ctx.closePath();ctx.fill();return}
  ctx.beginPath();ctx.arc(s.x,s.y,9,0,7);ctx.fillStyle='rgba(255,220,150,.25)';ctx.fill();
  ctx.beginPath();ctx.arc(s.x,s.y,4.5,0,7);ctx.fillStyle='#fff';ctx.fill();ctx.lineWidth=2;ctx.strokeStyle=s.color;ctx.stroke();
}
function drawFx(f){
  if(f.k==='boom'){const k=f.t/.9,r=f.r*(.4+k*.9);
    ctx.globalAlpha=1-k;ctx.beginPath();ctx.arc(f.x,f.y,r,0,7);ctx.fillStyle='#ffb347';ctx.fill();
    ctx.beginPath();ctx.arc(f.x,f.y,r*.6,0,7);ctx.fillStyle='#fff3c4';ctx.fill();
    ctx.lineWidth=3;ctx.strokeStyle=f.c;ctx.beginPath();ctx.arc(f.x,f.y,f.r*(.6+k*1.2),0,7);ctx.stroke();ctx.globalAlpha=1}
  else if(f.k==='dirt'){ctx.globalAlpha=1-f.t/f.life;ctx.fillStyle='#6b4528';ctx.fillRect(f.x-2,f.y-2,4,4);ctx.globalAlpha=1}
  else if(f.k==='smoke'){f.x+=f.vx*.016;f.y+=f.vy*.016;ctx.globalAlpha=.35*(1-f.t/f.life);ctx.beginPath();ctx.arc(f.x,f.y,5+f.t*8,0,7);ctx.fillStyle='#777';ctx.fill();ctx.globalAlpha=1}
}
function view(){return{x:0,y:-10,w:W,h:H+10}}

/* ---------- input ---------- */
function onCtl(id,c){
  const p=players.get(id);if(!p||!c||typeof c!=='object')return;const t=tk(p);
  if(+c.s!==t.seq)return;   // the phone hasn't caught up with a new round's aim yet
  if(state!=='aim'||!t.alive){t.drive=0;return}
  if(typeof c.a==='number'&&isFinite(c.a))t.ang=clamp(Math.round(c.a),0,180);
  if(typeof c.p==='number'&&isFinite(c.p))t.pow=clamp(c.p,.05,1);
  t.drive=c.d===1||c.d===-1?c.d:0;
  const r=c.ok===volley;if(r!==t.ready){t.ready=r;S.banner();S.push()}
}

/* ---------- what screens and phones show ---------- */
const secs=()=>Math.max(0,Math.ceil(aimLeft));
function bannerAll(){
  const n=[...players.values()].filter(p=>p.tk.alive&&!p.away),r=n.filter(p=>p.tk.ready).length;
  const windTile={l:'Wind',v:wind?`${Math.abs(wind)}`:'Calm',arrow:wind?(wind>0?0:Math.PI):null};
  if(state==='aim')return{title:`Aim! ${secs()}s`,color:'#fff',sub:`${r} of ${n.length} ready · drag back on your phone, then Ready`,stats:[windTile,{l:'Tanks left',v:`${aliveIds().length}`}],meter:aimLeft/T.time};
  if(state==='fly'||state==='settle')return{title:'Fire!',color:'#ffd23f',sub:'Shells in the air…',stats:[windTile,{l:'Tanks left',v:`${aliveIds().length}`}],meter:0};
  if(state==='intro')return{title:`Round ${roundNo}`,color:'#fff',sub:'Tanks rolling in…',stats:null,meter:0};
  if(state==='over'&&result)return{title:result.winner?`${result.winner} wins the round`:'No winner',color:result.color,sub:'',stats:null,meter:0};
  return{title:'',sub:'',color:'',stats:null};
}
function standings(){return[...players.values()].sort((a,b)=>b.tk.wins-a.tk.wins||b.tk.dmg-a.tk.dmg)}
function scores(){
  const rows=standings(),final=matchOver();
  let sub=`${T.rounds-roundNo} round${T.rounds-roundNo===1?'':'s'} to go`;
  if(final&&rows.length){const best=rows[0].tk.wins,top=rows.filter(p=>p.tk.wins===best);
    sub=top.length>1?`Tied on ${best} wins: ${top.map(p=>p.name).join(' & ')} (most damage first)`:`${rows[0].name} wins the match with ${best} round${best===1?'':'s'}`}
  const title=final?(rows.length?`${rows[0].name} wins the match!`:'Match over'):result&&result.winner?`Round ${roundNo}: ${result.winner} wins`:`Round ${roundNo}: no winner`;
  return{title,sub,next:final?'Play again':'Next round',cols:['Wins','Damage','K.O.s'],
    rows:rows.map(p=>({name:p.name,color:p.color,vals:[p.tk.wins,p.tk.dmg,p.tk.kos]}))};
}
function phoneView(id){
  const p=id&&players.get(id),t=p&&p.tk;
  if(S.phase==='lobby')return{t:'You’re in!',s:'Waiting to start.'};
  if(!p)return{t:'Hang tight',s:'You’ll join next round.'};
  if(S.phase==='done'){const final=matchOver(),r=standings(),place=r.indexOf(p)+1;
    return final?{t:place===1?'You win the match!':'Match over',s:`${t.wins} round win${t.wins===1?'':'s'} · ${['','1st','2nd','3rd'][place]||place+'th'} place`}
      :{t:result&&result.winner===p.name?'You won the round!':'Round over',s:`${t.wins} round win${t.wins===1?'':'s'} so far`}}
  if(!t.inRound)return{t:'Next round',s:'You’ll roll in when the next round starts. Watch the big screen!'};
  if(!t.alive)return{t:'Knocked out!',s:'Watch the rest of the round. You’re back next round.'};
  const sl={ang:t.ang,pow:t.pow,seq:t.seq,turn:volley,fuel:T.fuel?t.fuel/T.fuel:0,drive:T.fuel>0,ready:t.ready,wind};
  if(state==='aim')return{t:t.ready?'Ready!':'Aim!',s:`${secs()}s left · ${t.hp} health${wind?` · wind ${Math.abs(wind)} ${wind>0?'→':'←'}`:''}`,a:true,sl};
  if(state==='intro')return{t:`Round ${roundNo}`,s:'Rolling in… get ready to aim.',sl};
  return{t:'Fire!',s:`Watch the big screen · ${t.hp} health`,sl};
}

/* ---------- round control (shell) ---------- */
// All return true: the game runs its own intro and volleys, then calls S.allTurn() / S.nextTurn().
function teeOff(){roundNo=1;for(const p of players.values()){const t=tk(p);t.wins=0;t.dmg=0;t.kos=0}startRound();return true}
function newRound(){
  if(matchOver())return teeOff();
  roundNo++;startRound();return true;
}
function resetRound(){if(S.phase==='lobby'){regenerate();return false}for(const p of players.values())p.tk.inRound=false;startRound();return true}
function regenerate(){state='lobby';ground=makeGround();bg=makeBackdrop();artDirty=true;shells=[];fx=[];nums=[];wind=0;placeAll()}
function toLobby(){regenerate()}

regenerate();
return{
  words:{start:'Start battle',reset:'Restart round',newRound:'Skip round',resetToast:'Round restarted'},
  layout:'sling',layoutOpts:()=>({}),
  tunables,setup:SETUP,setTune:(k,v)=>{if(k in T)T[k]=v},
  W,H,view,render,update,newPlayer,pickNext:()=>null,onInput:()=>{},onCtl,
  teeOff,newRound,resetRound,regenerate,toLobby,
  round:()=>`${roundNo}`,info:()=>state==='lobby'?'Tanks':`Round ${roundNo}/${T.rounds}`,hudLabel:()=>`Round ${roundNo}/${T.rounds}`,
  barInfo:()=>state==='lobby'?{t:'Tanks',s:'Last tank standing'}:{t:`Round ${roundNo}`,s:`of ${T.rounds}${volley?` · volley ${volley}`:''}`},
  chip:p=>{const t=p.tk,w=t.wins?' '+'🏆'.repeat(Math.min(t.wins,5)):'';
    if(S.phase==='lobby')return{text:'ready to roll',done:false};
    return{text:(!t.inRound?'next round':t.alive?`${t.hp}♥${state==='aim'&&t.ready?' ✓':''}`:'K.O.')+w,done:t.inRound&&!t.alive}},
  banner:bannerAll,bannerAll,scores,phoneView,
  _debug:{get state(){return state},get shells(){return shells},get ground(){return ground},gAt,fire,get wind(){return wind},set wind(v){wind=v},T}
};
};
