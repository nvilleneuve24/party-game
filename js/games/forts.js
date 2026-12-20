/* Forts — game 3. Build a fort out of toy blocks, put your toy soldiers on and in it, then take turns knocking the
   other side's soldiers over with a catapult. Side view with real block physics: Planck.js (js/lib, a 2D physics
   engine) makes blocks stack, tip, slide and fall. Two sides: Green army (left) and Tan army (right), 1v1 up to 4v4.

   Flow: lobby → BUILD (everyone at once and in secret, on their phone's build pad; shell phase 'setup') → reveal
   (the curtains lift) → settle (gravity switches on; shaky builds sag) → turns: the sides take turns and teammates
   rotate; the shooter drags back on the phone's slingshot pad and taps Fire → the ball flies, blocks tumble → when
   everything is still, next turn → a side with no soldiers standing loses (or, with a shot limit, when both sides
   are out of shots the side with more soldiers standing wins).
   A soldier is out when he tips over (past ~50°), takes a hard hit (the ball, a falling block, a long fall), or
   leaves the table.

   Building rules (the host decides; the phone's build pad previews the simple ones):
     - pieces snap to a grid of half-block cells inside your side's building area;
     - no overlaps; every piece rests on the floor or on a flat piece (not on a roof or a soldier);
     - every soldier needs a clear view of the sky (nothing above him) or of the enemy side (nothing between him and
       the enemy along one of his two rows), so he can always be reached. A block that would seal one in is refused;
     - you can take back only your own pieces, and only when nothing sits on them.
   A side with no players (one player on their own) gets a robot-built fort, for target practice.

   Same module interface as golf (see js/games/golf.js), plus:
     layout        a getter: 'build' while building, otherwise 'sling'.
     sharedMap()   while building: the build pad's data for phones {k:'build',seq,C,R,types,bp:[pieces per side],pc}.
     onSetupInput(id,m)  {kind:'ops', b: build number, ops:[{n,k:'place',t,c,r} | {n,k:'remove',id} | {n,k:'done',v}]}
                   n counts up on each phone; the host applies each n once, in order, and reports the last one back
                   (bd.ack). Only a phone's latest message is kept, so this way quick taps can't get lost.
     onCtl(id,c)   the shooter's slingshot {a angle°, p power, ok = shot number once Fire is tapped, s = aim reset} + taunts. */
window.Games=window.Games||{};
Games.forts=function(S){
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const rnd=(a,b)=>a+Math.random()*(b-a);
const pick=a=>a[Math.floor(Math.random()*a.length)];
const shuffle=a=>{for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a};
const PL=window.planck;
// World units are metres, y up (the physics engine's way); drawn at PPM canvas units per metre, y flipped.
// One grid cell is half a block: a cube is 2×2 cells = 1 m.
const CELL=.5,PPM=30,STEP=1/60,GRAV=10;
// Piece shapes, in cells. sup: something can rest on its top. Brick and plank come in two turns (lying / standing).
const TYPES=[
  {k:'cube', w:2,h:2,sh:'rect',sup:1},
  {k:'brick',w:4,h:2,sh:'rect',sup:1},
  {k:'brick',w:2,h:4,sh:'rect',sup:1},
  {k:'plank',w:8,h:1,sh:'rect',sup:1},
  {k:'plank',w:1,h:8,sh:'rect',sup:1},
  {k:'roof', w:4,h:2,sh:'tri', sup:0},
  {k:'man',  w:1,h:2,sh:'man', sup:0},
];
const KINDS=[['cube','Cube',[0]],['brick','Brick',[1,2]],['plank','Plank',[3,4]],['roof','Roof',[5]],['man','Soldier',[6]]];
const MAN_T=6;
// Pieces for a side with one player; bigger sides get more (TEAM_F) and a wider building area (COLS).
const BASE={cube:10,brick:8,plank:4,roof:2};
const TEAM_F=[1,1.7,2.3,2.9],MEN=[4,6,8,10],COLS=[20,28,34,40];
const TEAMS=[
  {name:'Green army',short:'Green',color:'#8fd16a',man:'#4f8f35',dark:'#2c5a1c',cloth:'#3d7a2c'},
  {name:'Tan army',  short:'Tan',  color:'#e6be80',man:'#c7a062',dark:'#76572a',cloth:'#9b7443'}];
const BLOCK_COLS=['#d9a566','#c48a4e','#d24b3e','#3d78c9','#e9bd3c'];
const TAUNTS=['Missed me!','Oops…','Nice shot!','Bye bye!','Ha ha!','Not again!'];   // same order as the phone's taunt buttons (party.js)
const pct=v=>`${Math.round(v*100)}%`;
const tunables=[
  {key:'btime',label:'Build time',desc:'Building ends early once everyone taps Done.',min:60,max:600,step:30,def:180,menu:false,fmt:v=>`${Math.floor(v/60)}:${String(v%60).padStart(2,'0')}`,su:{type:'choice',opts:[[120,'2 min'],[180,'3 min'],[300,'5 min']]}},
  {key:'blocks',label:'Blocks',desc:'How many blocks each side gets to build with.',min:.5,max:2,step:.1,def:1,menu:false,fmt:pct,su:{type:'choice',opts:[[.7,'Fewer'],[1,'Normal'],[1.4,'More']]}},
  {key:'shots',label:'Shots per side',desc:'When both sides run out, most soldiers standing wins.',min:0,max:40,step:1,def:12,menu:false,fmt:v=>v?`${v}`:'no limit',su:{type:'choice',opts:[[8,'8'],[12,'12'],[20,'20'],[0,'No limit']]}},
  {key:'time',label:'Time to aim',desc:'The catapult fires by itself when this runs out.',min:10,max:60,step:5,def:30,fmt:v=>`${v} s`,su:{type:'choice',opts:[[20,'20 s'],[30,'30 s'],[45,'45 s']]}},
  {key:'guide',label:'Aim guide',desc:'A dotted line on the big screen showing where the shot starts off.',min:0,max:2,step:1,def:1,menu:false,fmt:v=>['off','short','long'][v]||'short',su:{type:'choice',opts:[[0,'Off'],[1,'Short'],[2,'Long']]}},
  {key:'power',label:'Throw power',min:.7,max:1.4,step:.05,def:1,fmt:pct},
  {key:'ball',label:'Ball weight',desc:'Heavier = knocks blocks around more.',min:.4,max:3,step:.1,def:1,fmt:pct},
  {key:'tough',label:'Soldier toughness',desc:'How hard a hit it takes to knock a soldier out.',min:.4,max:3,step:.1,def:1,fmt:pct},
];
const SETUP=['btime','blocks','shots','time','guide'];
const T={};for(const t of tunables)T[t.key]=t.def;
const players=S.players;

// state: 'lobby' | 'build' | 'reveal' (curtains lift) | 'settle' (gravity on) | 'aim' | 'fly' | 'wait' | 'over' | 'done'
let state='lobby',stateT=0,clock=0,buildSeq=0,buildLeft=0,doneHold=0,shotNo=0,aimLeft=0,lastSec=-1,battleNo=1;
let C=20,R=20,Zw=10,GAP=14,WM=36,W=1100,H=500,GY=460,zx=[1.4,25.4],catX=[13.6,23.2],lobbySig='';
let grid=null,robot=[false,false],slotN=0,pieceN=0;
let world=null,bodies=[],men=[],ball=null,ballI=null,acc=0,flyT=0,settleT=0,knock=0,knockBall=0,lastKnock=0;
let shooter=null,nextTeam=0,ptr=[0,0],shotsUsed=[0,0],result=null,wins=[0,0],curtain=1,armT=[9,9];
let fx=[],nums=[],pops=[];
let ctx=null;

/* ---------- sides ---------- */
const teamPlayers=t=>[...players].filter(([,p])=>p.fs&&p.fs.team===t);
const here=t=>teamPlayers(t).filter(([,p])=>!p.away);
function newPlayer(p){
  const o=p.fs;
  p.fs={slot:o?o.slot:slotN++,team:o?o.team:-1,wins:o?o.wins:0,kos:o?o.kos:0,shots:o?o.shots:0,
    tray:o&&state==='build'?o.tray:{cube:0,brick:0,plank:0,roof:0,man:0},done:false,opN:o&&o.opSeq===buildSeq?o.opN:0,opSeq:buildSeq,
    note:null,noteK:o?o.noteK||0:0,seq:o?o.seq+1:1,ang:o?o.ang:50,pow:o?o.pow:.65,tauntK:o?o.tauntK:null,taunt:null,tauntAt:-9};
  // (the shell adds the player to the list right after this, so pick the smaller side directly)
  if(p.fs.team<0&&state!=='lobby'){const n0=teamPlayers(0).length,n1=teamPlayers(1).length;p.fs.team=n0<=n1?0:1;
    // joined while building: a small handful of pieces and one soldier of their own
    if(state==='build')p.fs.tray={cube:3,brick:2,plank:1,roof:0,man:1};
    if(robot[p.fs.team]&&state==='build')robot[p.fs.team]=false}
}
// Split everyone into two even sides at random.
function assignTeams(){shuffle([...players.values()]).forEach((p,i)=>{p.fs.team=i%2})}
// Newcomers join the smaller side.
function fixTeams(){for(const p of players.values())if(p.fs&&p.fs.team<0){const n0=teamPlayers(0).length,n1=teamPlayers(1).length;p.fs.team=n0<=n1?0:1}}
const teamSize=()=>Math.max(1,teamPlayers(0).length,teamPlayers(1).length);

/* ---------- the battlefield: two building areas, a gap, a catapult in front of each fort ---------- */
function setLayout(){
  const n=clamp(teamSize(),1,4);C=COLS[n-1];R=n<=2?20:24;Zw=C*CELL;GAP=Math.max(14,Zw*.8+6);
  const M=1.4;WM=2*M+2*Zw+GAP;zx=[M,M+Zw+GAP];catX=[zx[0]+Zw+2.2,zx[1]-2.2];
  const asp=clamp(S.aspect?+S.aspect()||2:2,1.6,2.6);W=Math.round(WM*PPM);H=Math.round(W/asp);
  const floor=Math.round(1.2*PPM),need=Math.round((R*CELL+3)*PPM)+floor;if(H<need)H=need;GY=H-floor;
}
const X=x=>x*PPM,Y=y=>GY-y*PPM;
const launchPt=t=>({x:catX[t]+(t?-.2:.2),y:2.5});
const aimRange=t=>t?[95,175]:[5,85];
// Full-power throw speed: enough to reach the back of the enemy fort at 45°, with some to spare.
const vmax=()=>Math.sqrt(GRAV*(GAP-2.2+Zw)*1.3)*T.power;

/* ---------- building grid (one per side) ---------- */
function newGrid(){grid=[0,1].map(()=>({pieces:new Map(),occ:new Int32Array(C*R)}))}
const at=(g,c,r)=>c<0||r<0||c>=C||r>=R?-1:g.occ[r*C+c];   // 0 = empty, piece id, −1 = outside
function fill(g,pc,v){const ty=TYPES[pc.t];for(let dc=0;dc<ty.w;dc++)for(let dr=0;dr<ty.h;dr++)g.occ[(pc.r+dr)*C+pc.c+dc]=v}
function free(g,t,c,r){const ty=TYPES[t];if(c<0||r<0||c+ty.w>C||r+ty.h>R)return false;
  for(let dc=0;dc<ty.w;dc++)for(let dr=0;dr<ty.h;dr++)if(g.occ[(r+dr)*C+c+dc]!==0)return false;return true}
function supported(g,t,c,r){if(r===0)return true;const ty=TYPES[t];
  for(let dc=0;dc<ty.w;dc++){const id=at(g,c+dc,r-1);if(id>0){const u=g.pieces.get(id);if(u&&TYPES[u.t].sup)return true}}return false}
// Can a soldier standing at column c, rows r and r+1 be reached? Clear sky above, or a clear row to the enemy side.
function openMan(g,team,c,r){
  let sky=true;for(let y=r+2;y<R;y++)if(g.occ[y*C+c]!==0){sky=false;break}if(sky)return true;
  const d=team===0?1:-1;
  for(const y of [r,r+1]){let ok=true;for(let x=c+d;x>=0&&x<C;x+=d)if(g.occ[y*C+x]!==0){ok=false;break}if(ok)return true}
  return false;
}
const slotName=s=>{for(const p of players.values())if(p.fs&&p.fs.slot===s)return p.name;return 'a teammate'};
// Why this piece can't go here ('' = it can).
function placeErr(team,t,c,r,slot){
  const g=grid[team],ty=TYPES[t];if(!ty)return 'Unknown piece.';
  if(c<0||r<0||c+ty.w>C||r+ty.h>R)return 'That’s outside your building area.';
  if(!free(g,t,c,r))return 'Something’s already there.';
  if(!supported(g,t,c,r))return ty.sh==='man'?'Soldiers stand on the floor or on a flat block.':'It needs something flat underneath it.';
  if(ty.sh==='man')return openMan(g,team,c,r)?'':'Soldiers need a clear view of the sky or the enemy side.';
  fill(g,{t,c,r},-2);let bad=null;
  for(const pc of g.pieces.values())if(pc.t===MAN_T&&!openMan(g,team,pc.c,pc.r)){bad=pc;break}
  fill(g,{t,c,r},0);
  if(bad)return `That would seal in ${bad.slot===slot?'your':bad.slot<0?'a':slotName(bad.slot)+'’s'} soldier. Leave him a view of the sky or the enemy side.`;
  return '';
}
function addPiece(team,t,c,r,slot){
  const ty=TYPES[t],g=grid[team];
  const col=ty.k==='roof'?pick(['#d24b3e','#3d78c9']):ty.k==='plank'?pick(['#dcb27a','#cf9f63']):pick(BLOCK_COLS);
  const pc={id:++pieceN,t,c,r,slot,col,ch:ty.k==='cube'?'ABCDEFGHKMNPRSTXYZ'[Math.floor(Math.random()*18)]:''};
  g.pieces.set(pc.id,pc);fill(g,pc,pc.id);return pc;
}
function removeErr(team,id,slot){
  const g=grid[team],pc=g.pieces.get(id);if(!pc)return 'That piece is already gone.';
  if(pc.slot!==slot)return `That’s ${pc.slot<0?'the robot':slotName(pc.slot)}’s piece. You can only take back your own.`;
  const ty=TYPES[pc.t];for(let dc=0;dc<ty.w;dc++)if(at(g,pc.c+dc,pc.r+ty.h)>0)return 'Take off what’s on top of it first.';
  return '';
}
function delPiece(team,id){const g=grid[team],pc=g.pieces.get(id);fill(g,pc,0);g.pieces.delete(id);return pc}
// Dropped in from the top at column c: falls until it lands on something flat (−1 if it can't go in there).
function dropRow(team,t,c){
  const g=grid[team],ty=TYPES[t];let r=R-ty.h;if(!free(g,t,c,r))return -1;
  while(r>0&&!supported(g,t,c,r)&&free(g,t,c,r-1))r--;return supported(g,t,c,r)?r:-1;
}
// Put a soldier somewhere legal, preferring high spots (unplaced soldiers at the end of building, robot forts).
// Spots away from other soldiers score higher, and so do spots with blocks around them (some cover).
function autoMan(team,slot){
  let best=null,bs=-1;const g=grid[team],others=[...g.pieces.values()].filter(pc=>pc.t===MAN_T);
  for(let c=0;c<C;c++)for(let r=0;r<=R-2;r++){if(placeErr(team,MAN_T,c,r,slot))continue;
    let s=rnd(0,6)+Math.min(4,others.reduce((m,o)=>Math.min(m,Math.abs(o.c-c)+Math.abs(o.r-r)*.5),9));
    for(const [dc,dr] of [[-1,0],[1,0],[-1,1],[1,1],[0,2]])if(at(g,c+dc,r+dr)>0)s+=1.2;
    if(s>bs){bs=s;best=[c,r]}}
  if(best)addPiece(team,MAN_T,best[0],best[1],slot);return !!best;
}
// Is the cell under column c (below row r) something flat to stand on?
const under=(g,c,r)=>{if(r===0)return true;const id=at(g,c,r-1);if(id<=0)return false;const u=g.pieces.get(id);return!!u&&!!TYPES[u.t].sup};
// Steady enough for a robot: blocks fully supported; a lying plank held at both ends (a bridge).
function steady(g,t,c,r){const ty=TYPES[t];
  if(ty.k==='plank')return ty.w>1&&under(g,c,r)&&under(g,c+ty.w-1,r);
  for(let dc=0;dc<ty.w;dc++)if(!under(g,c+dc,r))return false;return true}
// A robot fort for a side with nobody on it: towers of blocks, plank bridges between them, roofs on top.
function autoBuild(team,tot){
  const g=grid[team],nt=C>=28?3:2,towers=[];for(let i=0;i<nt;i++)towers.push(Math.round((i+.5)*C/nt)-1);
  const left={...tot},maxH=Math.round(R*.5);
  const tryPlace=(k,cands)=>{const opts=KINDS.find(x=>x[0]===k)[2].filter(t=>TYPES[t].w>1||k!=='plank');
    for(const c0 of cands){const t=pick(opts),ty=TYPES[t],c=clamp(c0-Math.floor(ty.w/2)+1,0,C-ty.w),r=dropRow(team,t,c);
      if(r>=0&&r+ty.h<=maxH&&steady(g,t,c,r)&&!placeErr(team,t,c,r,-1)){addPiece(team,t,c,r,-1);left[k]--;return true}}return false};
  const near=()=>shuffle(towers.map(x=>x+Math.round(rnd(-1,1))));
  const any=()=>shuffle(Array.from({length:C},(_,i)=>i));
  for(let guard=0;guard<200;guard++){
    const ks=['cube','brick','plank','roof'].filter(k=>left[k]>0);if(!ks.length)break;
    const k=left.cube+left.brick>3&&Math.random()<.7?(left.cube>0?'cube':'brick'):pick(ks);
    if(!tryPlace(k,k==='plank'?any():Math.random()<.75?near():any()))left[k]=Math.max(0,left[k]-1);
  }
  for(let n=0;n<tot.man;n++)autoMan(team,-1);
}
// Each side's pieces, split as evenly as possible between its players (sides of different sizes get the same total).
function deal(){
  const n=teamSize(),f=TEAM_F[clamp(n,1,4)-1]*T.blocks;
  for(const tm of [0,1]){
    const tot={};for(const k in BASE)tot[k]=Math.max(1,Math.round(BASE[k]*f));tot.man=MEN[clamp(n,1,4)-1];
    const ps=shuffle(teamPlayers(tm).map(([,p])=>p));
    for(const p of ps)p.fs.tray={cube:0,brick:0,plank:0,roof:0,man:0};
    if(!ps.length){robot[tm]=true;autoBuild(tm,tot);continue}
    let i=0;for(const k of ['plank','roof','brick','cube','man'])for(let m=0;m<tot[k];m++){ps[i%ps.length].fs.tray[k]++;i++}
  }
}

/* ---------- build phase ---------- */
function startBuild(){
  buildSeq++;state='build';S.phase='setup';fixTeams();setLayout();newGrid();robot=[false,false];
  for(const p of players.values()){const f=p.fs;f.done=false;f.opN=0;f.opSeq=buildSeq;f.note=null}
  deal();buildLeft=T.btime;lastSec=-1;doneHold=0;clearBattle();curtain=1;
  pop('BUILD!','On your phone · it’s secret!','#fff',2);S.sfx('turn');S.banner();S.push();
}
function clearBattle(){world=null;bodies=[];men=[];ball=null;ballI=null;result=null;fx=[];nums=[];shooter=null;armT=[9,9]}
function onSetupInput(id,m){
  if(state!=='build'||!m||m.kind!=='ops'||m.b!==buildSeq||!Array.isArray(m.ops))return;
  const p=players.get(id);if(!p)return;const f=p.fs;
  if(f.team<0)fixTeams();
  const ops=m.ops.slice(0,60).filter(o=>o&&Number.isFinite(+o.n)).sort((a,b)=>a.n-b.n);let changed=false;
  for(const op of ops){const n=+op.n;if(!(n>f.opN))continue;f.opN=n;changed=true;const e=doOp(p,op);if(e){f.noteK++;f.note=e}else f.note=null}
  if(changed){S.banner();S.push()}
}
function doOp(p,op){
  const f=p.fs,team=f.team;if(team<0)return 'You’re not on a side yet.';
  if(op.k==='done'){f.done=!!op.v;return ''}
  if(op.k==='place'){const t=op.t|0,ty=TYPES[t];if(!ty)return 'Unknown piece.';if(!(f.tray[ty.k]>0))return `No more ${ty.k==='man'?'soldiers':ty.k+'s'} left.`;
    const c=op.c|0,r=op.r|0,e=placeErr(team,t,c,r,f.slot);if(e)return e;addPiece(team,t,c,r,f.slot);f.tray[ty.k]--;f.done=false;S.sfx('tap');return ''}
  if(op.k==='remove'){const id=op.id|0,e=removeErr(team,id,f.slot);if(e)return e;const pc=delPiece(team,id);f.tray[TYPES[pc.t].k]++;f.done=false;return ''}
  return '';
}
function endBuild(){
  // Soldiers nobody placed go somewhere legal by themselves.
  for(const p of players.values()){const f=p.fs;if(f.team<0)continue;while(f.tray.man>0){f.tray.man--;autoMan(f.team,f.slot)}}
  for(const tm of [0,1])if(![...grid[tm].pieces.values()].some(pc=>pc.t===MAN_T))autoMan(tm,-1);   // every side needs a soldier
  makeWorld();state='reveal';stateT=0;S.phase='busy';S.sfx('whoosh');S.banner();S.push();
}

/* ---------- physics ---------- */
function makeWorld(){
  world=new PL.World({gravity:PL.Vec2(0,-GRAV)});bodies=[];men=[];acc=0;
  const g=world.createBody();g.createFixture(PL.Box(WM/2+40,2,PL.Vec2(WM/2,-2),0),{friction:.8});
  for(const tm of [0,1])for(const pc of grid[tm].pieces.values())pieceBody(tm,pc);
  world.on('post-solve',(c,imp)=>{
    const a=c.getFixtureA().getBody(),b=c.getFixtureB().getBody(),ni=imp.normalImpulses,s=(ni[0]||0)+(ni[1]||0);
    const ua=a.getUserData(),ub=b.getUserData(),isBall=!!(ua&&ua.ball||ub&&ub.ball);
    for(const u of [ua,ub])if(u&&u.man&&!u.man.out&&s>u.man.hit){u.man.hit=s;u.man.byBall=isBall}
    if(isBall)knockBall=Math.max(knockBall,s);else knock=Math.max(knock,s);
  });
  for(const p of players.values()){const f=p.fs;f.seq++;f.ang=f.team===1?130:50;f.pow=.65}
}
function pieceBody(team,pc){
  const ty=TYPES[pc.t],x0=zx[team]+pc.c*CELL,y0=pc.r*CELL,w=ty.w*CELL,h=ty.h*CELL,e=.004;
  if(ty.sh==='man'){
    const b=world.createDynamicBody({position:PL.Vec2(x0+w/2,y0+.45+e)});b.createFixture(PL.Box(.17,.45),{density:1,friction:.7,restitution:.05});
    const m={team,slot:pc.slot,body:b,out:false,hit:0,byBall:false,outT:0};b.setUserData({man:m});men.push(m);bodies.push(b);return}
  const b=world.createDynamicBody({position:PL.Vec2(x0+w/2,y0+h/2)});
  const shape=ty.sh==='tri'?PL.Polygon([PL.Vec2(-w/2+e,-h/2+e),PL.Vec2(w/2-e,-h/2+e),PL.Vec2(0,h/2-e)]):PL.Box(w/2-e,h/2-e);
  b.createFixture(shape,{density:1,friction:.7,restitution:.05});b.setUserData({pc,team});bodies.push(b);
}
// Knocked out: tipped past ~50°, hit hard, or off the table.
const OUT_ANG=.9;
function checkMen(){
  const thr=1.1*T.tough;
  for(const m of men){if(m.out){m.hit=0;continue}
    const b=m.body,p=b.getPosition(),a=Math.abs(Math.atan2(Math.sin(b.getAngle()),Math.cos(b.getAngle())));
    if(a>OUT_ANG)ko(m,'Knocked over!');else if(m.hit>thr)ko(m,m.byBall?'Direct hit!':'Bonk!');else if(p.y<-1||p.x<-3||p.x>WM+3)ko(m,'Overboard!');
    m.hit=0;m.byBall=false}
}
function ko(m,how){
  m.out=true;m.outT=clock;const p=m.body.getPosition();
  const sp=state==='fly'&&shooter?players.get(shooter):null,own=sp&&sp.fs.team===m.team;
  if(sp&&!own)sp.fs.kos++;
  nums.push({x:X(p.x),y:Y(p.y)-30,v:own?'Oops!':how,c:own?'#ff8a80':'#fff',t:0});
  fx.push({k:'puff',x:X(p.x),y:Y(p.y),t:0});
  S.sfx(state==='settle'?'aww':'cup');S.banner();S.push();
}
const standing=()=>[0,1].map(t=>men.filter(m=>m.team===t&&!m.out).length);
const totalMen=t=>men.filter(m=>m.team===t).length;
// Everything still? (asleep, or barely moving)
function quiet(){for(const b of bodies)if(b.isAwake()){const v=b.getLinearVelocity();if(v.x*v.x+v.y*v.y>.04||Math.abs(b.getAngularVelocity())>.25)return false}return true}
function stepWorld(dt){
  acc+=dt;let n=0;
  while(acc>=STEP&&n++<6){acc-=STEP;world.step(STEP,10,6);checkMen();
    for(const b of [...bodies]){const p=b.getPosition();if(p.y<-6||p.x<-12||p.x>WM+12){const u=b.getUserData();if(u.man&&!u.man.out)ko(u.man,'Overboard!');world.destroyBody(b);bodies.splice(bodies.indexOf(b),1)}}}
  if(acc>STEP*6)acc=0;
  if(clock-lastKnock>.09){if(knockBall>1.5){S.sfx('thud');lastKnock=clock}else if(knock>1.2){S.sfx('tap');lastKnock=clock}}
  knock=0;knockBall=0;
}

/* ---------- turns ---------- */
// Who shoots next: the side whose turn it is (or the other one if nobody on it is here / it's out of shots),
// next in that side's rotation, skipping away players if possible. Changes nothing (the shell also asks it to
// check whether an away player's turn should pass on).
function pickNext(){
  if(!['wait','aim','settle'].includes(state))return null;
  const can=t=>teamPlayers(t).length&&(!T.shots||shotsUsed[t]<T.shots);
  const order=[nextTeam,1-nextTeam].filter(can);if(!order.length)return null;
  for(const t of order){const ids=teamPlayers(t).map(([i])=>i);for(let k=0;k<ids.length;k++){const id=ids[(ptr[t]+k)%ids.length];if(!players.get(id).away)return id}}
  const ids=teamPlayers(order[0]).map(([i])=>i);return ids[ptr[order[0]]%ids.length];
}
function onTurn(id){
  const p=players.get(id);if(!p)return;const t=p.fs.team;shooter=id;nextTeam=t;
  ptr[t]=Math.max(0,teamPlayers(t).map(([i])=>i).indexOf(id));
  shotNo++;state='aim';aimLeft=T.time;lastSec=-1;
}
function fire(){
  const p=players.get(shooter);if(!p){afterShot();return}
  const f=p.fs,t=f.team,[lo,hi]=aimRange(t),a=clamp(f.ang,lo,hi)*Math.PI/180,v=vmax()*clamp(f.pow,.05,1),L=launchPt(t);
  ball=world.createDynamicBody({position:PL.Vec2(L.x,L.y),bullet:true});
  ball.createFixture(PL.Circle(.26),{density:7*T.ball,friction:.4,restitution:.15});ball.setUserData({ball:true});
  ball.setLinearVelocity(PL.Vec2(Math.cos(a)*v,Math.sin(a)*v));ball.setAngularVelocity(t?4:-4);
  ballI={t:0,slow:0,trail:[],team:t};f.shots++;shotsUsed[t]++;armT[t]=0;
  state='fly';flyT=0;S.phase='busy';S.sfx('whoosh');S.banner();S.push();
}
function dropBall(){if(!ball)return;const p=ball.getPosition();fx.push({k:'puff',x:X(p.x),y:Y(p.y),t:0});world.destroyBody(ball);ball=null}
function afterShot(){
  dropBall();const st=standing();
  if(st[0]===0||st[1]===0)return endBattle(st,false);
  if(T.shots&&[0,1].filter(t=>teamPlayers(t).length).every(t=>shotsUsed[t]>=T.shots))return endBattle(st,true);
  const p=players.get(shooter);if(p){const t=p.fs.team;ptr[t]++;nextTeam=1-t}
  state='wait';S.nextTurn();
}
function startBattle(){
  const st=standing();if(st[0]===0||st[1]===0)return endBattle(st,false);
  shotsUsed=[0,0];ptr=[Math.floor(Math.random()*9),Math.floor(Math.random()*9)];shotNo=0;
  const sides=[0,1].filter(t=>teamPlayers(t).length);nextTeam=sides.length===1?sides[0]:Math.random()<.5?0:1;
  pop('FIRE AWAY!',`${TEAMS[nextTeam].name} goes first`,'#ffd23f',1.6);state='wait';S.nextTurn();
}
function endBattle(st,byShots){
  dropBall();const w=st[0]===st[1]?-1:st[0]>st[1]?0:1;
  if(w>=0){wins[w]++;for(const [,p] of teamPlayers(w))p.fs.wins++}
  result={w,st,byShots};state='over';stateT=3.2;S.phase='busy';
  const why=byShots?'Out of shots!':`${TEAMS[w<0?0:1-w].name} has no soldiers left`;
  S.toast(w<0?'It’s a draw!':`${TEAMS[w].name} wins!`,w<0?(byShots?'Out of shots, same number standing':'Nobody left standing'):why);
  S.sfx(w<0?'aww':'jingle');S.banner();S.push();
}

function update(dt){
  clock+=dt;
  if(state==='lobby'){const sig=[...players.entries()].map(([id,p])=>id+(p.fs?p.fs.team:'')).join();if(sig!==lobbySig){lobbySig=sig;if([...players.values()].some(p=>p.fs&&p.fs.team<0))fixTeams();setLayout()}}
  if(state==='build'){
    buildLeft-=dt;const sec=Math.max(0,Math.ceil(buildLeft));if(sec!==lastSec){lastSec=sec;if(sec<=5&&sec>0)S.sfx('tap');if(sec%5===0||sec<=10){S.banner();S.push()}}
    const hs=[...players.values()].filter(p=>!p.away&&p.fs.team>=0),all=hs.length&&hs.every(p=>p.fs.done);
    doneHold=all?doneHold+dt:0;if(buildLeft<=0||doneHold>1.2)endBuild();
  }
  else if(state==='reveal'){stateT+=dt;curtain=clamp(1-stateT/1.6,0,1);if(stateT>1.9){state='settle';settleT=0;pop('BATTLE!','Gravity on…','#fff',1.4);S.sfx('turn');S.banner();S.push()}}
  else if(state==='settle'){settleT+=dt;stepWorld(dt);if(settleT>2.2&&quiet()||settleT>6)startBattle()}
  else if(state==='aim'){stepWorld(dt);aimLeft-=dt;const sec=Math.max(0,Math.ceil(aimLeft));if(sec!==lastSec){lastSec=sec;if(sec<=3&&sec>0)S.sfx('tap');S.banner();S.push()}if(aimLeft<=0)fire()}
  else if(state==='fly'){
    flyT+=dt;stepWorld(dt);
    if(ball){ballI.t+=dt;const p=ball.getPosition(),v=ball.getLinearVelocity(),sp=Math.hypot(v.x,v.y);
      ballI.trail.push([X(p.x),Y(p.y)]);if(ballI.trail.length>36)ballI.trail.shift();
      ballI.slow=sp<.8?ballI.slow+dt:0;if(ballI.slow>.7||p.y<-3||p.x<-8||p.x>WM+8||ballI.t>9)dropBall()}
    else if(ballI&&ballI.trail.length)ballI.trail.shift();
    if(!ball&&flyT>1&&quiet()||flyT>13)afterShot();
  }
  else if(state==='wait'||state==='over'){if(world)stepWorld(dt);if(state==='over'){stateT-=dt;if(stateT<=0){state='done';S.nextTurn()}}}
  for(const t of [0,1])armT[t]+=dt;
  for(const p of players.values())if(p.fs&&p.fs.taunt){p.fs.taunt.t+=dt;if(p.fs.taunt.t>2.6)p.fs.taunt=null}
  for(const f of fx)f.t+=dt;fx=fx.filter(f=>f.t<1);
  for(const m of nums)m.t+=dt;nums=nums.filter(m=>m.t<1.6);
  for(const p of pops)p.t+=dt;pops=pops.filter(p=>p.t<p.dur);
}
function pop(txt,sub,color,dur){pops=pops.filter(p=>p.txt!==txt);pops.push({txt,sub:sub||'',color:color||'#fff',t:0,dur:dur||1.2})}

/* ---------- drawing ---------- */
function render(c){
  ctx=c;drawRoom();
  if(state==='lobby'||state==='build')drawZones();
  for(const t of [0,1])drawCatapult(t);
  if(world)for(const b of bodies)drawBody(b);
  drawGuide();
  if(ballI&&ballI.trail.length>1){ctx.lineCap='round';for(let i=1;i<ballI.trail.length;i++){ctx.globalAlpha=i/ballI.trail.length*.5;ctx.strokeStyle='#fff';ctx.lineWidth=5;ctx.beginPath();ctx.moveTo(...ballI.trail[i-1]);ctx.lineTo(...ballI.trail[i]);ctx.stroke()}ctx.globalAlpha=1}
  if(ball){const p=ball.getPosition();drawBall(X(p.x),Y(p.y),ball.getAngle());if(Y(p.y)<-10){ctx.fillStyle='#fff';ctx.beginPath();ctx.moveTo(X(p.x),2);ctx.lineTo(X(p.x)-9,16);ctx.lineTo(X(p.x)+9,16);ctx.closePath();ctx.fill()}}
  for(const f of fx)drawFx(f);
  if(state==='build'||state==='reveal')for(const t of [0,1])drawCurtain(t);
  for(const p of players.values())drawTaunt(p);
  for(const m of nums){if(m.t<0)continue;ctx.globalAlpha=clamp(1.6-m.t,0,1);ctx.font='900 20px Barlow,sans-serif';ctx.textAlign='center';ctx.lineWidth=4;ctx.strokeStyle='rgba(0,0,0,.7)';
    ctx.strokeText(m.v,m.x,m.y-m.t*24);ctx.fillStyle=m.c;ctx.fillText(m.v,m.x,m.y-m.t*24);ctx.globalAlpha=1}
  const big=Math.max(.8,W/1300);
  if(state==='aim'&&aimLeft<=5&&aimLeft>0){ctx.font=`400 ${80*big}px Bungee,sans-serif`;ctx.textAlign='center';ctx.fillStyle='rgba(60,40,20,.55)';ctx.fillText(String(Math.ceil(aimLeft)),W/2,H*.3)}
  for(const p of pops){const inn=Math.min(1,p.t/.14),sc=(inn<1?.4+.75*inn:1.15-Math.min(.15,(p.t-.14)*.6))*big,a=Math.min(1,(p.dur-p.t)/.25);
    ctx.save();ctx.globalAlpha=a;ctx.translate(W/2,H*.36);ctx.scale(sc,sc);ctx.textAlign='center';ctx.font='400 100px Bungee,sans-serif';
    ctx.lineWidth=12;ctx.strokeStyle='rgba(0,0,0,.55)';ctx.lineJoin='round';ctx.strokeText(p.txt,0,0);ctx.fillStyle=p.color;ctx.fillText(p.txt,0,0);
    if(p.sub){ctx.font='800 30px Barlow,sans-serif';ctx.lineWidth=6;ctx.strokeText(p.sub,0,46);ctx.fillStyle='#fff';ctx.fillText(p.sub,0,46)}ctx.restore()}
  if(state==='over'&&result){ctx.font=`400 ${54*big}px Bungee,sans-serif`;ctx.textAlign='center';ctx.lineWidth=8;ctx.strokeStyle='rgba(0,0,0,.6)';
    const txt=result.w<0?'Draw!':`${TEAMS[result.w].name} wins!`;ctx.strokeText(txt,W/2,H*.22);ctx.fillStyle=result.w<0?'#fff':TEAMS[result.w].color;ctx.fillText(txt,W/2,H*.22)}
}
// A playroom: papered wall with a window, a wooden floor.
function drawRoom(){
  const wg=ctx.createLinearGradient(0,-400,0,GY);wg.addColorStop(0,'#e9d9b8');wg.addColorStop(1,'#d8bf91');ctx.fillStyle=wg;ctx.fillRect(-3000,-3000,W+6000,GY+3000);
  ctx.fillStyle='rgba(120,80,40,.06)';for(let x=-3000+((W/2)%80);x<W+3000;x+=80)ctx.fillRect(x,-3000,34,GY+3000);
  const ww=Math.min(W*.22,340),wh=ww*.62,wx=W/2-ww/2,wy=Math.max(20,GY*.12);
  const sg=ctx.createLinearGradient(0,wy,0,wy+wh);sg.addColorStop(0,'#6fb2e8');sg.addColorStop(1,'#cfe8f7');ctx.fillStyle=sg;ctx.fillRect(wx,wy,ww,wh);
  ctx.fillStyle='rgba(255,255,255,.9)';for(const [dx,dy,r] of [[.25,.35,.07],[.32,.3,.09],[.4,.36,.065],[.7,.55,.06],[.77,.5,.08]]){ctx.beginPath();ctx.arc(wx+ww*dx,wy+wh*dy,ww*r,0,7);ctx.fill()}
  ctx.strokeStyle='#f7f1e3';ctx.lineWidth=10;ctx.strokeRect(wx,wy,ww,wh);ctx.lineWidth=6;ctx.beginPath();ctx.moveTo(wx+ww/2,wy);ctx.lineTo(wx+ww/2,wy+wh);ctx.moveTo(wx,wy+wh/2);ctx.lineTo(wx+ww,wy+wh/2);ctx.stroke();
  ctx.fillStyle='#f7f1e3';ctx.fillRect(wx-16,wy+wh+4,ww+32,10);
  ctx.fillStyle='#f4ecd9';ctx.fillRect(-3000,GY-22,W+6000,22);ctx.fillStyle='rgba(0,0,0,.08)';ctx.fillRect(-3000,GY-22,W+6000,3);
  ctx.fillStyle='#a8723f';ctx.fillRect(-3000,GY,W+6000,3000);ctx.fillStyle='#c48a50';ctx.fillRect(-3000,GY,W+6000,5);
  ctx.strokeStyle='rgba(60,30,10,.25)';ctx.lineWidth=2;for(let i=1;i<6;i++){const y=GY+i*12;ctx.beginPath();ctx.moveTo(-3000,y);ctx.lineTo(W+3000,y);ctx.stroke();
    for(let x=-3000+(i*137)%220;x<W+3000;x+=220){ctx.beginPath();ctx.moveTo(x,y-12);ctx.lineTo(x,y);ctx.stroke()}}
}
// Building areas (lobby and while building): dashed outline and the side's name on the floor.
function drawZones(){
  for(const t of [0,1]){const x=X(zx[t]),w=Zw*PPM,h=R*CELL*PPM;
    ctx.setLineDash([10,8]);ctx.strokeStyle='rgba(90,60,30,.45)';ctx.lineWidth=3;ctx.strokeRect(x,GY-h,w,h);ctx.setLineDash([]);
    ctx.font='400 26px Bungee,sans-serif';ctx.textAlign='center';ctx.fillStyle=TEAMS[t].dark;ctx.fillText(TEAMS[t].name,x+w/2,GY-h-14);
    if(state==='lobby'){const names=teamPlayers(t).map(([,p])=>p.name);ctx.font='800 20px Barlow,sans-serif';ctx.fillStyle='rgba(60,40,20,.8)';
      (names.length?names:['Robot fort (target practice)']).forEach((n,i)=>ctx.fillText(n,x+w/2,GY-h+34+i*26))}}
}
function drawCurtain(t){
  const pad=.4*PPM,x=X(zx[t])-pad,w=Zw*PPM+pad*2,full=(R*CELL+1.4)*PPM,h=full*curtain;if(h<2)return;const top=GY-full;
  ctx.save();ctx.beginPath();ctx.rect(x,top,w,h);ctx.clip();
  ctx.fillStyle=TEAMS[t].cloth;ctx.fillRect(x,top,w,h);
  for(let fx0=x;fx0<x+w;fx0+=28){const g=ctx.createLinearGradient(fx0,0,fx0+28,0);g.addColorStop(0,'rgba(0,0,0,.18)');g.addColorStop(.5,'rgba(255,255,255,.08)');g.addColorStop(1,'rgba(0,0,0,.18)');ctx.fillStyle=g;ctx.fillRect(fx0,top,28,h)}
  ctx.fillStyle='rgba(255,230,150,.85)';for(let fx0=x;fx0<x+w;fx0+=10){ctx.beginPath();ctx.moveTo(fx0,top+h);ctx.lineTo(fx0+5,top+h-12);ctx.lineTo(fx0+10,top+h);ctx.fill()}
  // what's happening behind it (counts only: the build itself is secret)
  const cx=x+w/2,cy=top+h-full*.55;ctx.textAlign='center';ctx.fillStyle='#fff';
  ctx.font='400 30px Bungee,sans-serif';ctx.fillText(TEAMS[t].name,cx,cy-30);
  ctx.font='800 20px Barlow,sans-serif';
  if(robot[t])ctx.fillText('Robot fort: target practice',cx,cy+4);
  else{const g=grid&&grid[t],placed=g?[...g.pieces.values()]:[],blocks=placed.filter(pc=>pc.t!==MAN_T).length,mn=placed.length-blocks;
    const left=teamPlayers(t).reduce((s,[,p])=>s+['cube','brick','plank','roof'].reduce((a,k)=>a+(p.fs.tray[k]||0),0),0),menLeft=teamPlayers(t).reduce((s,[,p])=>s+(p.fs.tray.man||0),0);
    ctx.fillText(state==='build'?'Building in secret…':'Ta-da!',cx,cy+4);
    ctx.fillText(`${blocks} of ${blocks+left} blocks · ${mn} of ${mn+menLeft} soldiers`,cx,cy+32);
    const ps=teamPlayers(t).map(([,p])=>p),dn=ps.filter(p=>p.fs.done).length;ctx.fillText(ps.length?`${dn} of ${ps.length} done`:'',cx,cy+60)}
  ctx.restore();
}
function drawBody(b){
  const u=b.getUserData(),p=b.getPosition();ctx.save();ctx.translate(X(p.x),Y(p.y));ctx.rotate(-b.getAngle());
  if(u.man)drawMan(u.man);else if(u.pc)drawPiece(u.pc);ctx.restore();
}
function drawPiece(pc){
  const ty=TYPES[pc.t],w=ty.w*CELL*PPM,h=ty.h*CELL*PPM;
  if(ty.sh==='tri'){ctx.beginPath();ctx.moveTo(-w/2,h/2);ctx.lineTo(w/2,h/2);ctx.lineTo(0,-h/2);ctx.closePath();ctx.fillStyle=pc.col;ctx.fill();
    ctx.strokeStyle='rgba(0,0,0,.45)';ctx.lineWidth=1.5;ctx.stroke();ctx.fillStyle='rgba(255,255,255,.15)';ctx.beginPath();ctx.moveTo(-w/2+4,h/2-2);ctx.lineTo(0,-h/2+4);ctx.lineTo(-w/2+12,h/2-2);ctx.fill();return}
  ctx.fillStyle=pc.col;ctx.fillRect(-w/2,-h/2,w,h);
  ctx.fillStyle='rgba(255,255,255,.2)';ctx.fillRect(-w/2,-h/2,w,3);ctx.fillStyle='rgba(0,0,0,.16)';ctx.fillRect(-w/2,h/2-3,w,3);
  if(ty.k==='plank'){ctx.strokeStyle='rgba(90,50,20,.25)';ctx.lineWidth=1;ctx.beginPath();if(w>h){ctx.moveTo(-w/2+6,-1);ctx.lineTo(w/2-6,1)}else{ctx.moveTo(-1,-h/2+6);ctx.lineTo(1,h/2-6)}ctx.stroke()}
  if(pc.ch){ctx.font='900 18px Barlow,sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='rgba(255,255,255,.55)';ctx.fillText(pc.ch,0,1);ctx.textBaseline='alphabetic'}
  ctx.strokeStyle='rgba(0,0,0,.45)';ctx.lineWidth=1.5;ctx.strokeRect(-w/2+.75,-h/2+.75,w-1.5,h-1.5);
}
// A little plastic army man (body box is 0.34 × 0.9 m).
function drawMan(m){
  const col=m.out?'#8d8d86':TEAMS[m.team].man,dk=m.out?'#6a6a64':TEAMS[m.team].dark,hh=.45*PPM;
  if(m.team===1)ctx.scale(-1,1);
  ctx.fillStyle=dk;ctx.fillRect(-7,hh-3,14,3);
  ctx.fillStyle=col;ctx.fillRect(-4,1,3.4,hh-4);ctx.fillRect(.6,1,3.4,hh-4);
  ctx.beginPath();ctx.roundRect(-4.8,-6.5,9.6,9,2);ctx.fill();
  ctx.beginPath();ctx.arc(0,-9.5,3.2,0,7);ctx.fill();
  ctx.fillStyle=dk;ctx.beginPath();ctx.arc(0,-10.2,3.9,Math.PI,0);ctx.fill();ctx.fillRect(-4.6,-10.4,9.2,1.4);
  ctx.strokeStyle=dk;ctx.lineWidth=2;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(-2,0);ctx.lineTo(8,-7);ctx.stroke();
  ctx.strokeStyle=col;ctx.lineWidth=2.6;ctx.beginPath();ctx.moveTo(3,-4);ctx.lineTo(5.5,-2);ctx.stroke();
}
function drawBall(x,y,a){
  ctx.beginPath();ctx.arc(x,y,.26*PPM,0,7);ctx.fillStyle='#55585c';ctx.fill();ctx.lineWidth=1.5;ctx.strokeStyle='#2c2e31';ctx.stroke();
  ctx.beginPath();ctx.arc(x-2.5,y-2.5,2.6,0,7);ctx.fillStyle='rgba(255,255,255,.45)';ctx.fill();
  ctx.strokeStyle='rgba(0,0,0,.35)';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+Math.cos(a)*7,y-Math.sin(a)*7);ctx.stroke();
}
// Wooden catapult. Its arm is cocked back further the more power is set, and swings up when it fires.
function drawCatapult(t){
  const s=t?-1:1,x=X(catX[t]),y=GY,P=PPM,sh=players.get(shooter);
  const aiming=state==='aim'&&sh&&sh.fs.team===t,pw=aiming?clamp(sh.fs.pow,0,1):0;
  const cocked=165+22*pw,k=armT[t];let th=k<.18?cocked+(80-cocked)*(k/.18):k<1.2?80:k<2?80+(165-80)*(k-1.2)/.8:cocked;
  if(k>=2&&!aiming)th=165;
  ctx.save();ctx.translate(x,y);ctx.scale(s,1);
  ctx.fillStyle='rgba(0,0,0,.15)';ctx.beginPath();ctx.ellipse(0,1,1.1*P,5,0,0,7);ctx.fill();
  ctx.strokeStyle='#6b4423';ctx.lineWidth=7;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(-.8*P,-.3*P);ctx.lineTo(.8*P,-.3*P);ctx.stroke();
  ctx.lineWidth=6;ctx.beginPath();ctx.moveTo(-.35*P,-.3*P);ctx.lineTo(0,-1*P);ctx.lineTo(.35*P,-.3*P);ctx.stroke();
  for(const wx of [-.55,.55]){ctx.beginPath();ctx.arc(wx*P,-.22*P,.22*P,0,7);ctx.fillStyle='#4a2f17';ctx.fill();ctx.beginPath();ctx.arc(wx*P,-.22*P,.07*P,0,7);ctx.fillStyle='#c9a36b';ctx.fill()}
  // flag
  ctx.strokeStyle='#ddd';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(-.75*P,-.3*P);ctx.lineTo(-.75*P,-1.7*P);ctx.stroke();
  ctx.fillStyle=TEAMS[t].color;ctx.beginPath();ctx.moveTo(-.75*P,-1.7*P);ctx.lineTo(-.75*P-.5*P,-1.55*P);ctx.lineTo(-.75*P,-1.4*P);ctx.closePath();ctx.fill();
  // arm
  const a=th*Math.PI/180,px=0,py=-1*P,L=1.5*P,bx=px+Math.cos(a)*L,by=py-Math.sin(a)*L;
  ctx.strokeStyle='#8a5a2e';ctx.lineWidth=6;ctx.beginPath();ctx.moveTo(px,py);ctx.lineTo(bx,by);ctx.stroke();
  ctx.beginPath();ctx.arc(bx,by,.32*P,0,Math.PI*2);ctx.fillStyle='#6b4423';ctx.fill();
  ctx.beginPath();ctx.arc(px,py,4,0,7);ctx.fillStyle='#3a2512';ctx.fill();
  ctx.restore();
  if(aiming||(state==='wait'||state==='settle')&&nextTeam===t)drawBall(x+s*(bx),y+by-2,0);
  // the shooter's name over their catapult
  if(aiming){ctx.font='800 18px Barlow,sans-serif';ctx.textAlign='center';ctx.lineWidth=4;ctx.strokeStyle='rgba(0,0,0,.6)';ctx.strokeText(sh.name,x,y-2.6*P);ctx.fillStyle=sh.color;ctx.fillText(sh.name,x,y-2.6*P)}
}
// Dotted start of the shot's path while the shooter aims.
function drawGuide(){
  if(state!=='aim'||!T.guide)return;const sh=players.get(shooter);if(!sh)return;
  const f=sh.fs,t=f.team,[lo,hi]=aimRange(t),a=clamp(f.ang,lo,hi)*Math.PI/180,v=vmax()*clamp(f.pow,.05,1),L=launchPt(t),dur=T.guide>1?1:.45;
  ctx.fillStyle='rgba(255,255,255,.9)';ctx.strokeStyle='rgba(60,40,20,.6)';ctx.lineWidth=1.5;
  for(let tt=.05;tt<=dur;tt+=.05){const x=L.x+Math.cos(a)*v*tt,y=L.y+Math.sin(a)*v*tt-GRAV*tt*tt/2;ctx.beginPath();ctx.arc(X(x),Y(y),3.6*(1-tt/dur*.5),0,7);ctx.fill();ctx.stroke()}
}
function drawFx(f){
  if(f.k==='puff'){ctx.globalAlpha=Math.max(0,1-f.t);ctx.fillStyle='#d9cbb0';for(let i=0;i<6;i++){const a=i/6*Math.PI*2;ctx.beginPath();ctx.arc(f.x+Math.cos(a)*f.t*30,f.y-8+Math.sin(a)*f.t*16,7*(1-f.t)+2,0,7);ctx.fill()}ctx.globalAlpha=1}
}
function drawTaunt(p){
  const f=p.fs;if(!f||!f.taunt||f.team<0)return;const a=clamp((2.6-f.taunt.t)*3,0,1)*clamp(f.taunt.t*6,0,1);
  const x=X(catX[f.team]),y=GY-3.3*PPM-(teamPlayers(f.team).findIndex(([,q])=>q===p)%2)*34;
  const txt=`${p.name}: ${TAUNTS[f.taunt.i]||''}`;ctx.font='800 16px Barlow,sans-serif';const w=ctx.measureText(txt).width+18;
  ctx.globalAlpha=a;ctx.fillStyle='#fff';ctx.beginPath();ctx.roundRect(x-w/2,y-26,w,26,9);ctx.fill();
  ctx.beginPath();ctx.moveTo(x-6,y);ctx.lineTo(x+6,y);ctx.lineTo(x,y+8);ctx.closePath();ctx.fill();
  ctx.fillStyle='#14161a';ctx.textAlign='center';ctx.fillText(txt,x,y-8);ctx.globalAlpha=1;
}
function view(){return{x:0,y:0,w:W,h:H}}

/* ---------- phone input ---------- */
function onCtl(id,c){
  const p=players.get(id);if(!p||!c||typeof c!=='object')return;const f=p.fs;
  if(Array.isArray(c.tt)&&c.tt[1]!==f.tauntK){f.tauntK=c.tt[1];
    if(state!=='lobby'&&f.team>=0&&clock-f.tauntAt>1.5&&TAUNTS[c.tt[0]]){f.taunt={i:c.tt[0]|0,t:0};f.tauntAt=clock;S.sfx('tap')}}
  if(+c.s!==f.seq||state!=='aim'||id!==shooter)return;
  const [lo,hi]=aimRange(f.team);
  if(typeof c.a==='number'&&isFinite(c.a))f.ang=clamp(Math.round(c.a),lo,hi);
  if(typeof c.p==='number'&&isFinite(c.p))f.pow=clamp(c.p,.05,1);
  if(c.ok===shotNo)fire();
}

/* ---------- what screens and phones show ---------- */
const mmss=s=>`${Math.floor(s/60)}:${String(Math.floor(s%60)).padStart(2,'0')}`;
function standTiles(){const st=standing();return[{l:'Green standing',v:`${st[0]}/${totalMen(0)}`},{l:'Tan standing',v:`${st[1]}/${totalMen(1)}`}]}
function bannerAll(){
  if(state==='build'){const hs=[...players.values()].filter(p=>p.fs.team>=0),dn=hs.filter(p=>p.fs.done).length;
    return{title:`Build! ${mmss(Math.max(0,Math.ceil(buildLeft)))}`,color:'#fff',sub:`${dn} of ${hs.length} done · build your fort on your phone, then tap Done`,stats:null,meter:buildLeft/T.btime}}
  if(state==='reveal'||state==='settle')return{title:'Here come the forts!',color:'#fff',sub:'Gravity on: wobbly towers might fall…',stats:men.length?standTiles():null,meter:0};
  if(state==='aim'){const sh=players.get(shooter),t=sh?sh.fs.team:0;
    return{title:`${sh?sh.name:'?'}’s shot · ${Math.max(0,Math.ceil(aimLeft))}s`,color:sh?sh.color:'#fff',sub:`${TEAMS[t].name}${T.shots?` · shot ${shotsUsed[t]+1} of ${T.shots}`:''} · drag back on the phone, then Fire!`,stats:standTiles(),meter:aimLeft/T.time}}
  if(state==='fly'||state==='wait')return{title:'Launch!',color:'#ffd23f',sub:'Watch it fly…',stats:standTiles(),meter:0};
  if(state==='over'&&result)return{title:result.w<0?'Draw!':`${TEAMS[result.w].name} wins!`,color:result.w<0?'#fff':TEAMS[result.w].color,sub:result.byShots?'Out of shots':'',stats:standTiles(),meter:0};
  return{title:'',sub:'',color:'',stats:null};
}
function scores(){
  const rows=[...players.values()].sort((a,b)=>b.fs.wins-a.fs.wins||b.fs.kos-a.fs.kos);
  let title='Battle over',sub='';
  if(result){const st=result.st;title=result.w<0?'It’s a draw!':`${TEAMS[result.w].name} wins!`;
    sub=result.byShots?`Out of shots · Green ${st[0]} standing, Tan ${st[1]}`:result.w<0?'Nobody left standing':`${st[result.w]} soldier${st[result.w]===1?'':'s'} still standing`;
    sub+=` · Battles: Green ${wins[0]} – ${wins[1]} Tan`}
  return{title,sub,next:'Build again',cols:['Side','Wins','Knock-outs','Shots'],
    rows:rows.map(p=>({name:p.name,color:p.color,vals:[p.fs.team>=0?TEAMS[p.fs.team].short:'–',p.fs.wins,p.fs.kos,p.fs.shots]}))};
}
// Build pad data shared by all phones (each phone draws only its own side).
function sharedMap(){
  if(state!=='build'||!grid)return null;
  return{k:'build',seq:buildSeq,C,R,types:TYPES.map(t=>[t.w,t.h,t.sh,t.sup]),
    bp:grid.map(g=>[...g.pieces.values()].map(pc=>[pc.id,pc.t,pc.c,pc.r,pc.slot])),
    pc:Object.fromEntries([...players.values()].map(p=>[p.fs.slot,p.color]))};
}
function phoneView(id){
  const p=id&&players.get(id),f=p&&p.fs;
  const side=f&&f.team>=0?TEAMS[f.team]:null;
  if(S.phase==='lobby')return{t:'You’re in!',s:side?`You’re in the ${side.name}. Waiting to start.`:'Waiting to start.'};
  if(!p)return{t:'Hang tight',s:'You’ll join the next battle.'};
  const sideTxt=side?side.name:'';
  if(state==='build'){
    const bd={seq:buildSeq,team:f.team,me:f.slot,dir:f.team===1?-1:1,done:f.done,ack:f.opN,note:f.note?{k:f.noteK,t:f.note}:null,
      tray:KINDS.map(([k,l,ts])=>[k,l,f.tray[k]||0,ts])};
    const left=mmss(Math.max(0,Math.ceil(buildLeft)));
    return f.done?{t:'Done! Waiting for the others',s:`${sideTxt} · ${left} left · you can keep building`,a:true,bd}
      :{t:'Build your fort!',s:`${sideTxt} · ${left} left · the enemy is to the ${f.team===1?'left ←':'right →'}`,a:true,bd};
  }
  const [lo,hi]=aimRange(Math.max(0,f.team));
  const sl={ang:f.ang,pow:f.pow,lo,hi,seq:f.seq,turn:shotNo,manual:true};
  const mine=f.team>=0?standing()[f.team]:0,theirs=f.team>=0?standing()[1-f.team]:0,count=men.length?` · yours ${mine}, theirs ${theirs}`:'';
  if(S.phase==='done'){const won=result&&result.w===f.team;return{t:result?(result.w<0?'Draw!':won?'You win!':`${TEAMS[result.w].name} wins`):'Battle over',s:`${f.kos} knock-out${f.kos===1?'':'s'} this game`}}
  if(state==='aim'&&id===shooter)return{t:'Your shot!',s:`${Math.max(0,Math.ceil(aimLeft))}s · drag back to aim, then tap Fire!${count}`,a:true,sl};
  if(state==='aim'){const sh=players.get(shooter);return{t:sh?`${sh.name} is aiming`:'Get ready',s:`${sideTxt}${count}`,sl:{...sl,hint:sh&&sh.fs.team===f.team?'Your teammate is aiming':'The other side is aiming'}}}
  if(state==='fly'||state==='wait')return{t:'Launch!',s:`Watch the big screen${count}`,sl:{...sl,hint:'Watch the big screen'}};
  if(state==='reveal'||state==='settle')return{t:'Here come the forts!',s:'Watch the big screen',sl:{...sl,hint:'Watch the big screen'}};
  if(state==='over')return{t:result&&result.w===f.team?'You win!':result&&result.w>=0?'Battle lost':'Draw!',s:'Watch the big screen',sl:{...sl,hint:''}};
  return{t:'Hang tight',s:'',sl};
}

/* ---------- round control (shell) ---------- */
function teeOff(){battleNo=1;wins=[0,0];for(const p of players.values()){const f=p.fs;f.wins=0;f.kos=0;f.shots=0}startBuild();return true}
function newRound(){battleNo++;startBuild();return true}
function resetRound(){if(S.phase==='lobby'){regenerate();return false}startBuild();return true}
function regenerate(){state='lobby';clearBattle();grid=null;pops=[];for(const p of players.values())if(p.fs)p.fs.team=-1;assignTeams();setLayout();lobbySig=''}
function toLobby(){regenerate()}

setLayout();
return{
  words:{start:'Start building',reset:'Rebuild forts',newRound:'Skip battle',resetToast:'Back to building'},
  get layout(){return state==='build'?'build':'sling'},layoutOpts:()=>({}),
  tunables,setup:SETUP,setTune:(k,v)=>{if(k in T)T[k]=v},
  get W(){return W},get H(){return H},view,render,update,newPlayer,pickNext,onTurn,onInput:()=>{},onCtl,onSetupInput,sharedMap,
  teeOff,newRound,resetRound,regenerate,toLobby,
  round:()=>`${battleNo}-${buildSeq}`,info:()=>state==='lobby'?'Forts':`Battle ${battleNo}`,hudLabel:()=>`Battle ${battleNo}`,
  barInfo:()=>state==='lobby'?{t:'Forts',s:`${teamPlayers(0).length} v ${teamPlayers(1).length||'robot'}`}:{t:`Battle ${battleNo}`,s:`Green ${wins[0]} – ${wins[1]} Tan`},
  chip:p=>{const f=p.fs,tm=f.team===0?'🟢 ':f.team===1?'🟤 ':'';
    if(S.phase==='lobby')return{text:tm+(f.team>=0?TEAMS[f.team].name:'joining'),done:false};
    if(state==='build')return{text:tm+(f.done?'done ✓':'building'),done:f.done};
    return{text:tm+`${f.kos} KO${f.kos===1?'':'s'}`,done:false}},
  banner:bannerAll,bannerAll,scores,phoneView,
  _debug:{get state(){return state},get grid(){return grid},get men(){return men},get bodies(){return bodies},get world(){return world},placeErr,addPiece,autoBuild,autoMan,endBuild,fire,
    get shooter(){return shooter},get shotsUsed(){return shotsUsed},standing,TYPES,T,get C(){return C},get R(){return R},quiet,vmax,launchPt,get zx(){return zx},get Zw(){return Zw},get result(){return result},get robot(){return robot},get nums(){return nums}}
};
};
