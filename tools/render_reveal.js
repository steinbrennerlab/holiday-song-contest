// Render the holiday record show from the finished reveal soundtrack.
// Node 20+, @napi-rs/canvas 0.1.100, FFmpeg and the Windows fonts below.
//   node tools/render_reveal.js                   # rebuild video and poster
//   node tools/render_reveal.js --sheet           # contact sheet
//   node tools/render_reveal.js --frame 12.5      # full-size proof (seconds)
// The original Three.js / TTS builder remains available in make_reveal_video.py.
const { createCanvas, GlobalFonts, Path2D } = require('@napi-rs/canvas');
const { spawnSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const tools = __dirname;
const video = path.join(tools, '../docs/reveal-intro.mp4');
const poster = path.join(tools, '../docs/reveal-intro-poster.jpg');
const fonts = { fat:'COOPBL', narrow:'GILLUBCD', brush:'BRUSHSCI', bold:'FRAHV', sans:'FRADMCN' };
for (const [family, file] of Object.entries(fonts)) {
  const p = path.join(process.env.REVEAL_FONTS || 'C:/Windows/Fonts', file + '.TTF');
  if (!GlobalFonts.registerFromPath(p, family)) throw Error('Missing font ' + p);
}

const W=1280, H=720, FPS=24;
const { PI, cos, sin, abs, min, max, pow } = Math;
const tau=2*PI, rad=PI/180;
const ink='#101d2a', deep='#05242b', pine='#064544', green='#098279', mint='#79d9bb';
const paper='#fff1cf', white='#fffbee', gold='#ffbf44', amber='#ed8029', red='#ef3b35';
const rose='#ff8c78', wine='#941f30', plum='#501e35', ice='#b9e4d6';
let g, t, voice;
const lerp=(a,b,q)=>a+(b-a)*q;
const clamp=x=>min(1,max(0,x));
const ease=x=>1-pow(1-clamp(x),4);
const smooth=x=>clamp(x)**2*(3-2*clamp(x));
const pop=x=>1+2.35*pow(clamp(x)-1,3)+1.35*pow(clamp(x)-1,2);
function random(seed) {
  return ()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
}
function at(x,y,angle,s,draw,sy=s) {
  if (!s || !sy) return;
  g.save(); g.translate(x,y); g.rotate(angle*rad); g.scale(s,sy);
  draw(); g.restore();
}
function fade(a,draw) {
  if (a<=0) return;
  g.save(); g.globalAlpha*=clamp(a); draw(); g.restore();
}
function shape(p,c,l=0) {
  if (l) {g.lineWidth=l;g.strokeStyle=c;g.stroke(p);}
  else {g.fillStyle=c;g.fill(p);}
}
const paths=new Map();
function svg(d,c,l) {
  if (!paths.has(d)) paths.set(d,new Path2D(d));
  shape(paths.get(d),c,l);
}
function line(x,y,a,b,c,w=3) {
  g.beginPath();g.moveTo(x,y);g.lineTo(a,b);g.strokeStyle=c;g.lineWidth=w;g.stroke();
}
function box(x,y,w,h,c,r=0) {
  g.fillStyle=c;
  if (!r) g.fillRect(x,y,w,h);
  else {g.beginPath();g.roundRect(x,y,w,h,r);g.fill();}
}
function oval(x,y,rx,ry,c,l=0) {
  g.beginPath();g.ellipse(x,y,rx,ry,0,0,tau);
  if (l){g.lineWidth=l;g.strokeStyle=c;g.stroke();}
  else {g.fillStyle=c;g.fill();}
}
function circ(x,y,r,c,l) { oval(x,y,r,r,c,l); }
function arc(x,y,r,a,b,c,l=3) {
  g.beginPath();g.arc(x,y,r,a*rad,b*rad);g.strokeStyle=c;g.lineWidth=l;g.stroke();
}
function gradient(x0,y0,x1,y1,...colors) {
  const grad=g.createLinearGradient(x0,y0,x1,y1);
  colors.forEach((c,i)=>grad.addColorStop(i/(colors.length-1),c));return grad;
}
// Size by actual ink bounds so that accents and script swashes stay in frame.
function type(str,x,y,size,c=paper,f='fat',width=1120,tracking=0,shadow=0,shade=ink) {
  g.save();g.font=size+'px '+f;g.letterSpacing=tracking+'px';
  const m=g.measureText(str), w=m.actualBoundingBoxLeft+m.actualBoundingBoxRight;
  const k=min(1,width/w);
  g.translate(x,y);g.scale(k,k);
  const dx=(m.actualBoundingBoxLeft-m.actualBoundingBoxRight)/2;
  const dy=(m.actualBoundingBoxAscent-m.actualBoundingBoxDescent)/2;
  if (shadow) {
    g.fillStyle=shade;
    for(let i=shadow;i>0;i-=1.5)g.fillText(str,dx+i*.55,dy+i);
  }
  g.fillStyle=c;g.fillText(str,dx,dy);g.restore();
}
function glint(x,y,r,c=gold,tilt=0) {
  at(x,y,tilt,r/50,()=>svg('M0 -60 Q4 -5 41 0 Q4 4 0 60 Q-4 5 -41 0 Q-4 -5 0 -60',c));
}
function spark(x,y,r,c=paper) {
  glint(x,y,r*(.74+.26*sin(t*4+x)),c,9*sin(t*1.9+y));
}
function star(x,y,r,c=paper,angle=0) {
  at(x,y,angle,r/50,()=>svg('M0 -50 L14 -16 50 -15 22 8 30 42 0 23 -30 42 -22 8 -50 -15 -14 -16 Z',c));
}
function note(x,y,s,a,c) {
  at(x,y+8*sin(t*2+x),a+6*sin(3*t+y),s,()=>{
    svg('M-4 1V-53L46 -64V-8H39V-47L3 -39V1Z',c);
    oval(-10,1,14,10,c); oval(33,-8,14,10,c);
  });
}
function rule(x,y,w,c=gold) {
  at(x,y,0,w/400,()=>svg('M-200 5 Q-120 -9 177 -4 Q219 -3 181 1 Q-83 2 -200 9Z',c));
}
function kicker(str,x,y,w,c=gold) {
  type(str,x,y,33,c,'sans',w,4);
}
function ribbon(str,x,y,w,c=red,fc=paper) {
  at(x,y,-3,1,()=>{
    at(0,0,0,w/500,()=>{
      svg('M-298 -20H298L278 8 298 37H-298L-278 8Z',wine);
      svg('M-250 -32H250V37L212 27H-212L-250 37Z',plum);
      box(-250,-34,500,62,c);
    },1);
    type(str,0,-4,36,fc,'bold',w-22,1);
  });
}
function vinyl(x,y,r,c=red,spin=1) {
  at(x,y,spin*t*43,r/200,()=>{
    circ(0,0,200,'#090f1c');circ(0,0,195,ink);
    for(let i=76;i<194;i+=5) circ(0,0,i,i%25===1?'#0b1121':'#263744',i%25===1?4:1.7);
    for(const a of [0,180]) {
      for(const [b,e,col] of [[5,35,'#abd9e51f'],[12,21,'#cfe4e822'],[39,43,'#abd9e51f']])
        arc(0,0,135,a+b,a+e,col,113);
    }
    circ(0,0,71,c);circ(0,0,64,paper,1.5);circ(0,0,23,ink,1);
    star(0,-43,15);for(const a of [-1,1])star(a*28,-36,7);
    box(-30,35,60,4,paper);box(-18,44,36,2,paper);
    circ(0,0,9,ink);circ(0,0,6,paper);
  });
}
function holly(x,y,s,a=0) {
  at(x,y,a,s,()=>{
    for(const b of [-48,26,96])at(0,0,b,1,()=>{
      svg('M0 0 Q25 -4 33 -32 Q63 -20 81 -38 Q93 -19 134 -24 Q113 -3 109 19 Q80 9 65 33 Q47 7 0 0',green);
      svg('M0 0 Q68 4 134 -24 Q113 -3 109 19 Q80 9 65 33 Q47 7 0 0',pine);
      svg('M2 0 Q60 3 112 -16',mint,2);
    });
    for(const [a,b] of [[-8,-15],[20,-4],[-6,15]]){
      circ(a,b,17,wine);circ(a-2,b-3,15,red);circ(a-6,b-9,4,paper);
    }
  });
}
const rand=random(7);
const flakes=Array.from({length:75},()=>[rand()*W,rand()*H,1+rand()*2.3,7+rand()*16]);
function scenery(base,light,focus=340) {
  const bg=g.createRadialGradient(focus,335,20,focus,335,1080);
  bg.addColorStop(0,light);bg.addColorStop(1,base);
  box(0,0,W,H,bg);
  // Offset halftone dots at the cropped corners of the sleeve.
  for(const side of [0,1])at(side*W,side*H,side*180,1,()=>{
    for(let j=0;j<18;j++)for(let i=0;i<32-j*1.75;i++)
      circ(i*13+j%2*6,13*j,4.8*(1-(i+1.75*j)/32),'#070b2350');
  });
  for(const [x,y,r,s] of flakes) {
    circ(x+13*sin(x+t*.45),(y+t*s)%740-10,r,'#fffada66');
  }
  for(const [x,y,r] of [[65,181,19],[1155,62,19],[505,60,14],[70,580,23],[1218,481,20],[833,660,12],[631,191,12],[314,650,17]])
    spark(x,y,r,x%2?gold:mint);
}
function ornament(x,y,s,c) {
  at(x,-5,3*sin(t*1.6+x),s,()=>{
    line(0,0,0,y, paper,2);
    box(-10,y-14,20,18,gold,3);
    circ(0,y+30,34,c);circ(-10,y+21,20,'#fff1cf19');
    glint(-10,y+20,11,paper);arc(0,y+30,27,15,80,'#531b343d',4);
  });
}
function burst(x,y,r,col,n=20) {
  at(x,y,4*t,1,()=>{
    for(let j=0;j<n;j++)at(0,0,360*j/n,r/300,()=>svg('M0 0L-15 -300 22 -300Z',col));
  });
}
function mic() {
  line(0,45,0,350,ink,25);line(-3,45,-3,350,gold,11);
  svg('M-67 -4 V23 C-67 115 67 115 67 23 V-4',ink,22);
  svg('M-67 -4 V23 C-67 115 67 115 67 23 V-4',gold,11);
  box(-58,-99,116,173,ink,53);
  box(-51,-93,102,157,gradient(-50,0,48,0,ice,white,gold,amber),49);
  box(-41,-80,82,132,ink,40);
  for(let i=-3;i<=3;i++) {
    const w=42-abs(i)**3*.46;
    box(-w,i*16-19,w*2,6,i>0?gold:paper,3);
  }
  box(-6,-88,12,139,paper,6);
  circ(0,20,21,ink);circ(0,20,16,red);star(0,20,11);
  glint(-33,-79,13+voice*7);
}
function santa(x,y,s,cocoa=false) {
  const bob=4*sin(t*3.5)+voice*4;
  at(x,y,0,s,()=>{
    // Coat, scarf and fur collar
    svg('M-320 410 Q-332 110 -160 94 L133 89 Q298 106 325 408Z',wine);
    svg('M-292 410 Q-286 112 -154 108 H102 Q269 124 280 410Z',red);
    box(-25,235,51,215,paper);
    for(let i=0;i<2;i++)circ(0,307+66*i,13,ink);
    at(0,-bob,-6+sin(t*2.7)*2+voice*2,1,()=>{
      // Drooping velvet cap, band and pom
      svg('M-189 -87 Q-161 -275 5 -286 Q102 -305 215 -164 Q135 -188 110 -167 L166 -56Z',wine);
      svg('M-174 -116 Q-135 -277 3 -286 Q92 -295 214 -165 Q113 -207 69 -176 L143 -113Z',red);
      svg('M-124 -169 Q-54 -268 50 -256 Q-51 -231 -78 -168Z','#ff6350');
      svg('M84 -210 Q105 -169 156 -122L129 -113Z',wine);
      circ(210,-166+5*sin(t*3),41,paper);
      circ(218,-179+5*sin(t*3),28,white);
      // Headphones behind face
      arc(0,-29,183,164,371,ink,27);arc(0,-29,186,168,348,gold,7);
      for(const d of [-1,1])at(0,0,0,d,()=>{
        box(134,-78,73,145,ink,30);
        box(174,-68,38,121,gold,15);
        box(186,-55,32,96,red,16);
        line(198,-35,198,5,rose,5);
      },1);
      // Sculpted scallops along beard, cool reflected shadows
      for(const [a,b,r] of [[-112,74,74],[110,75,72],[-83,140,75],[82,132,80],[-27,184,68],[29,180,60]])circ(a,b,r,ice);
      svg('M-159 -31 Q-221 45 -159 107 Q-169 177 -100 178 Q-82 224 -42 213 Q-3 271 38 212 Q105 218 112 165 Q181 137 158 91 Q199 41 146 -30Z',paper);
      oval(0,42,155,135,white);
      oval(3,-34,153,117,'#e57654');
      oval(15,-42,137,111,'#ffb681');
      for(const d of [-1,1]) {
        oval(107*d,11,34,24,'#fb6758');
        for(const a of [-1,0,1])circ(106*d+a*10,9+abs(a)*4,2.8,wine);
      }
      svg('M-150 -71 Q-20 -99 152 -57',wine,46);
      svg('M-154 -88 Q-28 -119 147 -77',paper,60);
      svg('M-151 -99 Q-27 -124 142 -89',white,32);
      holly(-110,-111,.46,-110);
      for(const d of [-1,1])at(d*62,-12,d*6,1,()=>{
        svg('M-24 -24 Q-3 -42 22 -27',white,13);
        const blink=(t+.17)%3.7;
        if (blink<.14 || voice>.81)svg('M-13 4 Q0 -14 14 4',ink,6);
        else {oval(5,0,8,13,ink);circ(7,-5,2.8,white);}
        circ(0,7,39,ink,5);
        arc(0,7,35,193,250,white,3);
      });
      svg('M-24 -7 Q0 -25 24 -7',ink,5);
      const open=8+voice*37;
      oval(6,86,39-voice*9,open,plum);
      oval(7,87+open*.62,18,open*.3,red);
      for(const d of [-1,1])at(4,35+voice*3,d*voice*4,d,()=>{
        svg('M0 0 Q50 -1 75 25 Q107 54 145 14 Q143 93 64 91 Q16 90 0 34Z',ice);
        svg('M0 0 Q40 -15 79 20 Q108 46 144 8 Q128 79 68 77 Q25 77 -3 28Z',white);
      },1);
      oval(4,25,39,26,wine);oval(6,19,38,24,red);oval(0,10,15,6,rose);
      svg('M-43 161 Q-18 186 9 159 M57 140 Q80 150 91 119 M-103 112 Q-95 136 -72 135',ice,6);
    });
    if(cocoa)at(159,157+8*sin(3*t),6,1,()=>{
      for(const i of [-1,0,1])at(i*33,-14,6*sin(t*4+i),1,()=>{
        svg('M0 0 Q20 -23 1 -45 T3 -90','#fffbee92',6);
      });
      circ(68,55,40,paper,14);box(-80,0,154,139,pine,24);
      oval(-3,4,76,15,paper);oval(-3,6,64,10,plum);
      star(-3,70,38,gold,10);
      oval(-93,136,82,54,wine);oval(-95,126,76,48,red);
      oval(-71,85,32,40,red);box(-201,121,61,104,paper,30);
    });
    else at(200,204+sin(1.8*t)*3,10,1.08,mic);
  });
}
function host(elapsed,final=false,mug=false) {
  scenery(deep,green);
  const zoom=final?1:.945+.18*(1-ease(elapsed/1.65))+.012*sin(t*1.9);
  at(313,362,0,zoom,()=>{
    burst(0,0,540,'#79d9bb18');
    circ(0,0,300,gold,2);circ(0,0,288,paper);
    vinyl(0,0,282,red,-.32);
    santa(-4,18,1.12,mug);
    note(-238,-132,.9,-17,gold);note(259,-46,.85,12,mint);
    spark(-228,86,28); spark(180,-219,19,gold);
  });
  ornament(57,93,.95,red);ornament(113,60,.68,gold);
  ornament(1223,117,.84,red);ornament(1168,66,.58,mint);
}
function opening(e) {
  host(e);
  at(898,350,-5+sin(t)*.45,1,()=>{
    const q=ease((e-1.12)/.6);
    fade(q,()=>kicker('WESTWOOD  •  STEINBRENNER',0,-235-32*(1-q),518,mint));
    for(const [i,str] of ['Song','Contest'].entries()){
      const amount=pop((e-.09-.19*i)/.65);
      at(0,-120+137*i,0,amount,()=>{
        type(str,4,7,174,ink,'fat',642,0,13);
        type(str,0,0,174,paper,'fat',642,0,11,red);
      });
    }
    fade(ease((e-2.1)/.6),()=>{
      type('2026 Live Reveal',0,169,99,gold,'brush',566,0,5);
      rule(-6,228,500,red);
    });
    spark(-266,-128,36,gold);spark(251,-114,34,gold);
  });
  holly(1225,670,.88,167);
}

function counts(e) {
  host(t);
  at(892,347,-4,1,()=>{
    for (const [i,n,label] of [[0,'11','PLAYERS'],[1,'22','MYSTERY TRACKS']]){
      at(0,i*216-133,0,pop((e-1.05*i)/.48),()=>{
        type(n,-168,0,153,gold,'fat',178,0,8);
        type(label,126,0,88,paper,'narrow',333,0,6);
      });
    }
    rule(0,-20,533,red);
    at(0,209,0,pop((e-2.57)/.38),()=>ribbon('THE BIGGEST SHOWDOWN YET',0,0,501));
  });
}
function trophy(x,y,s,label,q=false) {
  at(x,y,0,s,()=>{
    oval(0,138,111,15,'#040d2155');
    const metal=gradient(-90,0,90,0,amber,gold,white,gold,amber,gold);
    for(const d of [-1,1])at(0,0,0,d,()=>{
      svg('M69 -84 Q138 -115 117 -50 Q99 -2 60 -9',amber,20);
      svg('M69 -88 Q138 -119 117 -54 Q99 -6 60 -13',gold,14);
    },1);
    svg('M-87 -108 Q-85 -5 -44 12 Q-9 29 -19 54 L-53 77H53L19 54 Q9 29 44 12 Q85 -5 87 -108Z',metal);
    box(-94,-116,188,17,gold,7);box(-93,-116,185,6,paper,3);
    box(-32,31,64,12,amber,6);
    box(-79,70,158,66,ink,8);box(-65,78,130,47,gold,4);
    type(label,0,101,38,ink,'bold',114);
    if(q) type('?',0,-44,93,wine);
    else star(0,-44,41,wine);
    spark(-77,-105,23,white);
  });
}
function champs(e) {
  scenery(plum,wine,915);burst(938,327,690,'#ffae7320');
  ornament(73,86,.92,gold);ornament(1209,119,.7,mint);
  at(334,348,-5,1,()=>{
    kicker('THE MILLION-DOLLAR QUESTION',0,-206,544);
    type('Can John',0,-77,115,paper,'fat',548,0,8);
    at(0,61,0,pop((e-1.85)/.54),()=>type('three-peat?',0,0,117,gold,'fat',571,0,8));
    fade(ease((e-4.05)/.55),()=>ribbon('TOP SONG  +  TOP POINTS',0,212,474,pine));
  });
  const lift=ease((e-4.15)/.7);
  trophy(930,311-100*lift,1.25*pop((e-.25)/.7),'2026',true);
  for(let i=0;i<2;i++) trophy(770+315*i,514,1.02*pop((e-4.15-i*.38)/.63),String(2024+i));
  holly(1230,671,.84,170);
}
function crown(x,y,s) {
  at(x,y,-10+sin(t*2)*4,s,()=>{
    svg('M-172 46L-218 -129 -84 -41 0 -203 92 -41 218 -129 172 46Z',gold);
    svg('M-172 46L-218 -129 -84 -41 0 -203 -32 46ZM172 46L218 -129 69 46Z',amber);
    box(-182,30,364,55,gold,10);box(-182,30,364,10,paper,5);
    for(let i=-2;i<=2;i++)star(i*68,60,18,wine);
    for(const [a,b] of [[-218,-129],[218,-129],[0,-203]]) {
      circ(a,b,24,gold);spark(a-8,b-9,21,white);
    }
    svg('M0 -97L35 -40 0 11 -35 -40Z',wine);svg('M0 -97L35 -40 0 -32Z',red);
  });
}
function nearMiss(e) {
  scenery(deep,green);burst(316,360,582,'#ffefb414');
  ornament(1211,132,.8,red);ornament(83,123,.76,gold);
  const lift=ease((e-3.7)/.65);
  crown(310,402-99*lift+9*sin(t*2),.99);
  at(320,512,0,pop((e-3.75)/.53),()=>{
    type('2 points',0,0,118,gold,'brush',493,0,6);
    kicker('FROM THE CROWN',0,94,424,paper);
  });
  at(883,343,-5,1,()=>{
    kicker('THE 2025 RUNNER-UP',0,-189,473,mint);
    type('The',0,-98,87,gold,'brush',400);
    type('Jeannette',0,5,132,paper,'fat',649,0,8);
    type('trap?',0,136,148,paper,'fat',480,0,8);
    spark(224,118,38,gold);spark(-244,95,30,gold);
  });
  holly(1230,672,.86,175);
}
function heart(x,y,s,c) {
  at(x,y,0,s,()=>svg('M0 84C-29 48 -101 12 -87 -43 Q-60 -115 0 -61 Q60 -115 87 -43 C101 12 29 48 0 84Z',c));
}
function magnet() {
  at(-22,35,-33,1,()=>{
    svg('M-90 -95V12 A90 90 0 1 0 90 12V-95',wine,72);
    svg('M-90 -95V12 A90 90 0 1 0 90 12V-95',red,62);
    for (const d of [-1,1]) {
      box(d*90-31,-106,62,51,paper);
      line(d*90-15,-81,d*90+15,-81,ink,7);
      if(d===1)line(d*90,-96,d*90,-66,ink,7);
      at(d*88,-155,0,d,()=>svg('M0 33L-12 -5 3 0 -15 -47 19 6 3 3Z',gold),1);
    }
  });
  heart(90,-81,.72+sin(4*t)*.06,paper);
}
function palm() {
  circ(3,-44,123,gold);
  for(let i=0;i<7;i++)box(-191,7+i*23,382,6+i*2,red);
  for (const d of [-1,1]) at(d*126,187,d*12,d*.83,()=>{
    svg('M-27 0 Q4 -203 0 -302 Q10 -198 18 0Z',ink);
    for(let i=0;i<7;i++)at(0,-300,i*38-177,1,()=>{
      svg('M0 0 Q45 -90 135 -46 Q99 -42 76 -22L74 -36 63 -19 50 -12 55 -29 40 -7Z',ink);
    });
  },d===1 ? .78 : 1.02);
  svg('M-180 125 Q0 120 180 156V181H-180Z',ink);
}
function poet() {
  heart(-14,25,1.63,red);
  at(24,4,34,1,()=>{
    svg('M0 156 Q-15 25 -66 -12 L-47 -10 Q-88 -56 -51 -113 Q-22 -175 25 -202 Q72 -133 52 -58 L26 -33 49 -42 Q38 -2 10 20Z',paper);
    svg('M0 126 Q12 -50 23 -173',wine,4);
  });
}
function guitar() {
  at(-13,19,36,.9,()=>{
    svg('M-20 -91 Q-109 -108 -72 -47 Q-48 -11 -93 24 C-163 109 -48 184 32 149 Q147 115 88 34 Q53 -6 90 -73 L33 -42Z',ink);
    svg('M-33 -61 Q-66 -59 -39 -24 Q-12 14 -55 48 Q-100 112 51 85 Q17 27 48 -19 L23 -12Z',paper);
    box(-18,-187,36,236,wine);
    box(-25,-249,47,74,ink,10);
    for(let j=0;j<3;j++)for(let d of [-1,1])circ(d*28,-234+j*22,6,paper);
    for(let j=0;j<14;j++)line(-16,-170+j*14,16,-170+j*14,amber,3);
    for(let j=-1;j<2;j++)line(j*9,-217,j*9,68,gold,3);
    box(-29,59,58,16,ink);
    star(36,113,20,gold);
  });
}
function roseArt() {
  svg('M-109 195 Q-52 1 91 -80',mint,9);
  svg('M-61 94 Q34 35 109 102 Q30 138 -61 94 M-59 94 Q-166 36 -132 -57 Q-41 -29 -59 94',green);
  at(34,-57,20,.86,()=>{
    for(let i=0;i<6;i++)at(0,0,60*i,1,()=>{
      oval(0,-60,82,73,wine);oval(-6,-66,73,68,red);
    });
    for(let i=0;i<4;i++)at(0,0,77*i,1-i*.18,()=>{
      svg('M-105 -32 Q-76 -155 75 -65 Q121 6 20 48 Q103 -68 -105 -32',wine);
      svg('M-105 -32 Q-39 -129 75 -65 Q15 -130 -105 -32',rose);
    });
  });
}
function trumpet() {
  at(0,6,-28,1,()=>{
    svg('M-140 -26H32 Q141 -24 166 -126 V77 Q138 -6 31 -3H-140Z',gold);
    box(154,-121,18,199,paper,7);box(-169,-22,30,17,paper,5);
    box(-169,-34,10,40,gold,5);
    svg('M81 -8 Q138 96 15 92H-78 Q-155 92 -120 20 H52',gold,16);
    for(let i=0;i<3;i++) {
      const x=-67+i*38;
      box(x-9,-47,20,122,amber,6);box(x-7,-47,8,122,paper,4);
      box(x-4,-81+6*sin(8*t+i),9,41,paper);
      box(x-14,-81+6*sin(8*t+i),30,8,gold,4);
    }
  });
}
// An illustrated sleeve and a moving turntable for each musical clue.
const singles=[
  ['THE MAGNETIC FIELDS',['All My','Little Words'],'Doubling down','or a frame-up?',magnet,green,deep,'#0b645f'],
  ['BAD BUNNY',['Si Veo a','Tu Mamá'],'Did Jeannette','skip this one?',palm,red,plum,wine],
  ['JEANETTE',['Corazón','de Poeta'],'The artist’s name?','Jeanette!',poet,pine,deep,green],
  ['DYLAN   •   MARLEY   •   BAND',['Classic','Rock'],'Jai’s comeback?','',guitar,red,plum,wine],
  ['EDGARDO DONATO',['El Adiós'],'Sophia’s tango?','',roseArt,ink,deep,pine],
  ['DON CHERRY',['Brown Rice'],'A wild deep cut','',trumpet,'#253954',plum,wine]
];
function single(e,i) {
  const [artist,title,lead,tag,art,sleeve,base,light]=singles[i];
  scenery(base,light);ornament(1212,104,.91,gold);
  const swift=i>2, reveal=ease(e/(swift ? .25 : .52));
  const scale=.985+.01*e;
  at(287-350*(1-reveal),362,-7+1.1*sin(2*t),scale,()=>{
    const slide=ease((e-.06)/(swift ? .45 : .95));
    vinyl(156*slide,12,202,i%2?green:red,1.5);
    box(-209,-202,442,442,'#070e2170');box(-220,-220,440,440,paper);
    g.save();g.beginPath();g.rect(-205,-205,410,410);g.clip();
    box(-205,-205,410,410,sleeve);burst(0,0,310,'#fff4cb18',26);
    art();spark(-144,99,19);spark(131,-120,27,gold);spark(-125,-148,13);
    g.restore();
    for(let j=0;j<3;j++)box(-219,133+16*j,438,11,[gold,paper,red][j]);
    box(-205,171,410,34,ink);type('W S    •    2 0 2 6      /      0 '+(i+1),0,188,19,paper,'bold',371,2);
  });
  at(942+80*(1-reveal),345,-4,1,()=>{
    const one=title.length===1;
    kicker(artist,0,one?-132:-176,510,base===deep?mint:gold);
    title.forEach((v,j)=>type(v,0,one?-23:j*110-70,134,paper,'fat',539,0,8));
    rule(0,one?68:132,439,base===deep?red:gold);
    const delay=swift ? .15 : (i===0 ? 2.37 : .55);
    const q=pop((e-delay)/.42);
    at(0,one?160:tag?207:214,0,q,()=>{
      type(lead,0,0,tag?51:70,gold,tag?'bold':'brush',512);
      if(tag)type(tag,0,69,78,i===2?gold:paper,'brush',506);
    });
  });
}

function bell(x,y,s,angle) {
  at(x,y,angle,s,()=>{
    circ(0,-3,30,amber,14);
    const body=gradient(-141,0,140,0,amber,gold,paper,gold,amber,gold);
    svg('M-144 229 Q-96 175 -102 110 C-105 -25 105 -25 102 110 Q96 175 144 229Z',body);
    svg('M-111 166 Q0 137 111 166 L118 190 Q0 157 -118 190Z',amber);
    oval(0,230,150,38,body);oval(0,236,137,26,wine);
    circ(30*sin(-angle*rad),242,35,amber);circ(30*sin(-angle*rad)-7,239,26,gold);
    star(0,97,40,wine);spark(-78,57,23,white);
  });
}
function bells(e) {
  scenery(deep,pine);burst(349,284,520,'#79d9bb19');
  ornament(1208,122,.83,red);ornament(1152,93,.56,gold);
  const strike=smooth((e-4)/.4);
  const swing=(10+strike*5)*sin(e*5);
  at(339,232+21*sin(e*2),0,1,()=>{
    for (let d of [-1,1]) {
      bell(d*49,0,.94,-d*28+swing);
      at(0,0,0,d,()=>{
        svg('M0 0 Q41 -175 182 -101 Q248 -5 24 24 L133 41 90 64 99 112 Q12 75 0 0Z',wine);
        svg('M0 0 Q41 -175 182 -101 Q211 -3 8 10 L113 41 79 62 83 93 Q25 64 0 0Z',red);
        svg('M24 -5 Q87 -89 152 -71 Q172 -22 24 -5',wine);
      },1);
    }
    box(-40,-44,80,81,red,23);holly(0,0,.52,-65);
  });
  const intro=1-smooth((e-3.7)/.36);
  at(922,338,-6,intro,()=>{
    kicker('A HOLIDAY PLOT TWIST',0,-162,492,mint);
    type('Hold my',0,-49,113,paper,'fat',511,0,7);
    type('sleigh bells!',0,84,122,gold,'brush',566,0,6);
    rule(0,164,460,red);
  });
  at(922,295,-5,pop((e-3.92)/.5),()=>{
    type('2 versions',0,-140,91,gold,'brush',493);
    type('Carol of',0,-16,121,paper,'fat',551,0,8);
    type('the Bells',0,112,124,paper,'fat',565,0,8);
  });
  at(640,604,0,pop((e-4.62)/.54),()=>{
    type('SAMUEL KIM',-339,0,49,paper,'bold',333);
    type('vs.',-105,0,63,gold,'brush',90);
    type('TRANS-SIBERIAN ORCHESTRA',261,0,49,paper,'bold',610);
  });
  holly(40,662,.66,-49);
}
function detective(e) {
  scenery('#101b35','#12515b');
  const trick=smooth((e-3.18)/.45);
  at(321,354,-6,1-.23*trick,()=>{
    vinyl(0,0,255,red,.52);
    for(let d of [-1,1]) {
      at(d*104,0,d*-12,1,()=>{
        oval(0,0,99,60,paper);circ(17*sin(2*t),1,38,ink);
        circ(17*sin(2*t)-10,-15,9,white);
      });
    }
    svg('M-204 -95 L-145 -271 Q-118 -310 -38 -270 Q10 -245 68 -271 Q124 -293 145 -233 L208 -61Z',gold);
    svg('M-194 -126 Q0 -154 177 -141 L195 -82H-211Z',wine);
    svg('M-306 -68 Q-132 -134 293 -101 Q317 -84 267 -77 Q31 -69 -255 -33 Q-305 -32 -306 -68Z',amber);
    at(102+83*sin(e*2),20+19*cos(e*3),-32+sin(2*t)*14,1,()=>{
      box(-28,126,56,186,ink,22);box(-22,139,44,161,red,17);
      box(-25,137,50,20,gold,3);circ(0,0,128,'#79d9bb42');
      circ(0,0,126,ink,29);circ(0,0,126,gold,18);
      arc(0,0,97,197,240,white,11);spark(-109,-71,23);
    });
  });
  at(916,328,-4,1-trick,()=>{
    kicker('DEFENDING TOP DETECTIVES',0,-187,573,mint);
    type('Adam &',0,-71,129,paper,'fat',529,0,8);
    type('Sharon',0,64,129,paper,'fat',556,0,8);
    ribbon('TIED AT 14 OUT OF 21',0,224,435);
  });
  for (const [i,a,b] of [[0,'Sharon’s','stealth'],[1,'Tyler’s','wildcards']]) {
    at(719+i*321,343+10*sin(4*t+i),i?5:-5,.94*pop((e-3.28-i*1.22)/.41),()=>{
      box(-141,-192,282,401,ink,16);box(-141,-203,282,401,paper,16);
      const c=i?pine:wine;
      for(const d of [-1,1])star(101*d,158*d,21,c);
      if(i)star(0,-73,69,red,t*14);
      else {oval(0,-73,77,43,c);circ(0,-73,34,paper);circ(9,-73,21,ink);}
      type(a,0,34,58,c,'brush',256);
      type(b,0,101,62,c,'fat',250);
    });
  }
  ornament(69,109,.8,red);ornament(1214,84,.8,gold);
}
function gift(x,i,name,amount) {
  const c=[green,red,gold,mint][i], trim=[gold,paper,wine,red][i];
  at(x,493-24*amount,-4+sin(t*3+i)*3,1,()=>{
    oval(0,153,124,23,'#0e132649');
    box(-108,-56,216,190,c,6);box(-108,-53,216,29,'#08142755');
    for(let a=-88;a<100;a+=34)for(let b=0;b<135;b+=37)circ(a,b,5,'#fffcda66');
    box(-21,-36,42,170,trim);
    at(0,-74-47*amount,(i%2?1:-1)*amount*9,1,()=>{
      for (let d of [-1,1])at(0,0,0,d,()=>{
        svg('M0 -12 C-5 -127 114 -101 58 -50 Q29 -23 0 -12',trim,17);
      },1);
      box(-121,-24,242,52,c,6);box(-24,-24,48,52,trim);
    });
    if (amount>0)at(0,41,3,amount,()=>{
      box(-119,-39,238,87,ink,6);box(-119,-45,238,87,paper,6);
      type(name,0,0,58,ink,'fat',214);
      spark(97,-43,20,gold);
    });
    else type('?',0,38,88,ink);
  });
}
function newcomers(e) {
  scenery(plum,wine,640);burst(640,390,860,'#feae8b16');
  ornament(102,88,1,gold);ornament(1179,67,1,mint);
  at(640,124,-4,1,()=>{
    type('4 new players',0,0,117,paper,'fat',910,0,9);
    rule(0,74,695,gold);
  });
  ['Dave','David','Giang','Jessie'].forEach((n,i)=>{
    const arrive=pop((e-[1.68,2.19,2.68,3.34][i])/.36);
    gift(199+i*294,i,n,arrive);
  });
  holly(39,675,.77,-35);holly(1233,668,.77,160);
}
function countdown(e) {
  scenery(deep,green,650);burst(640,336,935,'#fffbdd15');
  for (const [i,n,label,when,c] of [[0,'4','PRIZES',0,red],[1,'22','SECRETS',.84,green],[2,'0','MERCY',1.98,red]]) {
    at(232+408*i,310,0,pop((e-when)/.38),()=>{
      vinyl(0,0,191,c,1.5);circ(0,0,137,c);
      type(n,0,-4,174,paper,'fat',226,0,7);
      type(label,0,258,72,gold,'bold',359,3,6);
      spark(-140,-125,30);
    });
  }
}
const pieces=Array.from({length:155},()=>[rand()*W,rand()*1050,110+rand()*169,rand()*6.28]);
function confetti(e) {
  for(const [x,y,v,a] of pieces) {
    const u=x+64*sin(2*t+a), h=(y+v*e)%1050-230;
    if(u>580&&u<1208&&h>114&&h<608 || u>89&&u<483&&h>113&&h<495) continue;
    at(u,h,160*sin(a+t),1,()=>box(-6,-11,12,22,[red,gold,mint,paper][Math.floor(v)%4]),sin(6*t+a));
  }
}
function finale(e,mug) {
  host(e,true,mug);
  if(mug) {
    at(888,330,-6,1,()=>{
      type('Grab your',0,-136,104,gold,'brush',520);
      type('cocoa!',0,-9,171,paper,'fat',555,0,10);
      at(0,169,0,pop((e-.88)/.44),()=>ribbon('BRACE FOR PLOT TWISTS',0,0,513));
    });
  } else {
    at(887,350,-5,1,()=>{
      type('It’s time for',0,-200,99,gold,'brush',544,0,5);
      at(0,3,0,pop((e-.41)/.46),()=>{
        type('The',0,-84,104,paper,'fat',350,0,9,red);
        type('Reveal!',14,61,181,paper,'fat',612,0,13,red);
        rule(0,160,523,gold);
        kicker('2026  •  SONG CONTEST',0,227,505,mint);
        spark(-195,-96,35,gold);spark(200,-76,32,gold);
      });
    });
    if(e>.54)confetti(e-.54);
  }
}
// Seconds on the original mix. Keep short musical cuts crisp, wipe between acts.
const cuts=[
  [0,opening],[6.19,counts],[10.25,champs,true],[18.62,e=>single(e,0),true],
  [24.17,nearMiss,true],[31.13,e=>single(e,1),true],[35.46,e=>single(e,2)],
  [39.18,bells,true],[47.49,e=>single(e,3),true],[50.24,e=>single(e,4)],
  [52.91,e=>single(e,5)],[56.31,detective,true],[62.15,newcomers,true],
  [68.34,countdown,true],[71.74,e=>finale(e,true),true],[74.11,e=>finale(e,false)]
];
function wipe(dt) {
  const x=lerp(-975,2255,(dt+.22)/.44);
  at(x,360,15,1,()=>{
    box(-835,-821,1670,1642,green);
    for (const d of [-1,1])at(0,0,0,d,()=>{
      box(615,-821,220,1642,red);box(703,-821,74,1642,gold);box(772,-821,35,1642,paper);
    },1);
  });
}

// Static ink texture, reused across frames for efficient web compression.
function grain() {
  const tile=createCanvas(480,360), ctx=tile.getContext('2d');
  const img=ctx.createImageData(tile.width,tile.height), rng=random(1984);
  for(let i=0;i<img.data.length;i+=4) {
    const tone=rng()<.5?0:255;
    img.data.fill(tone,i,i+3);img.data[i+3]=rng()**3*7;
  }
  ctx.putImageData(img,0,0);return tile;
}
const texture=grain();
function command(args) {
  const r=spawnSync('ffmpeg',['-loglevel','error',...args],{maxBuffer:16*1024*1024});
  if (r.status!==0) throw r.error || Error(r.stderr.toString());
  return r.stdout;
}
// Only use decoded samples to animate mouth motion. Copy the AAC packets at mux time.
function envelope() {
  const pcm=command(['-i',video,'-map','0:a:0','-f','f32le','-ar','24000','-ac','1','-']);
  const audio=new Float32Array(pcm.buffer,pcm.byteOffset,pcm.length/4);
  const env=[];
  for (let i=0;i<audio.length;i+=1000) {
    let sum=0;
    for(let j=i;j<Math.min(i+1000,audio.length);j++)sum+=audio[j]**2;
    const v=clamp((Math.sqrt(sum/1000)-.019)*6);
    env.push(v*.71+(env.at(-1)||0)*.29);
  }
  return env;
}
const env=envelope();
function draw(canvas,time) {
  g=canvas.getContext('2d');t=time;
  voice=t<.54 || t>76.93?0:env[Math.round(t*FPS)]||0;
  g.save();g.scale(canvas.width/W,canvas.height/H);
  g.lineCap='round';g.lineJoin='round';
  const [start,scene]=cuts.findLast(([at])=>t>=at);
  scene(t-start);
  for(const [at,,transition] of cuts)if(transition && abs(t-at)<.22)wipe(t-at);
  g.restore();
  for(let i=0;i<canvas.width;i+=texture.width)for(let j=0;j<canvas.height;j+=texture.height)
    g.drawImage(texture,i,j);
}
function proof(canvas) {
  const out=path.join(tools,'preview.local.jpg');
  if(process.argv[2]==='--frame') draw(canvas,Number(process.argv[3]));
  else {
    const moments=[4,9.7,13.4,17.8,22.55,29.35,33.44,38.34,40.5,45.9,49,51.7,54.6,
      58.48,61.55,67,71,73.76,75.72,78.4];
    const sheet=createCanvas(1600,1125),ctx=sheet.getContext('2d');
    for (const [i,ts] of moments.entries()) {
      draw(canvas,ts);ctx.drawImage(canvas,i%4*400,Math.floor(i/4)*225,400,225);
    }
    canvas=sheet;
  }
  fs.writeFileSync(out,canvas.toBuffer('image/jpeg',95));
}
async function render() {
  const canvas=createCanvas(1920,1080);
  if(['--frame','--sheet'].includes(process.argv[2]))return proof(canvas);
  if(process.argv[2])throw Error('Expected --frame SECONDS, --sheet or no arguments');
  const temp=path.join(tools,'reveal.local.mp4');
  const hash=file=>command(['-i',file,'-map','0:a:0','-c:a','copy','-f','hash','-']).toString();
  const original=hash(video);
  const encoder=spawn('ffmpeg',['-v','error','-y','-f','rawvideo','-pix_fmt','rgba',
    '-s','1920x1080','-r',String(FPS),'-i','pipe:0','-i',video,
    '-map','0:v:0','-map','1:a:0','-c:a','copy','-c:v','libx264','-preset','medium',
    '-tune','animation','-crf','21','-maxrate','1600k','-bufsize','3200k','-pix_fmt','yuv420p',
    '-vf','scale=out_color_matrix=bt709','-colorspace','bt709','-color_primaries','bt709',
    '-color_trc','bt709','-movflags','+faststart',temp],{stdio:['pipe','ignore','inherit']});
  const done=once(encoder,'close');
  let cover;
  for (let i=0;i<1883;i++) {
    draw(canvas,i/FPS);
    if(i===104)cover=canvas.toBuffer('image/jpeg',91);
    // data() points into Skia memory. Wait for the pipe before drawing over it.
    if(!encoder.stdin.write(canvas.data()))await once(encoder.stdin,'drain');
    if(i%240===0)console.log('Frame',i,'of 1883');
  }
  encoder.stdin.end();
  const [rc]=await done;
  if(rc!==0 || hash(temp)!==original)throw Error('Encode or soundtrack verification failed');
  fs.renameSync(temp,video);
  fs.writeFileSync(poster,cover);
  console.log('Rendered',video,'with original AAC',original);
}
render().catch(err=>{console.error(err);process.exitCode=1;});
