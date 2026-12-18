/* Tanks — game 2. Side-view artillery on ground that gets blown away.
   EVERYONE AIMS AT ONCE: each volley has a timer; players drag back on their phone's slingshot pad to aim
   (direction = angle, length = power), pick a weapon (or Shield), can drive a little, and tap Ready. When everyone's
   ready (or time's up) all shells fly together. Last tank (or team) standing wins the round; most round wins takes the match.
   Knocked-out players become GHOSTS: every other volley they can drop a small bomb from the sky.
   Supply crates float down every few volleys (drive onto one for health or a special shell, or shoot it to blow it up).
   When the last shell in the air is certain to win the round, it plays in slow motion (see predictFinal).

   Same module interface as golf (see js/games/golf.js), plus:
     simultaneous turns: the game calls S.allTurn() to open a volley (shell phase 'all': anyone may send input)
                         and S.nextTurn() when a round is over (pickNext() is always null → scoreboard).
     onCtl(id,c)  the player's live controller state from the 'sling' layout:
                  tank:  {a angle°, p power 0–1, d drive −1/0/1, w weapon key, ok = volley number they're ready for,
                          s = which aim reset (seq) the phone is answering}
                  ghost: {gx 0–1 across the map, gb = volley number the bomb is armed for}
                  any:   {tt:[taunt index, counter]} — a new counter = say that taunt.
     bannerAll()  the big-screen bottom bar while nobody in particular is up. */
window.Games=window.Games||{};
Games.tanks=function(S){
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const rnd=(a,b)=>a+Math.random()*(b-a);
const shuffle=a=>{for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a};
// World (canvas units, y grows downward). The world grows with the number of players (K) so up to 8 tanks have room;
// tanks stay the same size, and gravity and shot speed grow with it so a full-power shot still crosses the map
// in the same time. At K = 1: 640 tall, and a 100% shot at 45° on flat ground travels ~1300 units in ~3 s.
// The width matches the big screen's shape (at least 2× the height, at most 2.6×), set at the start of each round,
// so the whole screen is playable with no painted-on strips at the sides.
let K=1,W=1280,H=640,G=250,VMAX=570,BED=H-6;
function setSize(k){K=k;H=Math.round(640*k);const asp=clamp(S.aspect?+S.aspect()||2:2,2,2.6);W=Math.round((H+10)*asp);   // +10: the view shows 10 units of sky above the world
  G=250*k;VMAX=570*k*Math.sqrt(W/(1280*k));BED=H-6}
const sizeFor=n=>n<=4?1:n<=6?1.2:1.4;
const HIT_R=17;        // a shell this close to a tank's middle hits it
const DRIVE_SPEED=45;  // units per second while a Drive button is held (× K)
const FIX=1/240;       // shells move in fixed steps, so a flight can be worked out ahead exactly (slow-motion check)
const tunables=[
  {key:'map',label:'Map',desc:'Random picks a different map each round.',min:0,max:4,step:1,def:0,menu:false,fmt:v=>v?MAPS[v-1].name:'Random',su:{type:'choice',opts:[[0,'Random'],[1,'Hills'],[2,'Mountain'],[3,'Canyon'],[4,'Islands']]}},
  {key:'teams',label:'Teams',desc:'Two teams, split evenly. No friendly fire.',min:0,max:1,step:1,def:0,menu:false,fmt:v=>v?'2 teams':'off',su:{type:'choice',opts:[[0,'Every tank for itself'],[1,'2 teams']]}},
  {key:'rounds',label:'Rounds',desc:'Win the most rounds to win the match.',min:1,max:7,step:1,def:3,menu:false,fmt:v=>`${v}`,su:{type:'choice',opts:[[3,'3'],[5,'5'],[7,'7']]}},
  {key:'time',label:'Time to aim',desc:'Each volley fires when everyone’s ready, or when this runs out.',min:10,max:60,step:5,def:20,fmt:v=>`${v} s`,su:{type:'choice',opts:[[15,'15 s'],[20,'20 s'],[30,'30 s'],[45,'45 s']]}},
  {key:'wind',label:'Wind strength',min:0,max:2,step:.1,def:1,fmt:v=>v===0?'off':`${Math.round(v*100)}%`,su:{type:'choice',opts:[[0,'Calm'],[1,'Normal'],[1.6,'Wild']]}},
  {key:'fuel',label:'Driving per volley',desc:'How far your tank can drive before each shot.',min:0,max:200,step:10,def:70,fmt:v=>v?`${v}`:'off',su:{type:'choice',opts:[[0,'Off'],[70,'Short'],[140,'Long']]}},
  {key:'speed',label:'Shot speed',min:.7,max:1.3,step:.05,def:1,fmt:v=>`${Math.round(v*100)}%`},
  {key:'blast',label:'Blast size',min:20,max:70,step:5,def:40,fmt:v=>`${v}`},
  {key:'dmg',label:'Damage',min:.5,max:2,step:.1,def:1,fmt:v=>`${Math.round(v*100)}%`},
  {key:'meteors',label:'Meteors',desc:'Late in a long round, meteors rain down, more every volley.',min:0,max:1,step:1,def:1,menu:false,fmt:v=>v?'on':'off',su:{type:'choice',opts:[[1,'On'],[0,'Off']]}},
  {key:'metStart',label:'Meteors start after',desc:'Volleys in a round before the first meteor.',min:5,max:30,step:1,def:15,fmt:v=>`${v} volleys`},
  {key:'ghost',label:'Ghost bomb damage',desc:'Knocked-out players drop these every other volley.',min:0,max:30,step:2,def:12,fmt:v=>v?`${v}`:'off'},
  {key:'crates',label:'Crate every',desc:'Volleys between supply crates.',min:0,max:6,step:1,def:3,fmt:v=>v?`${v} volleys`:'off'},
];
const SETUP=['map','teams','rounds','time','wind','fuel','meteors'];
const T={};for(const t of tunables)T[t.key]=t.def;
const players=S.players;

/* ---------- weapons ----------
   Balanced around the plain Shell (unlimited): specials hit harder or do something different but are limited per round.
   dmg = most damage at the centre of the blast, r = blast radius at the default Blast size (40), ammo = uses per round. */
const WEAPONS=[
  {k:'shell', name:'Shell',     ammo:0, dmg:55, r:40, desc:'Plain shot'},
  {k:'big',   name:'Big Shot',  ammo:1, dmg:70, r:70, desc:'Huge blast'},
  {k:'triple',name:'Triple',    ammo:2, dmg:25, r:28, desc:'Three small shells'},
  {k:'roller',name:'Roller',    ammo:2, dmg:50, r:36, desc:'Rolls downhill, then blows'},
  {k:'dirt',  name:'Dirt Bomb', ammo:2, dmg:0,  r:55, desc:'Builds a mound'},
  {k:'shield',name:'Shield',    ammo:0, dmg:0,  r:0,  desc:'Block all damage this volley, no shot. Not two volleys in a row.'},
];
const WP=Object.fromEntries(WEAPONS.map(w=>[w.k,w]));
const GHOST_W={k:'ghost',dmg:0,r:40};   // damage comes from the tunable
// Meteors: from volley metStart+1 of a round, 1 meteor, then one more each volley (up to METEOR_MAX). Landing spots are
// picked when aiming starts and marked on the ground, so you can drive away; they strike after the tank shells.
const METEOR={k:'meteor',dmg:40,r:50},METEOR_MAX=8;
const TAUNTS=['Missed me!','Oops…','Nice shot!','Bye bye!','Ha ha!','Not again!'];
const TEAMS=[{name:'Red team',color:'#ff5a4e'},{name:'Blue team',color:'#4ea5ff'}];
const bs=()=>T.blast/40;   // blast-size multiplier

// state: 'lobby' | 'intro' (tanks drop in) | 'aim' (timer running) | 'fly' (volley in the air) | 'settle' | 'over' (round won) | 'done'
let state='lobby',roundNo=1,volley=0,aimLeft=0,lastSec=-1,wind=0,stateT=0,readyHold=0;
let ground=null,art=null,artDirty=true,bg=null,map=null;
let shells=[],crates=[],fx=[],nums=[],shake=0,result=null,clock=0,lobbySig='',teamWins=[0,0];
let acc=0,timeScale=1,slow=null,zoom=0,meteorsNext=[],pops=[];
let ctx=null;

/* ---------- maps ----------
   Each map is a ground shape plus a look. water: a sea level (y) — ground below it is sea; a tank whose ground
   ends up underwater sinks (out of the round), and shells that hit the water just splash. */
const waves=(n,amp)=>{const w=[];for(let i=0;i<n;i++)w.push({a:rnd(.5,1)*amp*K/(i*.7+1),f:rnd(.6,1.4)*(i+1),p:rnd(0,7)});
  return x=>w.reduce((y,v)=>y+Math.sin(x/W*Math.PI*2*v.f+v.p)*v.a,0)};
const bump=(x,c,w)=>Math.exp(-Math.pow((x-c)/w,2));
const ramp=(x,a,b)=>{const k=clamp((x-a)/(b-a),0,1);return k*k*(3-2*k)};   // smooth 0→1 between a and b
const MAPS=[
  {key:'hills',name:'Rolling Hills',night:true,
    sky:['#0b1024','#2a2550','#6b3f55'],hills:['#3a2c4a','#2c2340'],dirt:['#8a5a32','#5e3b20','#2d1c10'],grass:'#6dbb45',
    shape(){const wv=waves(4,60),base=H*rnd(.6,.7),valley=Math.random()<.35;
      return x=>base+wv(x)+(valley?bump(x,W/2,W*.16)*H*.14:0)}},
  {key:'mountain',name:'Mountain Pass',sun:[.8,.16],
    sky:['#3f86c9','#8cc4ea','#d9eef7'],hills:['#9fb7cf','#7f9bb6'],dirt:['#7b7568','#5a554b','#2e2b26'],grass:'#5fa83c',snow:.42,
    shape(){const wv=waves(3,22),base=H*rnd(.74,.8),peak=H*rnd(.42,.5),c=W/2+rnd(-60,60)*K,w=W*rnd(.13,.17);
      return x=>base+wv(x)-bump(x,c,w)*peak-bump(x,c,w*2.2)*H*.05}},
  {key:'canyon',name:'Canyon',sun:[.22,.34],noClouds:true,
    sky:['#5b2a6e','#e0684b','#f7c26b'],hills:['#b4574a','#8e3f3c'],dirt:['#d27a43','#a4532b','#5a2a15'],grass:'#e9a25b',
    shape(){const wv=waves(3,10),top=H*rnd(.4,.46),floor=H*rnd(.8,.84),a=W*rnd(.3,.36),b=W*rnd(.64,.7),mid=Math.random()<.5,e=26*K;
      return x=>{const inside=ramp(x,a-e,a+e)*(1-ramp(x,b-e,b+e));
        return top+(floor-top)*inside+wv(x)-(mid?bump(x,(a+b)/2,30*K)*H*.16*inside:0)}}},
  {key:'islands',name:'Islands',night:true,water:.76,
    sky:['#050a1c','#12234a','#2b4a70'],hills:['#1c2c48','#15223a'],dirt:['#c9b27a','#8a6f45','#3b2c1a'],grass:'#4fae5a',
    shape(){const n=K>1.1?4+(Math.random()<.5):Math.random()<.5?3:4,wv=waves(3,10),c=[],gap=W/n;
      for(let i=0;i<n;i++)c.push({x:gap*(i+.5)+rnd(-.12,.12)*gap,h:H*rnd(.2,.3),w:gap*rnd(.24,.3)});
      return x=>H*.9+wv(x)-c.reduce((m,k)=>Math.max(m,bump(x,k.x,k.w)*(k.h+H*.14)),0)}},
];
const seaY=()=>map.water?map.water*H:0;
function pickMap(){
  if(T.map)return MAPS[clamp(T.map,1,MAPS.length)-1];
  const others=MAPS.filter(m=>m!==map);return others[Math.floor(Math.random()*others.length)];
}
const isLand=x=>!map.water||gAt(x)<seaY()-14;
// Ground height (top surface y) for every whole x, from the map's shape.
function makeGround(){
  const g=new Float32Array(W+1),f=map.shape();
  for(let x=0;x<=W;x++)g[x]=clamp(f(x),H*.2,H*.92);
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
// Dirt Bomb: a dome of dirt (the top half of the circle) piled onto the ground.
function mound(cx,cy,r){
  for(let x=Math.max(0,Math.ceil(cx-r));x<=Math.min(W,Math.floor(cx+r));x++){
    const dy=Math.sqrt(r*r-(x-cx)*(x-cx));ground[x]=Math.max(H*.08,Math.min(ground[x],cy-dy*.8))}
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
  if(!art)art=document.createElement('canvas');
  if(art.width!==W||art.height!==H){art.width=W;art.height=H}
  const g=art.getContext('2d');g.clearRect(0,0,W,H);
  g.beginPath();g.moveTo(0,H);for(let x=0;x<=W;x+=2)g.lineTo(x,ground[x]);g.lineTo(W,ground[W]);g.lineTo(W,H);g.closePath();
  const d=map.dirt,gr=g.createLinearGradient(0,H*.25,0,H);gr.addColorStop(0,d[0]);gr.addColorStop(.5,d[1]);gr.addColorStop(1,d[2]);g.fillStyle=gr;g.fill();
  // grass edge (snow above the snow line)
  g.beginPath();for(let x=0;x<=W;x+=2)x?g.lineTo(x,ground[x]):g.moveTo(x,ground[x]);
  g.strokeStyle=map.grass;g.lineWidth=5;g.lineJoin='round';g.stroke();
  if(map.snow){g.save();g.beginPath();g.rect(0,0,W,map.snow*H);g.clip();g.beginPath();for(let x=0;x<=W;x+=2)x?g.lineTo(x,ground[x]):g.moveTo(x,ground[x]);
    g.strokeStyle='#f4f8ff';g.lineWidth=12;g.stroke();g.restore()}
  g.strokeStyle='rgba(255,255,255,.18)';g.lineWidth=1.5;g.stroke();
  artDirty=false;
}
// Distant hills and stars behind everything (made once per round).
function makeBackdrop(){
  const hills=[];for(let k=0;k<2;k++){const pts=[],a=rnd(20,50)*K,f=rnd(1,2.5),p=rnd(0,7),b=H*(.42+k*.1);
    for(let x=-400;x<=W+400;x+=20)pts.push([x,b+Math.sin(x/W*Math.PI*2*f+p)*a+Math.sin(x/W*Math.PI*7+p*2)*a*.3]);hills.push(pts)}
  const stars=[];if(map.night)for(let i=0;i<70*K;i++)stars.push([rnd(-400,W+400),rnd(-200,H*.45),rnd(.5,1.6)]);
  const clouds=[];if(!map.night&&!map.noClouds)for(let i=0;i<5*K;i++)clouds.push([rnd(-100,W+100),rnd(40,200)*K,rnd(.7,1.4)]);
  return{hills,stars,clouds};
}

/* ---------- tanks ---------- */
const tk=p=>p.tk;
const fullAmmo=()=>Object.fromEntries(WEAPONS.filter(w=>w.ammo).map(w=>[w.k,w.ammo]));
function newPlayer(p){
  const o=p.tk;
  p.tk={x:W/2,y:0,vy:0,falling:false,fallFrom:0,hp:100,alive:false,ang:45,pow:.6,seq:o?o.seq+1:1,fuel:0,drive:0,ready:false,
    wins:o?o.wins:0,dmg:0,kos:0,inRound:false,team:o?o.team:-1,wpn:'shell',ammo:fullAmmo(),shieldCd:0,shielded:false,
    gx:.5,gArm:false,gCd:0,taunt:null,tauntK:o?o.tauntK:null,tauntAt:-9};
  if(state==='lobby')placeAll();
}
const teamsOn=()=>!!T.teams;
const mates=(a,b)=>teamsOn()&&a.tk.team>=0&&a.tk.team===b.tk.team;
// Split the players into two even teams at random.
function assignTeams(){
  const list=shuffle([...players.values()].filter(p=>p.tk));list.forEach((p,i)=>{p.tk.team=teamsOn()?i%2:-1});
}
// Spread the tanks evenly across the map in a random order (with teams: Red on the left, Blue on the right).
function placeAll(){
  let list=shuffle([...players.values()].filter(p=>p.tk));
  if(teamsOn()){
    if(state==='lobby'&&list.some(p=>p.tk.team<0))assignTeams();
    else for(const p of list)if(p.tk.team<0){const n0=list.filter(q=>q.tk.team===0).length,n1=list.filter(q=>q.tk.team===1).length;p.tk.team=n0<=n1?0:1}   // mid-match joiners go to the smaller team
    list.sort((a,b)=>a.tk.team-b.tk.team)}
  const n=list.length,m=80*K,gap=(W-2*m)/Math.max(1,n);
  list.forEach((p,i)=>{const t=tk(p);let x=clamp(m+gap*(i+.5)+rnd(-.22,.22)*gap,40,W-40);
    if(!isLand(x)){let best=null;for(let d=4;d<W;d+=4){for(const c of[x-d,x+d])if(c>30&&c<W-30&&isLand(c)){best=c;break}if(best!==null)break}if(best!==null)x=best}
    t.x=x;flatten(x,18);
    t.y=gAt(x);t.ang=x<W/2?rnd(45,65):rnd(115,135);t.pow=.6;t.seq++});
  lobbySig=[...players.keys()].join();
}
const tilt=t=>clamp(Math.atan2(gAt(t.x+12)-gAt(t.x-12),24),-.5,.5);   // capped so a tank on a cliff edge doesn't stand on its side
// How far the barrel can turn (degrees, 0 = right, 90 = up): level ground allows right-to-left (0–180);
// on a slope the barrel can also point below level on the downhill side, as far as the slope plus DOWN_EXTRA.
const DOWN_EXTRA=10;
function aimRange(t){const d=tilt(t)*180/Math.PI;
  return[d>3?-Math.round(d+DOWN_EXTRA):0,d<-3?180+Math.round(-d+DOWN_EXTRA):180]}
const aimAng=t=>{const [lo,hi]=aimRange(t);return clamp(t.ang,lo,hi)};
// Where the barrel turns (world): above the tank's middle, following the slope it sits on.
function pivot(t){const a=tilt(t);return{x:t.x+Math.sin(a)*12,y:t.y-Math.cos(a)*12}}
const rad=deg=>deg*Math.PI/180;
const centre=t=>({x:t.x,y:t.y-8});
function aliveIds(){return[...players].filter(([,p])=>p.tk.alive).map(([id])=>id)}
function inRoundIds(){return[...players].filter(([,p])=>p.tk.inRound).map(([id])=>id)}
const ghosts=()=>[...players].filter(([,p])=>p.tk.inRound&&!p.tk.alive&&!p.away);
const canUse=(t,k)=>k==='shield'?t.shieldCd===0:!WP[k]?false:!WP[k].ammo||(t.ammo[k]||0)>0;

/* ---------- rounds and volleys ---------- */
function newMap(){
  const n=state==='lobby'?players.size:[...players.values()].filter(p=>p.tk&&(p.tk.inRound||state==='intro')).length||players.size;
  setSize(sizeFor(n));map=pickMap();ground=makeGround();bg=makeBackdrop();artDirty=true;
}
function startRound(){
  for(const p of players.values())p.tk.inRound=true;
  state='intro';newMap();shells=[];crates=[];fx=[];nums=[];result=null;volley=0;slow=null;timeScale=1;zoom=0;
  placeAll();
  for(const p of players.values()){const t=tk(p);Object.assign(t,{hp:100,alive:true,inRound:true,falling:true,vy:0,fallFrom:-9999,y:-60-Math.random()*120,
    ready:false,drive:0,wpn:'shell',ammo:fullAmmo(),shieldCd:0,shielded:false,gArm:false,gCd:0,gx:clamp(t.x/W,0,1),taunt:null})}
  meteorsNext=[];pops=[];
  stateT=2.2;S.phase='busy';pop(`ROUND ${roundNo}`,(T.rounds>1?`of ${T.rounds} · `:'')+map.name,'#fff',1.9);S.sfx('turn');S.banner();S.push();
}
function startAim(){
  volley++;state='aim';aimLeft=T.time;lastSec=-1;readyHold=0;
  // Wind changes every volley: mostly light, sometimes strong.
  const m=Math.pow(Math.random(),1.3)*10*T.wind;wind=Math.round((Math.random()<.5?-1:1)*m);
  for(const p of players.values()){const t=tk(p);t.ready=false;t.drive=0;t.fuel=T.fuel*K;t.shielded=false;t.gArm=false;
    if(t.shieldCd>0)t.shieldCd--;if(t.gCd>0)t.gCd--;if(!canUse(t,t.wpn))t.wpn='shell'}
  if(T.crates&&volley>=2&&(volley-2)%T.crates===0&&crates.length<2)dropCrate();
  meteorsNext=[];const nm=T.meteors?Math.min(METEOR_MAX,volley-T.metStart):0;
  for(let i=0;i<nm;i++)meteorsNext.push({x:rnd(30,W-30)});
  if(nm===1){pop('METEORS!','More every volley. Watch for the red marks','#ff7a2a',1.8);S.sfx('whoosh')}
  S.allTurn();
}
function fire(){
  state='fly';S.phase='busy';stateT=0;shells=[];acc=0;
  // Everyone who's here fires; tanks of away players sit this one out. Launches are a beat apart so you can follow them.
  const shooters=shuffle([...players].filter(([,p])=>p.tk.alive&&!p.away));let i=0;
  for(const [id,p] of shooters){const t=tk(p);t.drive=0;
    let k=canUse(t,t.wpn)?t.wpn:'shell';
    if(k==='shield'){t.shielded=true;t.shieldCd=2;fx.push({k:'shieldUp',id,t:0});continue}
    if(WP[k].ammo)t.ammo[k]--;
    t.ang=aimAng(t);const pv=pivot(t),v=VMAX*T.speed*clamp(t.pow,.05,1),angs=k==='triple'?[t.ang-5,t.ang,t.ang+5]:[t.ang];
    for(const a0 of angs){const a=rad(a0);
      shells.push({id,w:k,color:p.color,x:pv.x+Math.cos(a)*20,y:pv.y-Math.sin(a)*20,vx:Math.cos(a)*v,vy:-Math.sin(a)*v,delay:i*.18+1e-6,age:0,n:0,trail:[],live:true,mode:'fly'})}
    i++}
  // Ghost bombs drop after the tank shots.
  for(const [id,p] of ghosts()){const t=tk(p);if(!t.gArm||t.gCd>0||!T.ghost)continue;t.gArm=false;t.gCd=2;
    shells.push({id,w:'ghost',color:p.color,x:clamp(t.gx,0,1)*W,y:ghostY()+16,vx:0,vy:0,delay:i*.18+.3,age:0,n:0,trail:[],live:true,mode:'fly'});i++}
  // Meteors: start high, slanting a little, aimed so they come down on their marks.
  meteorsNext.forEach((m,j)=>{const vx=rnd(-90,90)*K,vy0=120*K,y0=-120*K,yg=gAt(m.x)-8;
    const tt=(-vy0+Math.sqrt(vy0*vy0+2*G*(yg-y0)))/G;
    shells.push({id:'meteor',w:'meteor',color:'#ff7a2a',x:m.x-vx*tt,y:y0,vx,vy:vy0,delay:i*.18+.5+j*.3,age:0,n:0,trail:[],live:true,mode:'fly'})});
  meteorsNext=[];
  if(shells.length)pop('FIRE!','','#ffd23f',.9);
  if(!shells.length)stateT=.5;
  S.banner();S.push();
}
// The volley is over when every shell has landed and no tank or crate is still falling.
function settled(){return!shells.some(s=>s.live)&&![...players.values()].some(p=>p.tk.falling)&&!crates.some(c=>c.falling)}
function roundWinner(aliveList){   // → {name,color,team,ids} or null, given who's still alive (ids)
  if(teamsOn()){const ts=new Set(aliveList.map(id=>players.get(id).tk.team));
    if(ts.size===1){const tm=[...ts][0];return{name:TEAMS[tm].name,color:TEAMS[tm].color,team:tm}}return null}
  if(aliveList.length===1){const p=players.get(aliveList[0]);return{name:p.name,color:p.color,id:aliveList[0]}}
  return null;
}
function roundIsOver(aliveList){
  if(!aliveList.length)return true;
  if(teamsOn()){const all=new Set(inRoundIds().map(id=>players.get(id).tk.team));return all.size>1&&new Set(aliveList.map(id=>players.get(id).tk.team)).size<=1}
  return aliveList.length<=1&&inRoundIds().length>1;
}
function endVolley(){
  for(const p of players.values())p.tk.shielded=false;
  const alive=aliveIds();
  if(roundIsOver(alive)){
    const w=alive.length?roundWinner(alive):null;
    if(w){if(teamsOn()){teamWins[w.team]++;for(const p of players.values())if(p.tk.inRound&&p.tk.team===w.team)p.tk.wins++}else players.get(w.id).tk.wins++}
    result={winner:w?w.name:null,color:w?w.color:'#fff'};state='over';stateT=2.6;
    S.toast(w?`${w.name} wins the round!`:'Nobody survived!',w?'':'No winner this round');S.sfx(w?'jingle':'aww');S.banner();S.push();
    return;
  }
  startAim();
}
function matchOver(){
  if(roundNo>=T.rounds)return true;
  // Stop early once nobody can catch the leader.
  const w=teamsOn()?[...teamWins].sort((a,b)=>b-a):[...players.values()].map(p=>p.tk.wins).sort((a,b)=>b-a);
  return w.length>1&&w[0]>w[1]+(T.rounds-roundNo);
}

/* ---------- big pop-up text (ROUND 1, FIRE!, METEORS!) ---------- */
function pop(txt,sub,color,dur){pops=pops.filter(p=>p.txt!==txt);pops.push({txt,sub:sub||'',color:color||'#fff',t:0,dur:dur||1.2})}

/* ---------- supply crates ---------- */
function dropCrate(){
  const tanks=[...players.values()].filter(p=>p.tk.alive);
  for(let tries=0;tries<40;tries++){const x=rnd(50,W-50);
    if(!isLand(x)||tanks.some(p=>Math.abs(p.tk.x-x)<70)||crates.some(c=>Math.abs(c.x-x)<60))continue;
    crates.push({x,y:-40,vy:0,falling:true,chute:true});S.toast('Supply crate!','Drive onto it, or shoot it');return}
}
function collectCrate(c,id,p){
  crates.splice(crates.indexOf(c),1);const t=tk(p);let msg;
  if(t.hp<=65&&Math.random()<.6){const h=Math.min(35,100-t.hp);t.hp+=h;msg=`+${h} health`;nums.push({x:t.x,y:t.y-50,v:`+${h}`,c:'#8fe36b',t:0})}
  else{const k=Math.random()<.25?'big':Math.random()<.5?'triple':'roller';t.ammo[k]=(t.ammo[k]||0)+1;msg=`+1 ${WP[k].name}`;nums.push({x:t.x,y:t.y-50,v:WP[k].name,c:'#ffd23f',t:0})}
  S.toast(`${p.name} grabs the crate`,msg);S.sfx('cup');S.banner();S.push();
}
function crateBoom(c,byId){
  const i=crates.indexOf(c);if(i<0)return;crates.splice(i,1);
  boom({id:byId,color:'#ffd23f'},c.x,c.y-8,46*bs(),30*T.dmg);
}

/* ---------- simulation ---------- */
const ghostY=()=>90*K;
// Move one shell one fixed step. Returns what it hit (or null). Changes nothing but the shell itself,
// so it can also run on a copy to see where a shell will land (predictFinal).
function stepShell(s,h){
  s.n++;s.age+=h;
  if(s.mode==='roll'){
    // Roller on the ground: speeds up downhill, slows uphill, blows up when it stops or hits a tank.
    s.rollT+=h;const sl=(gAt(s.x+2)-gAt(s.x-2))/4;s.vx+=sl*G*1.3*h;s.vx*=1-.7*h;s.x+=s.vx*h;s.y=gAt(s.x);
    if(s.x<-W*.5||s.x>W*1.5)return{hit:'out'};
    if(map.water&&s.y>seaY())return{hit:'water',x:s.x,y:seaY()};
    for(const [id,p] of players){const t=tk(p);if(!t.alive||(id===s.id&&s.age<.6))continue;const c=centre(t);
      if(Math.hypot(c.x-s.x,c.y-(s.y-4))<HIT_R+3)return{hit:'tank',x:s.x,y:s.y-4}}
    if(Math.abs(s.vx)<6&&s.rollT>.4||s.rollT>3.5)return{hit:'ground',x:s.x,y:s.y};
    return null;
  }
  if(s.w!=='ghost'&&s.w!=='meteor')s.vx+=wind*5*K*h;
  s.vy+=G*h;s.x+=s.vx*h;s.y+=s.vy*h;
  if(s.x<-W*.5||s.x>W*1.5||s.y>H+20)return{hit:'out'};
  if(map.water&&s.y>=seaY()&&(s.x<0||s.x>W||gAt(s.x)>seaY()))return{hit:'water',x:s.x,y:seaY()};
  if(s.y>=gAt(s.x))return{hit:'ground',x:s.x,y:gAt(s.x)};   // past the edges the ground carries on at the edge height
  for(const [id,p] of players){const t=tk(p);if(!t.alive||(id===s.id&&s.age<.35))continue;const c=centre(t);
    if(Math.hypot(c.x-s.x,c.y-s.y)<HIT_R)return{hit:'tank',x:s.x,y:s.y}}
  for(const c of crates)if(Math.hypot(c.x-s.x,c.y-10-s.y)<16)return{hit:'crate',x:s.x,y:s.y};
  return null;
}
const wOf=s=>s.w==='ghost'?{...GHOST_W,dmg:T.ghost}:s.w==='meteor'?METEOR:WP[s.w];
function impact(s,r){
  if(r.hit==='out'){s.live=false;return}
  if(r.hit==='water'){s.live=false;fx.push({k:'splash',x:r.x,y:r.y,t:0});S.sfx('splash');
    if(s.w==='dirt')mound(r.x,r.y,WP.dirt.r*bs());   // a dirt bomb in the sea makes a little island
    return}
  if(s.w==='roller'&&s.mode==='fly'&&r.hit==='ground'){s.mode='roll';s.rollT=0;s.vx*=.55;s.y=gAt(s.x);S.sfx('thud');return}
  s.live=false;
  if(s.w==='dirt'){mound(r.x,r.y,WP.dirt.r*bs());fx.push({k:'puff',x:r.x,y:r.y,t:0});S.sfx('sand');return}
  const w=wOf(s);boom(s,r.x,r.y,w.r*bs(),w.dmg*(s.w==='ghost'?1:T.dmg));
}
// Damage a blast does to one tank (0 if out of reach).
const blastDmg=(t,x,y,R,dmg)=>{const c=centre(t),d=Math.hypot(c.x-x,c.y-y);if(d>R+12)return 0;return Math.round(dmg*clamp(1-Math.max(0,d-6)/(R+12),0,1))};
function boom(s,x,y,R,dmg){
  crater(x,y,R);shake=Math.min(14,shake+6+R/10);
  fx.push({k:'boom',x,y,r:R,t:0,c:s.color});
  for(let i=0;i<14;i++){const a=rnd(Math.PI*1.05,Math.PI*1.95),v=rnd(80,260)*K;fx.push({k:'dirt',x,y,vx:Math.cos(a)*v,vy:Math.sin(a)*v,t:0,life:rnd(.6,1.1)})}
  S.sfx('boom');
  const shooter=players.get(s.id);
  if(dmg>0)for(const [id,p] of players){const t=tk(p);if(!t.alive)continue;const d=blastDmg(t,x,y,R,dmg);if(d>0)hurt(id,p,d,s.id,shooter)}
  for(const c of [...crates])if(Math.hypot(c.x-x,c.y-8-y)<R+10)crateBoom(c,s.id);
}
// Would this hit be blocked? (shield, or a teammate's shot)
const blocked=(id,p,byId,by)=>p.tk.shielded||!!(by&&byId!==id&&mates(by,p));
function hurt(id,p,dmg,byId,by){
  const t=tk(p);
  if(blocked(id,p,byId,by)){if(t.shielded&&!nums.some(m=>m.blk===id&&m.t<.5))nums.push({x:t.x,y:t.y-44,v:'Blocked!',c:'#7fd3ff',t:0,blk:id});return}
  t.hp=Math.max(0,t.hp-dmg);nums.push({x:t.x,y:t.y-40,v:`-${dmg}`,c:'#ff6b5c',t:0});
  if(by&&byId!==id)by.tk.dmg+=dmg;
  if(t.hp<=0&&t.alive){t.alive=false;t.gCd=0;t.gx=clamp(t.x/W,0,1);fx.push({k:'boom',x:t.x,y:t.y-8,r:30,t:0,c:'#ffd23f'});
    nums.push({x:t.x,y:t.y-62,v:'K.O.',c:'#ffd23f',t:-.2,big:true});
    if(by&&byId!==id)by.tk.kos++;
    S.toast(by&&byId!==id?`${by.name} knocks out ${p.name}!`:`${p.name} is out!`,'Now a ghost: drop bombs from the sky');S.sfx('boom')}
  S.banner();
}
/* Slow-motion final blow. Only when nothing else is moving (one shell left in the air, no tank or crate falling,
   no roller), the shell's whole flight is worked out ahead on a copy. Shells move in fixed steps and nothing else
   changes meanwhile, so the copy lands exactly where the real one will. Slow motion runs only if that landing
   knocks out the last opponent(s) AND at least one winner is certain to survive (outside the crater, or with
   more health than the worst fall can take). Returns {x,y,steps} or null. */
function predictFinal(s){
  if(s.mode!=='fly'||s.w==='roller'||s.w==='dirt'||crates.length)return null;
  const c={...s,trail:null};let r=null;
  for(let i=0;i<240*10&&!r;i++)r=stepShell(c,FIX);
  if(!r||r.hit==='out'||r.hit==='water'||r.hit==='crate')return null;
  const w=wOf(s),R=w.r*bs(),dmg=w.dmg*(s.w==='ghost'?1:T.dmg),by=players.get(s.id);
  const after=new Map();for(const [id,p] of players){const t=tk(p);if(!t.alive)continue;
    const d=blocked(id,p,s.id,by)?0:blastDmg(t,r.x,r.y,R,dmg);after.set(id,t.hp-d)}
  const alive=[...after].filter(([,hp])=>hp>0).map(([id])=>id);
  if(alive.length===after.size||!alive.length||!roundIsOver(alive))return null;
  const safe=alive.some(id=>{const t=tk(players.get(id));return Math.abs(t.x-r.x)>R+14||!map.water&&after.get(id)>30});
  return safe?{x:r.x,y:r.y,steps:c.n}:null;
}
function update(dtReal){
  if(!ground)return;
  // slow motion: the whole world runs slower; the zoom eases in and out
  zoom+=((slow&&!slow.done?1:0)-zoom)*Math.min(1,dtReal*(slow&&!slow.done?2.5:2));
  if(slow&&slow.done){slow.hold-=dtReal;if(slow.hold<=0){slow=null;timeScale=1}}
  const dt=dtReal*timeScale;clock+=dt;
  if(state==='lobby'&&[...players.keys()].join()!==lobbySig){if(sizeFor(players.size)!==K)regenerate();else placeAll()}
  // Tanks drop onto the ground when it's dug out from under them (falling far hurts).
  for(const [id,p] of players){const t=tk(p);const g=gAt(t.x);
    if(t.y<g-.5&&(t.alive||state!=='lobby')){if(!t.falling){t.falling=true;t.fallFrom=t.y;t.vy=0}t.vy+=G*1.4*dt;t.y=Math.min(g,t.y+t.vy*dt)}
    if(t.falling&&t.y>=g-.5){t.y=g;t.falling=false;const fall=t.fallFrom>-999?t.y-t.fallFrom:0;t.vy=0;
      if(t.alive&&fall>35&&state!=='intro'){hurt(id,p,Math.min(30,Math.round((fall-35)*.3)),null,null);S.sfx('thud')}}
    else if(!t.falling)t.y=g;
    if(map.water&&t.alive&&!t.falling&&state!=='lobby'&&state!=='intro'&&t.y>seaY()+4){
      fx.push({k:'splash',x:t.x,y:seaY(),t:0});S.sfx('splash');nums.push({x:t.x,y:seaY()-50,v:'Sunk!',c:'#7fd3ff',t:-.1,big:true});
      if(t.shielded)t.shielded=false;hurt(id,p,t.hp,null,null)}
    if(t.taunt){t.taunt.t+=dtReal;if(t.taunt.t>2.6)t.taunt=null}
  }
  // Crates float down on a parachute, then sit on the ground (and fall again if it's blown away).
  for(const c of [...crates]){const g=gAt(c.x);
    if(c.y<g-.5){c.falling=true;c.vy=c.chute?Math.min(70*K,c.vy+G*dt):c.vy+G*1.4*dt;c.y=Math.min(g,c.y+c.vy*dt)}
    if(c.y>=g-.5){c.y=g;c.falling=false;c.chute=false;c.vy=0}
    if(map.water&&c.y>seaY()+2){crates.splice(crates.indexOf(c),1);fx.push({k:'splash',x:c.x,y:seaY(),t:0});continue}
    if(!c.chute||c.y>g-40)for(const [id,p] of players){const t=tk(p);if(t.alive&&Math.abs(t.x-c.x)<26&&Math.abs(t.y-c.y)<30){collectCrate(c,id,p);break}}
  }
  if(state==='intro'){stateT-=dt;if(stateT<=0&&![...players.values()].some(p=>p.tk.falling))startAim()}
  else if(state==='aim'){
    aimLeft-=dt;
    // driving
    for(const p of players.values()){const t=tk(p);if(!t.alive||!t.drive||t.fuel<=0||t.falling)continue;
      const step=Math.min(t.fuel,DRIVE_SPEED*K*dt),nx=clamp(t.x+t.drive*step,20,W-20);
      if(gAt(t.x)-gAt(nx)>step*1.6||!isLand(nx)&&isLand(t.x))continue;   // too steep, or would drive into the sea
      t.fuel-=Math.abs(nx-t.x);t.x=nx}
    const sec=Math.max(0,Math.ceil(aimLeft));if(sec!==lastSec){lastSec=sec;if(sec<=3&&sec>0)S.sfx('tap');S.banner();S.push()}
    const here=[...players.values()].filter(p=>p.tk.alive&&!p.away),allReady=here.length&&here.every(p=>p.tk.ready);
    readyHold=allReady?readyHold+dt:0;
    if(aimLeft<=0||readyHold>.7)fire();
  }
  else if(state==='fly'){
    stateT+=dt;acc+=dt;let guard=0;
    while(acc>=FIX&&guard++<200){acc-=FIX;
      for(const s of shells){if(!s.live)continue;
        if(s.delay>0){s.delay-=FIX;if(s.delay<=0)S.sfx(s.w==='ghost'||s.w==='meteor'?'whoosh':'fire');continue}
        const r=stepShell(s,FIX);if(r){impact(s,r);if(slow&&slow.s===s){slow.done=true;slow.hold=1.3;timeScale=.35}}}
    }
    for(const s of shells)if(s.live&&s.delay<=0){s.trail.push([s.x,s.y]);if(s.trail.length>40)s.trail.shift()}
    // Final-blow check: once only one shell is left and nothing else moves, work out where it lands.
    if(!slow){const live=shells.filter(s=>s.live);
      if(live.length===1&&live[0].delay<=0&&live[0].pred===undefined&&![...players.values()].some(p=>p.tk.falling)&&!crates.some(c=>c.falling))
        live[0].pred=predictFinal(live[0]);
      const s=live.length===1?live[0]:null;
      if(s&&s.pred&&(s.pred.steps-s.n)*FIX<=.9){slow={s,x:s.pred.x,y:s.pred.y,done:false,hold:0};timeScale=.25;S.sfx('whoosh')}}
    if(settled()&&!fx.some(f=>f.k==='boom'&&f.t<.5)){state='settle';stateT=.9}
  }
  else if(state==='settle'){stateT-=dt;if(stateT<=0&&settled()&&!slow)endVolley()}
  else if(state==='over'){stateT-=dt;if(stateT<=0){state='done';S.nextTurn()}}
  // effects
  for(const f of fx){f.t+=dt;if(f.k==='dirt'||f.k==='smoke'){if(f.k==='dirt')f.vy+=G*1.2*dt;f.x+=f.vx*dt;f.y+=f.vy*dt}}
  fx=fx.filter(f=>f.k==='boom'?f.t<.9:f.k==='splash'||f.k==='puff'?f.t<1:f.k==='shieldUp'?f.t<.8:f.t<f.life);
  for(const m of nums)m.t+=dt;nums=nums.filter(m=>m.t<1.6);
  for(const p of pops)p.t+=dtReal;pops=pops.filter(p=>p.t<p.dur);
  shake=Math.max(0,shake-dt*30);
}

/* ---------- drawing ---------- */
function render(c){
  ctx=c;if(!ground)return;if(artDirty)paintGround();
  ctx.save();if(shake>0)ctx.translate(rnd(-shake,shake)*.5,rnd(-shake,shake)*.5);
  if(zoom>.001&&slow){const z=1+.7*zoom,cx=W/2+(slow.x-W/2)*zoom,cy=H/2+(slow.y-H/2)*zoom;ctx.translate(cx,cy);ctx.scale(z,z);ctx.translate(-cx,-cy)}
  // sky (drawn well past the world edges so any screen shape is filled)
  const sk=ctx.createLinearGradient(0,-300,0,H);sk.addColorStop(0,map.sky[0]);sk.addColorStop(.55,map.sky[1]);sk.addColorStop(1,map.sky[2]);
  ctx.fillStyle=sk;ctx.fillRect(-3000,-3000,W+6000,H+3000);
  if(map.sun){const [sx,sy]=map.sun;ctx.beginPath();ctx.arc(W*sx,H*sy,90*K,0,7);ctx.fillStyle='rgba(255,240,200,.18)';ctx.fill();
    ctx.beginPath();ctx.arc(W*sx,H*sy,42*K,0,7);ctx.fillStyle='#fff6d8';ctx.fill()}
  else if(map.night){const mx=W*.82,my=H*.14;ctx.beginPath();ctx.arc(mx,my,60*K,0,7);ctx.fillStyle='rgba(240,240,220,.08)';ctx.fill();
    ctx.beginPath();ctx.arc(mx,my,28*K,0,7);ctx.fillStyle='#ece9d6';ctx.fill();ctx.fillStyle='rgba(0,0,0,.08)';
    for(const [dx,dy,r] of[[-8,-6,6],[9,5,4],[-2,11,3]]){ctx.beginPath();ctx.arc(mx+dx*K,my+dy*K,r*K,0,7);ctx.fill()}}
  for(const [x,y,r] of bg.stars){ctx.globalAlpha=.4+.3*Math.sin(clock*1.5+x);ctx.fillStyle='#fff';ctx.fillRect(x,y,r,r)}ctx.globalAlpha=1;
  for(const [x,y,k] of bg.clouds){const cx=((x+clock*6*k)%(W+400)+W+400)%(W+400)-200;ctx.fillStyle='rgba(255,255,255,.75)';
    for(const [dx,dy,r] of[[0,0,26],[28,-10,30],[58,0,24],[30,8,22]]){ctx.beginPath();ctx.arc(cx+dx*k*K,y+dy*k*K,r*k*K,0,7);ctx.fill()}}
  bg.hills.forEach((pts,i)=>{ctx.beginPath();ctx.moveTo(-3000,H);for(const [x,y] of pts)ctx.lineTo(x,y);ctx.lineTo(W+3000,pts[pts.length-1][1]);ctx.lineTo(W+3000,H);ctx.closePath();ctx.fillStyle=map.hills[i];ctx.fill()});
  // ground beyond the edges continues the edge height
  ctx.fillStyle=map.dirt[1];ctx.fillRect(-3000,ground[0],3000,H*2);ctx.fillRect(W,ground[W],3000,H*2);ctx.fillStyle=map.dirt[2];ctx.fillRect(-3000,H,W+6000,3000);
  ctx.drawImage(art,0,0);
  drawWind();
  if(state==='aim')for(const m of meteorsNext){const y=gAt(m.x),a=.5+.4*Math.sin(clock*8);ctx.globalAlpha=a;ctx.strokeStyle='#ff4a2a';ctx.lineWidth=3;
    ctx.beginPath();ctx.ellipse(m.x,y,METEOR.r*bs(),8,0,0,7);ctx.stroke();
    ctx.globalAlpha=.85;ctx.setLineDash([12,9]);ctx.lineDashOffset=-clock*40;ctx.beginPath();ctx.moveTo(m.x,-20);ctx.lineTo(m.x,y-14);
    ctx.lineWidth=6;ctx.strokeStyle='rgba(255,255,255,.8)';ctx.stroke();ctx.lineWidth=3;ctx.strokeStyle='#e8180c';ctx.stroke();ctx.setLineDash([]);ctx.globalAlpha=a;ctx.strokeStyle='#ff4a2a';
    ctx.fillStyle='rgba(255,74,42,.18)';ctx.beginPath();ctx.ellipse(m.x,y,METEOR.r*bs(),8,0,0,7);ctx.fill();ctx.beginPath();ctx.moveTo(m.x-9,y-9);ctx.lineTo(m.x+9,y+9);ctx.moveTo(m.x+9,y-9);ctx.lineTo(m.x-9,y+9);ctx.stroke();ctx.globalAlpha=1}
  for(const c of crates)drawCrate(c);
  for(const [id,p] of players)drawTank(id,p);
  for(const s of shells)drawShell(s);
  if(map.water)drawWater();
  for(const f of fx)drawFx(f);
  for(const [id,p] of players)drawGhost(id,p);
  for(const m of nums){const a=clamp(1.6-m.t,0,1);if(m.t<0)continue;ctx.globalAlpha=a;ctx.font=`900 ${m.big?30:22}px Barlow,sans-serif`;ctx.textAlign='center';
    ctx.lineWidth=4;ctx.strokeStyle='rgba(0,0,0,.7)';ctx.strokeText(m.v,m.x,m.y-m.t*26);ctx.fillStyle=m.c;ctx.fillText(m.v,m.x,m.y-m.t*26);ctx.globalAlpha=1}
  for(const [id,p] of players)drawTaunt(p);
  ctx.restore();
  // Last seconds of a volley: big countdown.
  if(state==='aim'&&aimLeft<=5&&aimLeft>0){ctx.font=`400 ${90*K}px Bungee,sans-serif`;ctx.textAlign='center';ctx.fillStyle='rgba(255,255,255,.85)';ctx.fillText(String(Math.ceil(aimLeft)),W/2,190*K)}
  if(slow&&!slow.done){ctx.globalAlpha=Math.min(1,zoom*1.5);ctx.font=`400 ${46*K}px Bungee,sans-serif`;ctx.textAlign='center';ctx.lineWidth=8;ctx.strokeStyle='rgba(0,0,0,.6)';
    ctx.strokeText('FINAL BLOW',W/2,150*K);ctx.fillStyle='#ffd23f';ctx.fillText('FINAL BLOW',W/2,150*K);ctx.globalAlpha=1}
  for(const p of pops){const k=p.t/p.dur,inn=Math.min(1,p.t/.14),sc=(inn<1?.4+.75*inn:1.15-Math.min(.15,(p.t-.14)*.6)),a=Math.min(1,(p.dur-p.t)/.25);
    ctx.save();ctx.globalAlpha=a;ctx.translate(W/2,H*.4);ctx.scale(sc,sc);ctx.textAlign='center';ctx.font=`400 ${110*K}px Bungee,sans-serif`;
    ctx.lineWidth=12*K;ctx.strokeStyle='rgba(0,0,0,.55)';ctx.lineJoin='round';ctx.strokeText(p.txt,0,0);ctx.fillStyle=p.color;ctx.fillText(p.txt,0,0);
    if(p.sub){ctx.font=`800 ${30*K}px Barlow,sans-serif`;ctx.lineWidth=6*K;ctx.strokeText(p.sub,0,48*K);ctx.fillStyle='#fff';ctx.fillText(p.sub,0,48*K)}
    ctx.restore()}
  if(state==='over'&&result){ctx.font=`400 ${54*K}px Bungee,sans-serif`;ctx.textAlign='center';ctx.lineWidth=8;ctx.strokeStyle='rgba(0,0,0,.6)';
    const txt=result.winner?`${result.winner} wins!`:'No winner';ctx.strokeText(txt,W/2,150*K);ctx.fillStyle=result.color;ctx.fillText(txt,W/2,150*K)}
}
// The sea, drawn over the ground and tanks so flooded craters and sunk tanks look underwater.
function drawWater(){
  const y=seaY(),wg=ctx.createLinearGradient(0,y,0,H);wg.addColorStop(0,'rgba(40,110,170,.82)');wg.addColorStop(1,'rgba(10,30,70,.95)');
  ctx.fillStyle=wg;ctx.fillRect(-3000,y,W+6000,H+3000);
  ctx.strokeStyle='rgba(190,230,255,.55)';ctx.lineWidth=2;ctx.beginPath();
  for(let x=-200;x<=W+200;x+=8){const yy=y+Math.sin(x/38+clock*1.6)*2.2;x>-200?ctx.lineTo(x,yy):ctx.moveTo(x,yy)}ctx.stroke();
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
  ctx.fillStyle='rgba(255,255,255,.25)';for(let i=0;i<24*K;i++){const px=((i*97+clock*wind*12)%(W+200)+W+200)%(W+200)-100,py=60+(i*53)%(260*K);ctx.fillRect(px,py,6,1.5)}
}
function drawCrate(c){
  const x=c.x,y=c.y;
  if(c.chute){ctx.strokeStyle='rgba(255,255,255,.7)';ctx.lineWidth=1.2;ctx.beginPath();ctx.moveTo(x-10,y-18);ctx.lineTo(x-22,y-48);ctx.moveTo(x+10,y-18);ctx.lineTo(x+22,y-48);ctx.stroke();
    ctx.beginPath();ctx.arc(x,y-48,23,Math.PI,0);ctx.fillStyle='#f2f2f2';ctx.fill();ctx.fillStyle='#ff5a4e';ctx.beginPath();ctx.moveTo(x,y-71);ctx.arc(x,y-48,23,-Math.PI/2-.45,-Math.PI/2+.45);ctx.closePath();ctx.fill()}
  ctx.fillStyle='#b77a3c';ctx.fillRect(x-11,y-20,22,20);ctx.strokeStyle='#6e4520';ctx.lineWidth=2;ctx.strokeRect(x-11,y-20,22,20);
  ctx.beginPath();ctx.moveTo(x-11,y-20);ctx.lineTo(x+11,y);ctx.moveTo(x+11,y-20);ctx.lineTo(x-11,y);ctx.stroke();
  ctx.fillStyle='#fff';ctx.fillRect(x-6,y-12,12,4);ctx.fillRect(x-2,y-16,4,12);
}
function drawTank(id,p){
  const t=tk(p);if(state!=='lobby'&&!t.inRound)return;
  if(!t.alive&&state!=='lobby'&&t.y>seaY()&&map.water)return;   // sunk
  const a=tilt(t),pv=pivot(t),dead=!t.alive&&state!=='lobby';
  const col=dead?'#4a4a4a':p.color;
  // barrel (absolute angle so everyone can read it)
  if(!dead){const b=rad(aimAng(t));ctx.strokeStyle='#1d1f1c';ctx.lineWidth=6;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(pv.x,pv.y);ctx.lineTo(pv.x+Math.cos(b)*22,pv.y-Math.sin(b)*22);ctx.stroke();
    ctx.strokeStyle=col;ctx.lineWidth=2.5;ctx.stroke()}
  ctx.save();ctx.translate(t.x,t.y);ctx.rotate(a);
  // team flag on an antenna
  if(teamsOn()&&t.team>=0&&!dead){ctx.strokeStyle='#ddd';ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(-10,-13);ctx.lineTo(-10,-30);ctx.stroke();
    ctx.fillStyle=TEAMS[t.team].color;ctx.beginPath();ctx.moveTo(-10,-30);ctx.lineTo(1,-26.5);ctx.lineTo(-10,-23);ctx.closePath();ctx.fill()}
  ctx.fillStyle='#1d1f1c';ctx.beginPath();ctx.roundRect(-18,-8,36,9,4.5);ctx.fill();          // treads
  ctx.fillStyle='#3a3d38';for(let i=-13;i<=13;i+=6.5){ctx.beginPath();ctx.arc(i,-3.5,2.4,0,7);ctx.fill()}
  // hull (team colour in team games), turret (the player's own colour)
  ctx.fillStyle=!dead&&teamsOn()&&t.team>=0?TEAMS[t.team].color:col;ctx.beginPath();ctx.moveTo(-16,-7);ctx.lineTo(16,-7);ctx.lineTo(12,-14);ctx.lineTo(-12,-14);ctx.closePath();ctx.fill();
  ctx.fillStyle=col;ctx.beginPath();ctx.arc(0,-12,8,Math.PI,0);ctx.fill();if(teamsOn()&&!dead){ctx.lineWidth=1.5;ctx.strokeStyle='rgba(0,0,0,.45)';ctx.stroke()}
  ctx.fillStyle='rgba(255,255,255,.25)';ctx.fillRect(-11,-13,22,2);
  ctx.restore();
  if(t.shielded&&!dead){const k=fx.find(f=>f.k==='shieldUp'&&f.id===id),s=k?Math.min(1,k.t*3):1;
    ctx.beginPath();ctx.arc(t.x,t.y-10,30*s,0,7);ctx.fillStyle='rgba(127,211,255,.18)';ctx.fill();ctx.lineWidth=2.5;ctx.strokeStyle=`rgba(127,211,255,${.6+.3*Math.sin(clock*6)})`;ctx.stroke()}
  if(dead){if(Math.random()<.3)fx.push({k:'smoke',x:t.x+rnd(-4,4),y:t.y-14,vx:rnd(-6,6),vy:-rnd(20,35),t:0,life:1.4});}
  // name, health bar, ready tick
  const y=t.y-36-(teamsOn()?8:0);ctx.textAlign='center';ctx.font='800 15px Barlow,sans-serif';ctx.lineWidth=4;ctx.strokeStyle='rgba(0,0,0,.65)';
  const label=(state==='aim'&&t.alive&&t.ready?'✓ ':'')+p.name+(p.away?' (away)':'');
  ctx.strokeText(label,t.x,y-8);ctx.fillStyle=dead?'#999':state==='aim'&&t.ready?'#8fe36b':teamsOn()&&t.team>=0?TEAMS[t.team].color:'#fff';ctx.fillText(label,t.x,y-8);
  if(state!=='lobby'&&!dead){ctx.fillStyle='rgba(0,0,0,.6)';ctx.fillRect(t.x-20,y-2,40,6);ctx.fillStyle=t.hp>60?'#8fe36b':t.hp>30?'#ffd23f':'#ff4338';ctx.fillRect(t.x-19,y-1,38*t.hp/100,4)}
}
// Knocked-out players float along the top of the sky as ghosts, with their bomb hanging under them when armed.
function drawGhost(id,p){
  const t=tk(p);if(!t.inRound||t.alive||state==='lobby'||state==='over'||state==='done'||state==='intro')return;
  const x=clamp(t.gx,0,1)*W,y=ghostY()+Math.sin(clock*2+x)*4,ready=t.gCd===0;
  ctx.globalAlpha=ready?.85:.4;
  ctx.fillStyle='#f4f1ff';ctx.beginPath();ctx.arc(x,y-6,13,Math.PI,0);ctx.lineTo(x+13,y+10);
  for(let i=0;i<4;i++){const xx=x+13-i*26/4;ctx.quadraticCurveTo(xx-3.25,y+(i%2?14:5),xx-6.5,y+10)}ctx.closePath();ctx.fill();
  ctx.fillStyle=p.color;ctx.beginPath();ctx.arc(x-5,y-7,2.6,0,7);ctx.arc(x+5,y-7,2.6,0,7);ctx.fill();
  ctx.font='800 13px Barlow,sans-serif';ctx.textAlign='center';ctx.fillStyle=p.color;ctx.fillText(p.name,x,y-24);
  if(t.gArm&&state==='aim'){ctx.fillStyle='#222';ctx.beginPath();ctx.arc(x,y+22,6,0,7);ctx.fill();ctx.strokeStyle=p.color;ctx.lineWidth=2;ctx.stroke()}
  ctx.globalAlpha=1;
}
function drawTaunt(p){
  const t=tk(p);if(!t.taunt)return;const a=clamp((2.6-t.taunt.t)*3,0,1)*clamp(t.taunt.t*6,0,1);
  const ghost=!t.alive&&state!=='lobby',x=ghost?clamp(t.gx,0,1)*W:t.x,y=ghost?ghostY()-36:t.y-(teamsOn()?84:74);
  const txt=TAUNTS[t.taunt.i]||'';ctx.font='800 16px Barlow,sans-serif';const w=ctx.measureText(txt).width+18;
  ctx.globalAlpha=a;ctx.fillStyle='#fff';ctx.beginPath();ctx.roundRect(x-w/2,y-26,w,26,9);ctx.fill();
  ctx.beginPath();ctx.moveTo(x-6,y);ctx.lineTo(x+6,y);ctx.lineTo(x,y+8);ctx.closePath();ctx.fill();
  ctx.fillStyle='#14161a';ctx.textAlign='center';ctx.fillText(txt,x,y-8);ctx.globalAlpha=1;
}
function drawShell(s){
  if(!s.live&&!s.trail.length)return;
  if(s.trail.length>1){ctx.strokeStyle=s.color;ctx.lineCap='round';
    for(let i=1;i<s.trail.length;i++){ctx.globalAlpha=i/s.trail.length*.7;ctx.lineWidth=s.w==='meteor'?10*i/s.trail.length+2:s.w==='big'?5:3;ctx.beginPath();ctx.moveTo(...s.trail[i-1]);ctx.lineTo(...s.trail[i]);ctx.stroke()}ctx.globalAlpha=1}
  if(!s.live){s.trail.shift();return}
  if(s.delay>0)return;
  if(s.y<-20){   // above the top of the screen: a marker at the top edge
    ctx.fillStyle=s.color;ctx.beginPath();ctx.moveTo(s.x,-14);ctx.lineTo(s.x-8,0);ctx.lineTo(s.x+8,0);ctx.closePath();ctx.fill();return}
  if(s.w==='meteor'){ctx.beginPath();ctx.arc(s.x,s.y,22,0,7);ctx.fillStyle='rgba(255,120,40,.28)';ctx.fill();
    ctx.beginPath();ctx.arc(s.x,s.y,10,0,7);ctx.fillStyle='#5a3a2a';ctx.fill();ctx.lineWidth=3;ctx.strokeStyle='#ffb347';ctx.stroke();return}
  const r=s.w==='big'?7.5:s.w==='triple'?3.5:s.w==='ghost'?6:4.5;
  ctx.beginPath();ctx.arc(s.x,s.y,r*2,0,7);ctx.fillStyle='rgba(255,220,150,.25)';ctx.fill();
  ctx.beginPath();ctx.arc(s.x,s.y,r,0,7);ctx.fillStyle=s.w==='dirt'?'#8a5a32':s.w==='ghost'?'#222':s.w==='roller'?'#c9c9c9':'#fff';ctx.fill();ctx.lineWidth=2;ctx.strokeStyle=s.color;ctx.stroke();
  if(s.w==='roller'){const a=s.x/r;ctx.beginPath();ctx.moveTo(s.x,s.y);ctx.lineTo(s.x+Math.cos(a)*r,s.y+Math.sin(a)*r);ctx.stroke()}
}
function drawFx(f){
  if(f.k==='boom'){const k=f.t/.9,r=f.r*(.4+k*.9);
    ctx.globalAlpha=1-k;ctx.beginPath();ctx.arc(f.x,f.y,r,0,7);ctx.fillStyle='#ffb347';ctx.fill();
    ctx.beginPath();ctx.arc(f.x,f.y,r*.6,0,7);ctx.fillStyle='#fff3c4';ctx.fill();
    ctx.lineWidth=3;ctx.strokeStyle=f.c;ctx.beginPath();ctx.arc(f.x,f.y,f.r*(.6+k*1.2),0,7);ctx.stroke();ctx.globalAlpha=1}
  else if(f.k==='splash'){const k=f.t;ctx.globalAlpha=Math.max(0,1-k);ctx.fillStyle='#cdeeff';
    for(let i=-3;i<=3;i++){const h=(26-Math.abs(i)*5)*Math.sin(Math.min(1,k*1.6)*Math.PI);ctx.fillRect(f.x+i*5-1.5,f.y-h,3,h)}
    ctx.strokeStyle='#cdeeff';ctx.lineWidth=2;ctx.beginPath();ctx.ellipse(f.x,f.y,8+k*40,3+k*6,0,0,7);ctx.stroke();ctx.globalAlpha=1}
  else if(f.k==='puff'){ctx.globalAlpha=Math.max(0,1-f.t);ctx.fillStyle='#a07040';for(let i=0;i<6;i++){const a=i/6*Math.PI*2;ctx.beginPath();ctx.arc(f.x+Math.cos(a)*f.t*40,f.y-20+Math.sin(a)*f.t*20,8*(1-f.t)+2,0,7);ctx.fill()}ctx.globalAlpha=1}
  else if(f.k==='dirt'){ctx.globalAlpha=1-f.t/f.life;ctx.fillStyle='#6b4528';ctx.fillRect(f.x-2,f.y-2,4,4);ctx.globalAlpha=1}
  else if(f.k==='smoke'){ctx.globalAlpha=(1-f.t/f.life)*.5;ctx.fillStyle='#555';ctx.beginPath();ctx.arc(f.x,f.y,4+f.t*6,0,7);ctx.fill();ctx.globalAlpha=1}
}
function view(){return{x:0,y:-10,w:W,h:H+10}}

/* ---------- phone input ---------- */
function onCtl(id,c){
  const p=players.get(id);if(!p||!c||typeof c!=='object')return;const t=tk(p);
  // taunts: any time during a round (a new counter = a new taunt), at most one every 1.5 s
  if(Array.isArray(c.tt)&&c.tt[1]!==t.tauntK){t.tauntK=c.tt[1];
    if(state!=='lobby'&&t.inRound&&clock-t.tauntAt>1.5&&TAUNTS[c.tt[0]]){t.taunt={i:c.tt[0]|0,t:0};t.tauntAt=clock;S.sfx('tap')}}
  if(+c.s!==t.seq)return;   // the phone hasn't caught up with a new round's aim yet
  if(state!=='aim'||!t.inRound){t.drive=0;return}
  if(!t.alive){   // ghost
    if(typeof c.gx==='number'&&isFinite(c.gx))t.gx=clamp(c.gx,0,1);
    t.gArm=t.gCd===0&&c.gb===volley;return}
  if(typeof c.a==='number'&&isFinite(c.a))t.ang=clamp(Math.round(c.a),-60,240);   // fitted to the slope when drawn and fired (aimAng)
  if(typeof c.p==='number'&&isFinite(c.p))t.pow=clamp(c.p,.05,1);
  if(typeof c.w==='string'&&WP[c.w])t.wpn=c.w;
  t.drive=c.d===1||c.d===-1?c.d:0;
  const r=c.ok===volley;if(r!==t.ready){t.ready=r;S.banner();S.push()}
}

/* ---------- what screens and phones show ---------- */
const secs=()=>Math.max(0,Math.ceil(aimLeft));
function bannerAll(){
  const n=[...players.values()].filter(p=>p.tk.alive&&!p.away),r=n.filter(p=>p.tk.ready).length;
  const windTile={l:'Wind',v:wind?`${Math.abs(wind)}`:'Calm',arrow:wind?(wind>0?0:Math.PI):null};
  const left=teamsOn()?{l:'Tanks left',v:TEAMS.map((tm,i)=>n.filter(p=>p.tk.team===i).length).join(' v ')}:{l:'Tanks left',v:`${aliveIds().length}`};
  if(state==='aim')return{title:`Aim! ${secs()}s`,color:'#fff',sub:`${r} of ${n.length} ready${meteorsNext.length?` · ☄ ${meteorsNext.length} meteor${meteorsNext.length>1?'s':''} incoming!`:' · drag back on your phone, then Ready'}`,stats:[windTile,left],meter:aimLeft/T.time};
  if(state==='fly'||state==='settle')return{title:slow&&!slow.done?'Final blow…':'Fire!',color:'#ffd23f',sub:'Shells in the air…',stats:[windTile,left],meter:0};
  if(state==='intro')return{title:`Round ${roundNo}`,color:'#fff',sub:`${map.name} · tanks rolling in…${map.water?' Don’t sink!':''}`,stats:null,meter:0};
  if(state==='over'&&result)return{title:result.winner?`${result.winner} wins the round`:'No winner',color:result.color,sub:'',stats:null,meter:0};
  return{title:'',sub:'',color:'',stats:null};
}
function standings(){
  const tw=p=>teamsOn()&&p.tk.team>=0?teamWins[p.tk.team]:0;
  return[...players.values()].sort((a,b)=>tw(b)-tw(a)||b.tk.wins-a.tk.wins||b.tk.dmg-a.tk.dmg)}
function scores(){
  const rows=standings(),final=matchOver();
  let sub=`${T.rounds-roundNo} round${T.rounds-roundNo===1?'':'s'} to go`,title;
  if(teamsOn()){
    const [a,b]=teamWins,lead=a===b?-1:a>b?0:1;
    if(final){if(lead<0){const dm=[0,1].map(i=>rows.filter(p=>p.tk.team===i).reduce((s,p)=>s+p.tk.dmg,0)),tb=dm[0]>=dm[1]?0:1;
        title=`${TEAMS[tb].name} wins the match!`;sub=`Tied ${a}–${b} on rounds; ${TEAMS[tb].name} did more damage`}
      else{title=`${TEAMS[lead].name} wins the match!`;sub=`${Math.max(a,b)}–${Math.min(a,b)} in rounds`}}
    else{title=result&&result.winner?`Round ${roundNo}: ${result.winner} wins`:`Round ${roundNo}: no winner`;sub=`Red ${a} – ${b} Blue · `+sub}
    return{title,sub,next:final?'Play again':'Next round',cols:['Team','Wins','Damage','K.O.s'],
      rows:rows.map(p=>({name:p.name,color:p.color,vals:[p.tk.team>=0?TEAMS[p.tk.team].name.split(' ')[0]:'–',p.tk.wins,p.tk.dmg,p.tk.kos]}))};
  }
  if(final&&rows.length){const best=rows[0].tk.wins,top=rows.filter(p=>p.tk.wins===best);
    sub=top.length>1?`Tied on ${best} wins: ${top.map(p=>p.name).join(' & ')} (most damage first)`:`${rows[0].name} wins the match with ${best} round${best===1?'':'s'}`}
  title=final?(rows.length?`${rows[0].name} wins the match!`:'Match over'):result&&result.winner?`Round ${roundNo}: ${result.winner} wins`:`Round ${roundNo}: no winner`;
  return{title,sub,next:final?'Play again':'Next round',cols:['Wins','Damage','K.O.s'],
    rows:rows.map(p=>({name:p.name,color:p.color,vals:[p.tk.wins,p.tk.dmg,p.tk.kos]}))};
}
// A small picture of the map for a ghost's phone: ground heights (0–99 from the top) and where the tanks are.
function miniMap(){
  const h=[];for(let i=0;i<=48;i++)h.push(Math.round(gAt(i/48*W)/H*99));
  return{h,sea:map.water?Math.round(map.water*99):0,tk:[...players.values()].filter(p=>p.tk.alive).map(p=>[+(p.tk.x/W).toFixed(3),p.color])};
}
function phoneView(id){
  const p=id&&players.get(id),t=p&&p.tk;
  if(S.phase==='lobby')return{t:'You’re in!',s:teamsOn()&&t&&t.team>=0?`You’re on the ${TEAMS[t.team].name}. Waiting to start.`:'Waiting to start.'};
  if(!p)return{t:'Hang tight',s:'You’ll join next round.'};
  const team=teamsOn()&&t.team>=0?`${TEAMS[t.team].name} · `:'';
  if(S.phase==='done'){const final=matchOver(),r=standings(),place=r.indexOf(p)+1;
    if(teamsOn()){const sc=scores();return{t:final?sc.title:result&&result.winner?`${result.winner} wins the round`:'Round over',s:sc.sub}}
    return final?{t:place===1?'You win the match!':'Match over',s:`${t.wins} round win${t.wins===1?'':'s'} · ${['','1st','2nd','3rd'][place]||place+'th'} place`}
      :{t:result&&result.winner===p.name?'You won the round!':'Round over',s:`${t.wins} round win${t.wins===1?'':'s'} so far`}}
  if(!t.inRound)return{t:'Next round',s:'You’ll roll in when the next round starts. Watch the big screen!'};
  const windTxt=wind?` · wind ${Math.abs(wind)} ${wind>0?'→':'←'}`:'';
  if(!t.alive){
    const sl={seq:t.seq,turn:volley,ghost:true,gx:t.gx,gcd:t.gCd,gon:T.ghost>0,wind,mini:state==='aim'?miniMap():null};
    if(state==='aim')return{t:'Ghost!',s:t.gCd?`${team}Your bomb recharges next volley${windTxt}`:`${team}Slide along the sky, arm your bomb${windTxt}`,a:true,sl};
    return{t:'Ghost',s:`${team}Watch the big screen`,sl};
  }
  const [lo,hi]=aimRange(t);
  const wp=WEAPONS.map(w=>[w.k,w.name,w.k==='shield'?(t.shieldCd?-2:-1):w.ammo?(t.ammo[w.k]||0):-1]);   // −1 = unlimited, −2 = recharging
  const sl={ang:t.ang,pow:t.pow,lo,hi,seq:t.seq,turn:volley,fuel:T.fuel?t.fuel/(T.fuel*K):0,drive:T.fuel>0,ready:t.ready,wind,w:t.wpn,wp};
  if(state==='aim')return{t:t.ready?'Ready!':'Aim!',s:`${team}${secs()}s left · ${t.hp} health${windTxt}${meteorsNext.length?` · ☄ ${meteorsNext.length} meteor${meteorsNext.length>1?'s':''}!`:''}`,a:true,sl};
  if(state==='intro')return{t:`Round ${roundNo}`,s:`${team}${map.name} · get ready to aim.`,sl};
  return{t:t.shielded?'Shield up!':'Fire!',s:`${team}Watch the big screen · ${t.hp} health`,sl};
}

/* ---------- round control (shell) ---------- */
// All return true: the game runs its own intro and volleys, then calls S.allTurn() / S.nextTurn().
function teeOff(){roundNo=1;teamWins=[0,0];for(const p of players.values()){const t=tk(p);t.wins=0;t.dmg=0;t.kos=0}
  if(teamsOn()&&[...players.values()].some(p=>p.tk.team<0))assignTeams();startRound();return true}
function newRound(){
  if(matchOver())return teeOff();
  roundNo++;startRound();return true;
}
function resetRound(){if(S.phase==='lobby'){regenerate();return false}for(const p of players.values())p.tk.inRound=false;startRound();return true}
function regenerate(){state='lobby';meteorsNext=[];pops=[];newMap();shells=[];crates=[];fx=[];nums=[];wind=0;slow=null;timeScale=1;zoom=0;
  for(const p of players.values())if(p.tk)p.tk.team=-1;if(teamsOn())assignTeams();placeAll()}
function toLobby(){regenerate()}

regenerate();
return{
  words:{start:'Start battle',reset:'Restart round',newRound:'Skip round',resetToast:'Round restarted'},
  layout:'sling',layoutOpts:()=>({}),
  tunables,setup:SETUP,setTune:(k,v)=>{if(!(k in T))return;const was=T[k];T[k]=v;if((k==='map'||k==='teams')&&was!==v&&state==='lobby')regenerate()},
  get W(){return W},get H(){return H},view,render,update,newPlayer,pickNext:()=>null,onInput:()=>{},onCtl,
  teeOff,newRound,resetRound,regenerate,toLobby,
  round:()=>`${roundNo}`,info:()=>state==='lobby'?'Tanks':`Round ${roundNo}/${T.rounds}`,hudLabel:()=>`Round ${roundNo}/${T.rounds}`,
  barInfo:()=>state==='lobby'?{t:'Tanks',s:(T.map?map.name:'Random maps')+(teamsOn()?' · 2 teams':'')}:{t:`Round ${roundNo}`,s:`of ${T.rounds}${volley?` · volley ${volley}`:''}`},
  chip:p=>{const t=p.tk,w=t.wins?' '+'🏆'.repeat(Math.min(t.wins,5)):'',tm=teamsOn()&&t.team>=0?(t.team?'🔵 ':'🔴 '):'';
    if(S.phase==='lobby')return{text:tm+(teamsOn()&&t.team>=0?TEAMS[t.team].name:'ready to roll'),done:false};
    return{text:tm+(!t.inRound?'next round':t.alive?`${t.hp}♥${state==='aim'&&t.ready?' ✓':''}`:'👻 ghost')+w,done:t.inRound&&!t.alive}},
  banner:bannerAll,bannerAll,scores,phoneView,
  _debug:{get state(){return state},get shells(){return shells},get ground(){return ground},gAt,fire,get wind(){return wind},set wind(v){wind=v},T,
    get map(){return map},MAPS,get crates(){return crates},get K(){return K},get slow(){return slow},get meteorsNext(){return meteorsNext},dropCrate,predictFinal,teamWins:()=>teamWins}
};
};
