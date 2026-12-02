/* Golf — game 1.
   Everything golf-specific lives here: the course, drawing it, ball physics, who plays next,
   and the words shown on the big screen and on phones. The party shell (js/party.js) runs it.

   A game module is a function that receives the shell (S) and returns:
     words         labels for the shell's buttons/messages
     layout        which phone controls to show ('swipe' = aim buttons + swipe pad)
     W, H          size of the game world in canvas units
     render(ctx)   draw the world (canvas is already scaled to W×H)
     update(dt)    advance the simulation
     newPlayer(p)  set up game fields on a newly joined player
     teeOff / newRound / resetRound / regenerate   round control
     pickNext()    id of who plays next, or null when the round is over
     onInput(id,s) a player's gesture (only called when it's their turn)
     round(), info(), hudLabel(), chip(p), banner(p), scores(), phoneView(id)
   The shell gives: S.players, S.mode, S.phase ('lobby'|'turn'|'busy'|'done'), S.turn,
   S.toast(msg), S.nextTurn(), S.push(), S.banner(). */
window.Games=window.Games||{};
Games.golf=function(S){
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const rnd=(a,b)=>a+Math.random()*(b-a);
// Physics tuning: world size, gravity, par, and how each surface treats the ball
// (land = speed kept on landing, dec = rolling slowdown per second).
const W=1000,H=560,G=600,PAR=4;
const SURF={fairway:{land:.45,dec:170},rough:{land:.25,dec:330},sand:{land:.05,dec:700},green:{land:.35,dec:95}};
const players=S.players;
let hole=makeHole(),holeNo=1,fly=null,lastShot=null,ctx=null;

/* ---------- course ---------- */
function makeHole(){
  const tee={x:70,y:rnd(130,430)},cup={x:rnd(850,915),y:rnd(110,450)};
  const pts=[tee,{x:340,y:rnd(130,430)},{x:620,y:rnd(130,430)},cup];
  const water=blob(rnd(420,560),rnd(130,430),rnd(62,88),rnd(42,60),[.14,.12,.05]);
  const bunker=(x,y)=>{const r=rnd(22,30);return blob(x,y,r*1.4,r*.85,[.22,.1,.04])};
  const a0=rnd(0,6.28),sand=[0,1].map(i=>{const a=a0+i*rnd(1.6,2.6);return bunker(cup.x+Math.cos(a)*96,clamp(cup.y+Math.sin(a)*96,30,530))});
  sand.push(bunker(pts[2].x+rnd(-30,30),pts[2].y+(Math.random()<.5?-62:62)));
  return{tee,cup,pts,water,sand,fw:110,gr:72};
}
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
  return'rough';
}
const distTo=b=>Math.hypot(hole.cup.x-b.x,hole.cup.y-b.y);
function clubFor(b){
  const d=distTo(b);
  if(surf(b.x,b.y)==='green')return{n:'Putter',hv:230,vz:0};
  if(d<230)return{n:'Wedge',hv:250,vz:360};
  if(d<420)return{n:'Iron',hv:330,vz:300};
  return{n:'Driver',hv:400,vz:290};
}

/* ---------- drawing ---------- */
function drawCourse(){
  ctx.fillStyle='#2e6a2b';ctx.fillRect(0,0,W,H);
  ctx.fillStyle='rgba(255,255,255,.035)';for(let x=0;x<W;x+=80)ctx.fillRect(x,0,40,H);
  const P=hole.pts;ctx.lineCap=ctx.lineJoin='round';
  const path=()=>{ctx.beginPath();ctx.moveTo(P[0].x,P[0].y);for(let i=1;i<P.length;i++)ctx.lineTo(P[i].x,P[i].y)};
  path();ctx.strokeStyle='#4a9439';ctx.lineWidth=hole.fw+10;ctx.stroke();
  path();ctx.strokeStyle='#5fae4a';ctx.lineWidth=hole.fw;ctx.stroke();
  path();ctx.strokeStyle='rgba(255,255,255,.06)';ctx.lineWidth=hole.fw*.45;ctx.stroke();
  const c=hole.cup;circle(c.x,c.y,hole.gr+7,'#53a243');circle(c.x,c.y,hole.gr,'#7fce5f');circle(c.x,c.y,hole.gr*.6,'rgba(255,255,255,.05)');
  for(const s of hole.sand){
    blobPath(s,1.12);ctx.fillStyle='#4a9439';ctx.fill();
    blobPath(s,1,0,2.5);ctx.fillStyle='#b59c62';ctx.fill();
    blobPath(s);ctx.fillStyle='#ead79f';ctx.fill();ctx.strokeStyle='#c8b077';ctx.lineWidth=2;ctx.stroke();
    blobPath(s,.55,-4,-3);ctx.fillStyle='rgba(255,255,255,.2)';ctx.fill()}
  const w=hole.water;
  blobPath(w,1.07);ctx.fillStyle='#3b7d33';ctx.fill();
  blobPath(w);ctx.fillStyle='#2f8fd2';ctx.fill();
  blobPath(w,.72,3,4);ctx.fillStyle='#1b6fae';ctx.fill();
  blobPath(w,.3,-14,-10);ctx.fillStyle='rgba(255,255,255,.16)';ctx.fill();
  const t=hole.tee;ctx.fillStyle='#74c25a';ctx.fillRect(t.x-26,t.y-20,52,40);circle(t.x-8,t.y-14,4,'#fff');circle(t.x-8,t.y+14,4,'#fff');
  ctx.strokeStyle='rgba(255,255,255,.5)';ctx.lineWidth=3;ctx.setLineDash([10,10]);ctx.strokeRect(1.5,1.5,W-3,H-3);ctx.setLineDash([]);
  circle(c.x,c.y,7,'#0b0b0b');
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
function aimDir(p){return Math.atan2(hole.cup.y-p.ball.y,hole.cup.x-p.ball.x)+(p.aim||0)*Math.PI/180}
function render(g){
  ctx=g;drawCourse();
  if(fly&&fly.trail.length>1){ctx.beginPath();fly.trail.forEach((q,i)=>i?ctx.lineTo(q.x,q.y):ctx.moveTo(q.x,q.y));ctx.strokeStyle='rgba(255,255,255,.55)';ctx.lineWidth=2.5;ctx.stroke()}
  const turn=S.turn,aiming=S.phase==='turn',cur=players.get(turn);
  if(S.mode==='host'&&aiming&&cur){const c=clubFor(cur.ball),a=aimDir(cur),reach=c.vz?c.hv*2*c.vz/G:c.hv*c.hv/(2*SURF.green.dec);
    ctx.setLineDash([8,8]);ctx.strokeStyle='rgba(255,255,255,.75)';ctx.lineWidth=2.5;ctx.beginPath();ctx.moveTo(cur.ball.x,cur.ball.y);ctx.lineTo(cur.ball.x+Math.cos(a)*reach,cur.ball.y+Math.sin(a)*reach);ctx.stroke();ctx.setLineDash([]);
    ctx.beginPath();ctx.arc(cur.ball.x+Math.cos(a)*reach,cur.ball.y+Math.sin(a)*reach,10,0,7);ctx.strokeStyle='#fff';ctx.stroke()}
  for(const [id,p] of players){if(p.holed||(fly&&fly.id===id))continue;drawBall(p.ball.x,p.ball.y,0,p.color,id===turn?p.name:'',id===turn&&aiming)}
  drawPin();
  if(fly){const p=players.get(fly.id);drawBall(fly.x,fly.y,fly.z,p?p.color:'#fff','',false)}
}
// Four small physics steps per frame keeps fast balls from skipping over the cup.
function update(dt){if(fly)for(let i=0;i<4&&fly;i++)step(dt/4)}

/* ---------- physics ---------- */
function shoot(id,sw){
  const p=players.get(id);if(!p)return;
  const c=clubFor(p.ball),lie=surf(p.ball.x,p.ball.y);
  const pen=lie==='rough'?.8:lie==='sand'?(c.n==='Wedge'?.8:.6):1;
  const pow=clamp(+sw.p||0,.03,1),a=aimDir(p)+clamp(+sw.a||0,-.8,.8)*.35,hv=c.hv*pow*pen;
  fly={id,x:p.ball.x,y:p.ball.y,z:0,vx:Math.cos(a)*hv,vy:Math.sin(a)*hv,vz:c.vz*(.45+.55*pow),spin:clamp(+sw.c||0,-1,1),air:c.vz>0,from:{...p.ball},trail:[]};
  p.strokes++;S.phase='busy';lastShot={pow,club:c.n,spin:fly.spin};S.banner();S.push();
}
function step(dt){
  const f=fly,sp=Math.hypot(f.vx,f.vy);
  if(f.air){
    if(sp>1){const k=f.spin*190*dt/sp,vx=f.vx;f.vx-=f.vy*k;f.vy+=vx*k}
    f.x+=f.vx*dt;f.y+=f.vy*dt;f.z+=f.vz*dt;f.vz-=G*dt;
    if(f.z<=0){f.z=0;f.air=false;const s=surf(f.x,f.y);
      if(s==='water'||s==='oob')return penalty(s);
      if(Math.hypot(f.x-hole.cup.x,f.y-hole.cup.y)<8&&sp<260)return holed();
      f.vx*=SURF[s].land;f.vy*=SURF[s].land;}
  }else{
    const s=surf(f.x,f.y);if(s==='water'||s==='oob')return penalty(s);
    const ns=Math.max(0,sp-SURF[s].dec*dt);
    if(sp>0){f.vx*=ns/sp;f.vy*=ns/sp;const k=f.spin*25*dt/Math.max(sp,1),vx=f.vx;f.vx-=f.vy*k;f.vy+=vx*k}
    f.x+=f.vx*dt;f.y+=f.vy*dt;
    if(Math.hypot(f.x-hole.cup.x,f.y-hole.cup.y)<7&&ns<170)return holed();
    if(ns<3)return settle();
  }
  const tl=f.trail[f.trail.length-1];if(!tl||Math.hypot(tl.x-f.x,tl.y-f.y)>4)f.trail.push({x:f.x,y:f.y-f.z*.35});if(f.trail.length>90)f.trail.shift();
}
function scoreName(n){if(n===1)return'Hole in one!';const d=n-PAR;return({'-3':'Albatross!','-2':'Eagle!','-1':'Birdie!','0':'Par','1':'Bogey','2':'Double bogey'})[d]||`+${d}`}
function finishShot(msg){fly=null;S.phase='busy';S.toast(msg);S.push();setTimeout(S.nextTurn,1300)}
function penalty(s){const p=players.get(fly.id);if(p){p.strokes++;p.ball={...fly.from}}finishShot(s==='water'?'Splash! +1':'Out of bounds! +1')}
function holed(){const p=players.get(fly.id);let m='In!';if(p){p.holed=true;p.ball={...hole.cup};p.total+=p.strokes;m=scoreName(p.strokes)}finishShot(m)}
function settle(){const p=players.get(fly.id);let m='';if(p){p.ball={x:fly.x,y:fly.y};
  if(p.strokes>=10){p.holed=true;p.total+=p.strokes;m='Picked up'}else{const s=surf(p.ball.x,p.ball.y);m=s==='green'?'On the green':s==='sand'?'In the sand':s==='rough'?'In the rough':''}}
  fly=null;S.phase='busy';if(m)S.toast(m);S.push();setTimeout(S.nextTurn,m?1100:600)}

/* ---------- rounds and turns ---------- */
const toTee=()=>{for(const p of players.values())p.ball={...hole.tee}};
function newPlayer(p){p.ball={...hole.tee};p.strokes=0;p.total=0;p.holed=S.phase==='done'}
// Farthest from the pin plays next; null when everyone is in the hole.
function pickNext(){
  const left=[...players.entries()].filter(([,p])=>!p.holed);
  if(!left.length)return null;
  left.sort((a,b)=>distTo(b[1].ball)-distTo(a[1].ball));
  return left[0][0];
}
function newRound(){fly=null;hole=makeHole();holeNo++;for(const p of players.values()){p.ball={...hole.tee};p.strokes=0;p.holed=false}}
function resetRound(){fly=null;for(const p of players.values()){p.ball={...hole.tee};p.strokes=0;p.holed=false}}
function regenerate(){hole=makeHole();toTee()}

/* ---------- what screens and phones show ---------- */
function banner(p){
  const c=clubFor(p.ball);
  return{title:fly?`${p.name} swings`:`${p.name} is up`,color:p.color,
    sub:`${c.n} · ${Math.round(distTo(p.ball)/2)} yds to pin · stroke ${p.strokes+(S.phase==='turn'?1:0)}`,
    meter:fly&&lastShot?lastShot.pow:0};
}
function scores(){
  const rows=[...players.values()].sort((a,b)=>a.total-b.total);
  return{title:`Hole ${holeNo} complete`,cols:['Hole','Total'],rows:rows.map(p=>({name:p.name,color:p.color,vals:[p.strokes,p.total]}))};
}
// Status text for one phone (id = null means a phone that isn't in the game yet).
// a = true turns that phone's controls on.
function phoneView(id){
  const ph=S.phase,mine=id&&players.get(id),cur=players.get(S.turn),myTurn=!!id&&S.turn===id&&ph==='turn';
  if(ph==='lobby')return{t:'You’re in!',s:'Waiting for the host to tee off.'};
  if(ph==='done')return{t:'Hole complete',s:mine?`You took ${mine.strokes} · total ${mine.total}`:'Check the big screen.'};
  if(myTurn){const c=clubFor(mine.ball);return{t:'You’re up!',s:`${c.n} · ${Math.round(distTo(mine.ball)/2)} yds to pin · stroke ${mine.strokes+1}`,a:true}}
  if(mine&&mine.holed)return{t:'You’re in the hole',s:`${mine.strokes} strokes · waiting for the others`};
  return{t:cur?`${cur.name} is up`:'Hang tight',s:fly?'Ball in the air…':'Watch the big screen.'};
}

return{
  words:{start:'Tee off',next:'Next hole',reset:'Reset hole',newRound:'New hole',resetToast:'Hole reset'},
  layout:'swipe',W,H,render,update,newPlayer,pickNext,
  teeOff:toTee,newRound,resetRound,regenerate,
  onInput:shoot,
  round:()=>holeNo,info:()=>`Hole ${holeNo}`,hudLabel:()=>`Hole ${holeNo} · Par ${PAR}`,
  chip:p=>({text:`${p.strokes}${p.holed?' ✓':''}`,done:p.holed}),
  banner,scores,phoneView
};
};
