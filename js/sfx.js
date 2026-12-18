/* Sound effects, made in code with the browser's Web Audio (no sound files).
   Sfx.play(name) for: whoosh, tap, thud, sand, splash, cup, jingle, aww, leaves, turn, fire, boom.
   Browsers only allow sound after a click, so the shell calls Sfx.unlock() on the Host button. */
window.Sfx=(()=>{
let ac=null,master=null,muted=localStorage.getItem('party-mute')==='1';
function unlock(){
  try{if(!ac){ac=new (window.AudioContext||window.webkitAudioContext)();master=ac.createGain();master.gain.value=.5;master.connect(ac.destination)}
    if(ac.state==='suspended')ac.resume()}catch(e){ac=null}
}
function noise(sec){const b=ac.createBuffer(1,Math.max(1,ac.sampleRate*sec|0),ac.sampleRate),d=b.getChannelData(0);for(let i=0;i<d.length;i++)d[i]=Math.random()*2-1;const s=ac.createBufferSource();s.buffer=b;return s}
function env(g,t,peak,a,d){g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(peak,t+a);g.gain.exponentialRampToValueAtTime(.0001,t+a+d)}
function tone(freq,t,dur,type='sine',vol=.4,toFreq){const o=ac.createOscillator(),g=ac.createGain();o.type=type;o.frequency.setValueAtTime(freq,t);if(toFreq)o.frequency.exponentialRampToValueAtTime(toFreq,t+dur);env(g,t,vol,.005,dur);o.connect(g).connect(master);o.start(t);o.stop(t+dur+.05)}
function hiss(t,dur,f0,f1,vol,type='bandpass',q=1.2){const s=noise(dur+.05),f=ac.createBiquadFilter(),g=ac.createGain();f.type=type;f.Q.value=q;f.frequency.setValueAtTime(f0,t);f.frequency.exponentialRampToValueAtTime(f1,t+dur);env(g,t,vol,dur*.25,dur*.75);s.connect(f).connect(g).connect(master);s.start(t);s.stop(t+dur+.05)}
const R={
  whoosh:t=>hiss(t,.28,500,2600,.5),
  tap:t=>{tone(900,t,.06,'triangle',.35,500)},
  thud:t=>{tone(140,t,.14,'sine',.6,55);hiss(t,.06,800,300,.15,'lowpass')},
  sand:t=>hiss(t,.22,1400,500,.35,'lowpass',.7),
  splash:t=>{hiss(t,.6,2400,300,.55,'lowpass',.8);[0,.12,.22].forEach((d,i)=>tone(500+i*180,t+.15+d,.08,'sine',.12,900+i*200))},
  cup:t=>{tone(1250,t,.07,'sine',.35);tone(1650,t+.07,.07,'sine',.3);tone(1100,t+.15,.12,'sine',.3,700)},
  jingle:t=>[523,659,784,1047].forEach((f,i)=>tone(f,t+.25+i*.11,.22,'square',.12)),
  aww:t=>tone(330,t+.2,.6,'triangle',.18,180),
  leaves:t=>{hiss(t,.35,3000,1200,.35,'highpass',.5);hiss(t+.08,.25,2200,900,.2,'bandpass',.8)},
  turn:t=>{tone(660,t,.07,'sine',.15);tone(880,t+.08,.09,'sine',.15)},
  fire:t=>{tone(120,t,.12,'square',.25,45);hiss(t,.18,1800,400,.35,'lowpass',.7)},
  boom:t=>{tone(90,t,.5,'sine',.7,30);hiss(t,.7,900,80,.7,'lowpass',.6);hiss(t,.12,3000,800,.25,'bandpass',.8)}
};
function play(name){if(muted||!ac||!R[name])return;try{R[name](ac.currentTime+.01)}catch(e){}}
return{unlock,play,get muted(){return muted},setMuted(v){muted=!!v;localStorage.setItem('party-mute',muted?'1':'0')}};
})();
