// The Midnight Shift | Original animation for the 2026 family contest.
// Run midnight.py first. Requires @napi-rs/canvas, Windows fonts and ffmpeg.
const {createCanvas,loadImage,GlobalFonts,Path2D}=require('@napi-rs/canvas');
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {once}=require('node:events');
const tmp=path.join(require('node:os').tmpdir(),'midnight-v3');
const docs=path.join(__dirname,'../docs');
const {start:A,end:B,dur,mouth}=JSON.parse(fs.readFileSync(path.join(tmp,'cues.json')));
const fonts={title:'BOD_BLAR',it:'BOOKOSBI',hand:'BRUSHSCI',label:'ROCKB',small:'FRADMCN'};
for(const [family,name] of Object.entries(fonts))
  if(!GlobalFonts.registerFromPath(path.join(process.env.WINDIR,'Fonts',name+'.TTF'),family))throw Error(name);
const {PI,sin,cos,min,max,abs,exp}=Math, tau=PI*2;
const paper='#fff1cd',cream='#fffbe4',ink='#102239',dark='#071e28',gold='#ffce62',red='#dd3827',rose='#ff7355',mint='#97e1cc';
let ctx,t,v,bg,grain;
const sat=n=>min(1,max(0,n)),smooth=n=>sat(n)**2*(3-2*sat(n));
const cue=(a,d=.4)=>smooth((t-a)/d);
const bounce=a=>1+2.4*(sat((t-a)/.5)-1)**3+1.4*(sat((t-a)/.5)-1)**2;
const pulse=(a,d)=>sin(PI*sat((t-a)/d));
function at(x,y,a,s,fn,sy=s){
  if(!s||!sy)return;
  ctx.save();ctx.translate(x,y);ctx.rotate(a*PI/180);ctx.scale(s,sy);fn();ctx.restore();
}
function fade(f,fn){if(f>0){ctx.save();ctx.globalAlpha*=sat(f);fn();ctx.restore()}}
function paint(c,w=0,p){
  if(w){ctx.strokeStyle=c;ctx.lineWidth=w;p?ctx.stroke(p):ctx.stroke()}
  else {ctx.fillStyle=c;p?ctx.fill(p):ctx.fill()}
}
function box(x,y,w,h,c,r=0,l=0){
  ctx.beginPath();ctx.roundRect(x,y,w,h,r);paint(c,l)
}
function oval(x,y,w,h,c,l=0){ctx.beginPath();ctx.ellipse(x,y,w,h,0,0,tau);paint(c,l)}
function line(x,y,u,b,c,w=3){ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(u,b);paint(c,w)}
const paths=new Map();
function shape(str,c,w=0){
  if(!paths.has(str))paths.set(str,new Path2D(str));
  paint(c,w,paths.get(str));
}
function grad(x,y,x1,y1,...colors){
  const g=ctx.createLinearGradient(x,y,x1,y1);
  colors.forEach((c,i)=>g.addColorStop(i/(colors.length-1),c));return g
}
function glow(x,y,r,c){
  let g=ctx.createRadialGradient(x,y,0,x,y,r);
  g.addColorStop(0,c);g.addColorStop(1,c.slice(0,7)+'00');oval(x,y,r,r,g)
}
function txt(str,x,y,size,font,c,maxWidth=1200,align='center'){
  ctx.fillStyle=c;ctx.textAlign=align;ctx.textBaseline='middle';ctx.font=size+'px '+font;
  ctx.fillText(str,x,y,maxWidth)
}
function star(x,y,r,c,a=0){at(x,y,a,r/10,()=>shape('M0 -13 Q1 -1 9 0 Q1 1 0 13 Q-1 1 -9 0 Q-1 -1 0 -13',c))}
function seeds(s){return ()=>((s=Math.imul(s,1664525)+1013904223>>>0)/4294967296)}
function room(){
  ctx.drawImage(bg,0,0,1280,720);
  const rand=seeds(122);
  for(let j=0;j<154;j++){
    const x=rand()*348+7*sin(t+33*j),y=(rand()*550+t*(17+rand()*32))%550;
    if(y<50+(x-143)**2*.0035||y>526||[102,207,318].some(n=>abs(n-x)<8)||[183,294,423].some(n=>abs(n-y)<6))continue;
    oval(x,y,.7+j%3*.49,1+j%3*.55,'#fffdedbb')
  }
  glow(1018,154,178+6*cos(t*2),'#ffab424f');
  for(let [x,y] of [[383,18],[522,61],[737,12],[829,54],[959,46],[1180,17]]){
    glow(x,y,24+17*sin(t*3+x),'#ffbe4766')
  }
  box(0,0,1280,720,grad(0,0,0,720,'#08123213','#06162319','#04091d88'));
}
function desk(){
  box(0,566,1280,154,grad(0,566,0,720,'#682525','#c16437','#9c452d','#602125'));
  const rand=seeds(33);
  for(let j=0;j<118;j++){
    let x=rand()*1340-170,y=rand()*155+566;
    line(x,y,x+rand()*350,y,j%2?'#ffe39126':'#55141b38',.7+rand()*2)
  }
  for(let y of [568,613,687]){line(0,y,1280,y,'#431720a8',3);line(0,y+3,1280,y+3,'#ffc67780',1.6)}
}
const fur=()=>grad(-120,60,121,-49,'#85b2c0','#d4dace',paper,cream);
function cap(){
  // A bent felt hat with a weighted tip
  const flick=sin(t*3)*5+v*6;
  at(-100,-132,flick,1,()=>{
    shape('M61 -42 Q-88 -66 -120 54 L-85 72 Q-60 -9 46 39Z',grad(-87,17,45,-16,'#821735','#e03229'));
    oval(-109,62,36,36,fur());
    oval(-124,55,20,18,'#d9dfce');oval(-95,50,23,19,paper);
    star(-94,49,10,cream)
  });
  shape('M-153 -47 Q-144 -193 -50 -198 C55 -211 129 -126 141 -35Z',grad(-132,-78,124,-153,'#97132a','#d82520','#ff5930','#ff9956'));
  shape('M-129 -87 Q-95 -144 -50 -154 Q-84 -123 -82 -84Z','#a9173066');
  shape('M-99 -164 Q-8 -235 88 -135','#ffb55888',4);
  shape('M-155 -13 C-211 -108 21 -158 144 -75 Q175 -48 141 -15 Q9 -76 -155 -13Z',fur());
  shape('M-147 -71 C-64 -126 77 -112 133 -77','#fffbe3',5);
  at(104,-79,12,1,()=>{
    for(let a of [-62,10,72])at(0,0,a,1,()=>{
      shape('M0 0 L-17 -16 L-9 -19 L-12 -36 L0 -50 L11 -36 L8 -22 L17 -20Z','#00614d');
      line(0,-3,0,-38,'#83bc80',2)
    });
    for(let [x,y] of [[-9,0],[12,0],[2,-13]]){
      oval(x,y,11,11,'#b21823');oval(x+3,y-3,7,7,'#ff5832');oval(x+5,y-5,2,2,cream)
    }
  })
}
function head(look,down,doubt,happy){
  // Origin at the eye line. Face, hair and spectacles turn on different arcs.
  const dx=look*18,dy=down*10;
  for(let k of [-1,1]){
    oval(132*k,26,34,44,'#e78a5f');oval(135*k,27,18,25,'#b54639');
    oval(115*k,-8,37,60,fur());
  }
  shape('M-145 2 Q-179 74 -154 120 Q-160 181 -92 192 Q-37 265 46 212 Q117 216 140 141 Q189 95 145 -4Z',fur());
  shape('M-150 77 C-174 147 -109 185 -86 174 Q-32 230 42 199 Q-17 255 -95 190 Q-162 176 -150 77','#88a8b852');
  oval(0,2,130,109,grad(-118,37,106,-38,'#cd5446','#f89460','#ffbd7a','#ffdf9c'));
  cap();
  at(dx,dy,0,1,()=>{
    for(let k of [-1,1]){
      glow(k*83,39,51,'#f22b25ed');
      for(let j=0;j<3;j++)oval(k*(76+j*9),38+j%2*6,2,2,'#b54030aa');
    }
    const blink=max(pulse(Math.floor(t/3.75)*3.75+.93,.185),pulse(A.sleeve-.32,.29));
    for(let k of [-1,1]){
      at(k*52,-2,k*5,1,()=>{
        if(happy>.75||blink>.89)shape('M-15 3 Q0 -10 15 3','#411d25',5);
        else at(0,0,0,1,()=>{
          oval(0,0,18,24,cream);oval(look*8,down*7,10,15,ink);
          oval(look*8+3,down*7-6,3,4,cream);
        },(1-blink)*(1-doubt*.31));
        at(0,-31-5*v-12*doubt*k-6*happy,k*(-8+doubt*19),k,()=>{
          shape('M-31 3 Q-38 -15 -10 -16 Q24 -18 34 -3 Q19 -5 12 0 Q-22 16 -31 3',cream)
        },1)
      });
      line(k*94,19,k*133-dx,-1,'#782e2b',6);line(k*94,17,k*133-dx,-3,gold,3);
      oval(58*k,25,43,34,'#abffff20');oval(58*k,25,43,34,'#642d29',5);
      oval(58*k,23,43,34,'#ffd785',3);line(58*k+22,11,58*k+11,28,'#fffde790',5)
    }
    line(-21,20,21,20,'#80382a',6);
    let open=v*33;
    at(0,84,0,1,()=>{
      oval(0,2,28+9*happy,4+open,'#581931');
      if(v>.22){
        oval(0,open*.62+2,19,open*.37,'#f16b5a');
        box(-16,-open*.57,32,open*.29,cream,4)
      }
      if(v<.18)shape('M-33 -3 Q0 19 33 -3','#722c31',4)
    });
    for(let k of [-1,1])at(k*2,49,k*(-4-9*v-6*happy),k,()=>{
      shape('M-2 22 Q23 -10 67 13 Q114 37 133 11 Q128 76 42 53 Q8 44 -2 22','#698a993f');
      shape('M-3 25 C3 -12 46 -10 76 7 Q118 31 137 2 Q126 61 49 45 Q14 40 -3 25',grad(0,38,10,0,'#d2d7c9','#fffee6'));
      shape('M24 12 Q39 1 62 11',cream,4)
    },1);
    at(dx*.54,35+v*2,0,1,()=>{
      oval(0,3,40,29,'#a93432');oval(0,-2,40,28,grad(-23,24,25,-23,'#df3b31','#fe794a','#ffc77c'));
      oval(13,-14,11,6,'#fff5c6cb')
    })
  })
}
function chair(){
  box(-241,-85,482,413,grad(-200,2,201,0,'#57202a','#a04b28','#f4a044'),105);
  box(-228,-71,456,399,'#401d2a',100);
  box(-214,-57,428,392,grad(-210,0,192,4,'#07343f','#1a6260','#04353c'),90);
  for(let k of [-1,1]){
    for(let y=-8;y<210;y+=27)oval(222*k,y,4,4,gold);
    box(181*k-83,185,166,98,'#4e1825',32);box(181*k-83,183,166,46,'#ad582b',23);
    line(181*k-62,190,181*k+55,190,'#f4ac5d',4)
  }
}
function santa(x,y,look=0,down=0,doubt=0,happy=0,tilt=0){
  at(x,y,0,1,()=>{
    chair();
    const rock=sin(t*2.8)*4;
    oval(0,273,220,211+rock,grad(-170,208,184,117,'#87112b','#cc1a23','#f84525','#ff9350'));
    box(-26,195,53,140,paper);
    oval(0,262,14,14,'#9f3f24');oval(2,258,13,13,gold);
    at(look*14+rock,rock+4*v+down*10,tilt+sin(t*2.6)*1.5+v*1.4,1,()=>head(look,down,doubt,happy))
  })
}
function hand(x,y,h,k,angle=0){
  // Knitted green mittens attached at the wrist
  ctx.beginPath();ctx.moveTo(h,473);ctx.quadraticCurveTo(h+(x-h)*.65,547,x,y+41);paint('#8f1828',105);paint('#db2926',89);
  at(x,y,angle,k,()=>{
    box(-57,12,114,59,fur(),24);
    box(-42,-67,88,94,grad(-30,5,46,-52,'#033a3f','#087064','#259582'),40);
    oval(-37,-14,23,31,'#075d54');
    for(let i=-2;i<=2;i++)line(i*14,1,i*14,18,'#043c4059',4);
    star(4,-28,15,paper);line(-4,-36,12,-20,paper,2);line(12,-36,-4,-20,paper,2)
  },1)
}


function tag(x,y,a,s,top,label,c=ink){
  at(x,y,a,s,()=>{
    shape('M-163 4 L-120 -49 H157 V61 H-120Z','#3f142c63');
    shape('M-163 0 L-120 -55 H157 V55 H-120Z',grad(-131,41,72,-52,'#ebc592',paper,cream));
    oval(-121,0,10,10,'#ce8442');oval(-121,0,6,6,'#662c29');
    shape('M-121 0 Q-157 -10 -173 -43','#af4b29',3);
    txt(top,8,-27,20,'small','#994329',253);
    txt(label,9,14,44,'it',c,255);
  })
}
const wrap=[['#961536','#ea3829','#ff7250',gold],['#084446','#097569','#23a987',gold],
  ['#c15724','#ed9634','#ffd979','#c3202c'],['#16254a','#214f78','#4595ac','#fa6a54']];
function gift(x,y,s,i,top='',name='',a=0){
  at(x,y,a,s,()=>{
    const [shade,mid,lit,r]=wrap[i%4];
    box(-160,-178,320,184,grad(-140,-8,120,-184,shade,mid,lit),5);
    for(let j=-4;j<=4;j++)for(let l=0;l<4;l++){
      const xx=j*35+(l%2)*12, yy=-25-l*37;
      if(i%2)star(xx,yy,7,'#ffedbc70',25);
      else oval(xx,yy,4,4,'#ffebaf74')
    }
    box(-162,-161,324,21,'#2c091b52');
    box(-168,-188,336,42,grad(-164,-139,140,-196,mid,lit),4);
    box(-23,-189,46,195,r);
    box(-20,-187,9,190,'#fff8c46a');box(-160,-90,320,29,r);
    for(let k of [-1,1])at(0,-188,0,k,()=>{
      shape('M0 1 C8 -72 107 -69 79 -24 Q59 0 0 1',shade);
      shape('M0 1 C14 -74 117 -60 79 -25 C92 -46 35 -37 0 1',r);
      shape('M0 1 Q23 -20 97 -10 L75 -1 L96 13Z',r)
    },1);
    box(-18,-207,36,24,r,8);
    if(name)tag(4,-85,-5,.86,top,name)
  })
}
function recorder(x,y,s){
  at(x,y,0,s,()=>{
    oval(0,4,129,15,'#230f1a89');
    box(-103,-131,206,137,'#321626',14);
    box(-103,-137,206,131,'#b9532c',12);
    box(-96,-131,192,116,grad(0,-129,0,-10,'#f6c879','#d5833f'),10);
    box(-86,-123,172,68,dark,9);
    for(let k of [-1,1]){
      oval(k*42,-89,31,31,'#873627');
      at(k*42,-89,max(0,t-3.17)*130,1,()=>{
        oval(0,0,26,26,paper);
        for(let i=0;i<3;i++)at(0,0,i*120,1,()=>oval(0,-15,5,7,ink));
        oval(0,0,6,6,gold)
      })
    }
    for(let j=0;j<5;j++)box(-83+21*j,-43,16,19,ink,3);
    txt('REC',40,-33,16,'small',ink);
    oval(70,-34,9,9,t>3.17?'#fb1a19':'#60182a');
    if(t>3.17)glow(70,-34,21,'#ff3215cf')
  })
}
function tape(){
  at(1123,628,0,.86,()=>{
    oval(0,1,129,18,'#37102788');
    oval(32,-74,60,60,cream,24);oval(32,-74,44,44,'#de9f66',7);
    line(32,-143,-110,-100,'#fff5d585',5);
    shape('M-121 -105 L-91 -103 Q-65 -26 1 -85 Q106 -139 105 -43 L104 0 H-103Z','#063746');
    line(-114,-97,-98,-95,paper,8);line(-88,-9,90,-9,'#237575',6);
    oval(32,-76,14,14,gold)
  })
}
function table(){
  desk();recorder(246,635,.95);tape();
  gift(34,644,.76,0);gift(70,492,.56,1);
  gift(1280,623,.68,3);gift(1254,491,.5,2)
}
function title(){
  const q=cue(.08,.58);
  box(0,0,960,720,grad(0,0,825,0,'#021524fa','#041a2ef2','#06182d00'));
  at(363,327+40*(1-q),-5,1,()=>{
    fade(q,()=>{
      txt('2 0 2 6    /    S O N G   C O N T E S T',0,-154,26,'small',gold);
      line(-200,-125,200,-125,'#fecc7270',2);
      txt('The',-4,-89,67,'hand',rose);
      txt('Midnight',0,-4,122,'title',paper,560);
      txt('Shift',0,102,141,'hand',gold,456);
      txt('W E S T W O O D      /      S T E I N B R E N N E R',0,216,21,'small',paper);
      for(let k of [-1,1]){star(k*174,100,19+6*sin(4*t),cream);star(k*218,97,8,gold)}
    })
  })
}
function closeup(look,down,doubt,smile,tilt=0,scale=1.47){
  at(640,329,0,scale,()=>{
    ctx.translate(-640,-302);room();santa(640,302,look,down,doubt,smile,tilt);table()
  })
}
function withGift(i,top,name,look,doubt,shake=0){
  const bob=6*sin(t*3.4);
  room();santa(443,302,look,.43,doubt,0,4*look);table();
  const lift=(1-cue(A.last-.46,.55))*Number(t>A.last-.46);
  const x=935+shake*19+lift*240,y=517+bob-abs(shake)*18+lift*200;
  oval(933,604,204,16,'#42102a52');
  gift(x,y,1.3,i,top,name,-4+shake*7);
  hand(x-195,y-14,580,1,-24);hand(302,535,321,-1,8)
}
function ringing(){
  const start=B.attack+.28;
  room();santa(640,290,t<start+1.38?-1:1,.54,.79,0,t<start+1.38?-7:7);
  desk();
  for(let k of [-1,1]){
    let a=start+(k+1)*.71;
    const X=640+353*k;
    let jump=0;
    for(let [i,dt] of [0,.38,.57,.76].entries()){
      let z=sat((t-a-dt)/.86);
      jump+=pulse(a+dt,.21);
      fade(sin(PI*z),()=>{
        const x=X+(-1.5+i)*74,y=359-194*z;
        oval(x,y,15,10,gold);line(x+12,y,x+12,y-48,gold,5);line(x+12,y-48,x+32,y-37,gold,6);
        star(x-29,y-26,11,cream)
      })
    }
    oval(X,614,208,17,'#37112670');
    gift(X,604-51*jump,1.24,k<0?0:1,'NO. '+(k<0?'01':'02'),'Carol of the Bells',k*(4+jump*4))
  }
}
function conveyor(){
  room();santa(640+40*sin(3*t),229,.96-1.9*((t+1.5)%1.6)/1.6,.6,.77,0,sin(t*5)*5);
  desk();
  const p=t-A.rock,delta=346*p+9*p*p;
  box(0,601,1280,119,'#101c2a');box(0,615,1280,72,'#694135');
  for(let i=0;i<16;i++){
    let x=i*98-delta%98;oval(x,652,32,32,ink);oval(x,652,24,24,'#bd8560');
    at(x,652,-delta*1.72,1,()=>line(-15,0,15,0,'#553233',6))
  }
  const labels=[['JAI ?','Classic rock'],['SOPHIA ?','Tango'],['TYLER ?','???']];
  for(let j=-1;j<=3;j++){
    let d=j*1.58+.67;
    gift(640+346*d+9*d*d-delta,596+3*sin(21*t),1.01,j+1,...(labels[j]||['FROM','Anonymous']))
  }
}
function rice(){
  room();santa(435,297,1,.55,.95,0,9);table();
  const flip=cos(PI*cue(B.rice-.04,.47));
  at(926,380+6*sin(4*t),-5,max(.02,abs(flip)),()=>{
    shape('M-130 -174 Q0 -191 130 -174 L97 -110 Q189 30 136 178 Q0 211 -136 178 Q-189 30 -97 -110Z',
      grad(-146,10,140,-20,'#925336','#edbc76','#ffe1a1','#cb8448'));
    line(-96,-110,97,-110,'#602831',8);line(-96,-118,97,-118,red,6);
    oval(0,36,123,126,flip<0?'#8d1932':'#114c4d');oval(0,36,112,114,gold,3);
    star(0,-35,20,gold);txt(flip<0?'Don':'Brown',0,15,54,'it',cream);
    txt(flip<0?'Cherry':'Rice',0,77,50,'label',cream,198);
    star(0,123,10,gold)
  });
  hand(796,494,573,1,-23)
}
function roster(){
  room();santa(902,302,-.86,.35,0,.5,3);table();
  const first=t<A.back-.12, back=t<A.new-.1;
  at(359,348,-4+sin(2*t),1,()=>{
    box(-256,-260,512,536,'#4c1c22',27);box(-249,-264,499,527,'#b16632',20);
    box(-233,-245,466,490,'#ebbf74',5);box(-222,-251,452,490,paper,4);
    box(-112,-280,224,48,grad(0,-274,0,-238,'#ffdf84','#a85b28'),14);
    txt(first?'2 0 2 5   /   T O P   D E T E C T I V E S':back?'R E T U R N I N G   P L A Y E R':'N E W   P L A Y E R S',0,-173,25,'small','#99402e',405);
    line(-179,-125,179,-125,'#c1794e',2);
    if(first){
      txt('Adam',0,-47,69,'it',ink);
      txt('&',0,17,54,'hand',red);
      txt('Sharon',0,93,69,'it',ink);
      star(0,179,24,'#c17e2b')
    }else if(back){
      txt('Justine',0,-49,68,'it',ink);txt('playing as',0,22,32,'hand','#a4452a');
      at(0,106,-6,bounce(A.back+1.28),()=>{
        box(-156,-50,312,100,'#b22522',9,5);txt('Giang',0,-4,64,'label','#b22522')
      })
    }else for(let i=0;i<3;i++){
      let h=A.names+i*.59;
      at(0,-66+96*i,0,1,()=>{
        if(t<h)txt('?',0,0,56,'it','#b4976f');
        else at(0,0,0,bounce(h),()=>txt(['Dave','David','Jessie'][i],0,0,63,'it',ink))
      })
    }
  });
  hand(594,488,771,1,3)
}
function sleeve(){
  const q=cue(B.names,.8),turn=cue(A.santa-.48,.38);
  room();santa(470,311,1-cue(A.sleeve-.44),.58,.7,0,6-12*cue(A.sleeve-.3));
  table();
  hand(906,514-213*q,580,1,24);
  at(845,565-161*q,11+sin(t*4)*3,1,()=>{
    tag(0,0,0,.91,turn>.5?'PROPERTY OF':'TO',turn>.5?'Santa':'?')
  })
}
function endCard(){
  room();box(0,0,1280,720,'#001722df');
  let q=t-B.who;
  const rand=seeds(46);
  for(let i=0;i<68;i++){
    let a=rand()*tau,r=(170+rand()*575)*(1-exp(-q*2));
    star(640+cos(a)*r,360+.73*sin(a)*r,rand()*10*abs(sin(t*3+i)),i%2?gold:cream,t*13)
  }
  at(640,360,-4,.9+.1*bounce(B.who),()=>{
    txt('2 0 2 6     /     S O N G   C O N T E S T',0,-188,29,'small',paper);
    txt('Best',0,-84,125,'hand',gold);
    txt('Guessers',0,56,156,'title',cream,850);
    for(let k of [-1,1]){line(37*k,186,232*k,186,gold,2);star(275*k,-62,27,gold)}
    star(0,186,20,cream)
  })
}


function scene(){
  if(t<2.94){
    room();santa(908,310,-.44,.13,0,.46,-5);table();gift(733,641,.72,1);title()
  }else if(t<A.note+.11){
    at(620,376,0,2.48,()=>{
      ctx.translate(-258,-548);room();desk();recorder(246,635,1.3);
      hand(367,299+249*pulse(2.91,.54),564,1,-160)
    })
  }else if(t<A.time-.35){
    closeup(-.53+.53*cue(6),.46-.46*cue(6),cue(6),0,-6+10*cue(6),1.39+.16*cue(5,3))
  }else if(t<A.tags-.45){
    room();santa(640,297,.8*sin(1.9*t),.64,0,0,3*sin(2*t));table();
    for(let i=0;i<6;i++){
      const k=i%2?1:-1;
      const start=A.time+1.1+i*.62;
      if(t>start)gift(640+k*(332+45*(i%3)),644-141*Math.floor(i/2)-675*(1-bounce(start)),.72,i,'FROM','Anonymous',k*(4-i))
    }
  }else if(t<A.easy-.31){
    at(640,363,0,1.22+cue(A.tags,2.8)*.29,()=>{
      ctx.translate(-640,-415);room();desk();gift(640,600,2,1,'FROM','Anonymous',-4);
      for(let k of [-1,1])gift(640+k*545,606,1.28,k<0?0:3,'FROM','Anonymous',k*6)
    })
  }else if(t<B.easy-.07){
    closeup(.84,.6,.26,.96*cue(A.easy+.52),-4,1.28)
  }else if(t<A.chair-.07){
    const shake=sin((t-B.easy)*27)*(1-cue(B.easy+.63,.42));
    withGift(3,'THE','Magnetic Fields',1-cue(A.john+.56),.36,shake);
    if(t>A.won)tag(208,515,-9,bounce(A.won),'CHAMPION   /   2024 + 2025','John',red)
  }else if(t<A.unless-.2){
    const q=cue(A.chair+1.78,.69);
    at(640,350,0,1.3-.3*q,()=>{
      ctx.translate(-640,-350);room();santa(640,282,0,q,.69,0,0);
      for(let k of [-1,1]){
        hand(640+k*(313-94*q),601-141*q,640+k*151,k,k*15);
        if(q>.85)fade((q-.85)/.15,()=>{
          box(640+k*215-64,481,128,65,'#4c1921',29);
          box(640+k*215-64,476,128,50,'#aa4c28',24);
          line(640+k*215-45,484,640+k*215+45,484,'#efad5b',4);
          for(let j=-1;j<=1;j++)oval(640+k*215+j*20,472,11,20,'#086959');
        })
      }
      desk()
    })
  }else if(t<A.last-.46){
    closeup(-.8+1.47*cue(A.unless+1),0,1,0,8,1.44+.36*cue(A.unless,3.55))
  }else if(t<A.bunny-.23){
    withGift(0,'2025   /   SPANISH PICKS','Jeannette',1,.2);
    if(t>=A.points)tag(939,543,5,1.09*bounce(A.points),'GAP TO FIRST PLACE','2 points',red)
  }else if(t<A.singer-.21){
    withGift(1,'2026   /   JEANNETTE ?','Bad Bunny',1-cue(B.bunny),cue(B.bunny));
    const peel=cue(A.bunny-.23,.62);
    if(peel<1)tag(935+560*peel,407-148*peel,-9+peel*61,1.19,'FROM','Anonymous')
  }else if(t<A.attack-.09){
    room();santa(640,238,sin(t*3),.86,.76,0);desk();
    gift(345,633,1.43,1,'OUR PLAYER','Jeannette',-4);
    gift(934,633,1.43,0,'THE ARTIST','Jeanette',4);
    if(t>A.one-.11)at(934,289,5,bounce(A.one-.11),()=>{
      oval(0,0,111,66,gold);txt('1 N',0,-3,69,'label',ink)
    })
  }else if(t<B.attack+.04){
    closeup(1-cue(A.attack+1.03),.08,.98,0,-8,1.52+.18*cue(A.attack+1.2))
  }else if(t<A.twice-.21)ringing();
  else if(t<B.twice+.04){
    closeup(-1+2*cue(A.twice+.9)-cue(A.twice+2),.46-.42*cue(A.twice+2),.86,0,3*sin(3*t),1.36);
    for(let k of [-1,1])gift(640+k*470,759,1.17,k<0?0:1,'NO. '+(k<0?'01':'02'),'Carol of the Bells',k*6)
  }else if(t<A.rice-.58)conveyor();
  else if(t<A.detect-.15)rice();
  else if(t<B.names)roster();
  else if(t<A.welcome-.53)sleeve();
  else if(t<B.who){
    const q=cue(A.welcome-.46,.87);
    at(640,358,0,1.04+.24*cue(A.who-.43),()=>{
      ctx.translate(-640,-358);room();santa(640,311,0,0,.55*cue(A.who),.93-.89*cue(A.who-.44),sin(3*t)*3);
      for(let k of [-1,1])hand(640+k*(287+85*q),583-230*q+15*sin(t*4),640+k*158,k,k*27);
      table();
      fade(1-cue(A.who-.34),()=>tag(640,577,-2,1.35,'WESTWOOD   /   STEINBRENNER','2026 Reveal',red))
    })
  }else endCard()
}
function draw(canvas,time){
  ctx=canvas.getContext('2d');t=time;
  const f=Math.round(t*24);
  v=(mouth[f]||0)*.66+(mouth[f-1]||0)*.24+(mouth[f+1]||0)*.10;
  ctx.save();ctx.scale(canvas.width/1280,canvas.height/720);
  ctx.lineJoin='round';ctx.lineCap='round';scene();
  const vignette=ctx.createRadialGradient(640,341,240,640,341,753);
  vignette.addColorStop(0,'#0e011300');vignette.addColorStop(1,'#09001967');
  box(0,0,1280,720,vignette);
  ctx.restore();
  for(let y=0;y<canvas.height;y+=grain.height)
    for(let x=0;x<canvas.width;x+=grain.width)ctx.drawImage(grain,x,y);
}
async function run(){
  bg=await loadImage(path.join(__dirname,'midnight-workshop.png'));
  grain=createCanvas(320,270);
  const c=grain.getContext('2d'),pix=c.createImageData(320,270),rand=seeds(66);
  for(let j=0;j<pix.data.length;j+=4){
    const k=rand()>.5?255:0;pix.data.set([k,k,k,Math.floor(rand()*17)],j)
  }
  c.putImageData(pix,0,0);
  const canvas=createCanvas(1920,1080);
  if(process.argv[2]==='--sheet'){
    const sheet=createCanvas(1600,1350);
    const frames=[1.7,3.22,7.3,14.26,16.34,20.88,23.87,29.5,33,39.44,42.36,48.83,
      51.89,53.4,61.67,65.42,70,72.04,74,78.37,83.7,87.84,92.03,98.09];
    for(const [i,ts] of frames.entries()){
      draw(canvas,ts);sheet.getContext('2d').drawImage(canvas,i%4*400,Math.floor(i/4)*225,400,225)
    }
    fs.writeFileSync(path.join(tmp,'sheet.jpg'),sheet.toBuffer('image/jpeg',94));return
  }
  if(process.argv[2]==='--frame'){
    draw(canvas,+process.argv[3]);fs.writeFileSync(path.join(tmp,'frame.jpg'),canvas.toBuffer('image/jpeg',95));return
  }
  const dest=path.join(docs,'reveal-intro_v3.mp4');
  const ff=spawn('ffmpeg',['-y','-loglevel','error','-f','rawvideo','-pix_fmt','rgba','-s','1920x1080',
    '-framerate','24','-i','pipe:0','-i',path.join(tmp,'mix.wav'),'-af','volume=-5.4dB','-c:a','aac','-b:a','160k',
    '-vf','scale=out_color_matrix=bt709','-pix_fmt','yuv420p','-colorspace','bt709','-color_primaries','bt709',
    '-color_trc','bt709','-c:v','libx264','-crf','20','-preset','fast','-tune','animation','-maxrate','2800k',
    '-bufsize','5600k','-g','72','-movflags','+faststart',path.join(tmp,'v3.mp4')],{stdio:['pipe','ignore','inherit']});
  const done=once(ff,'close');
  for(let i=0;i<Math.round(dur*24);i++){
    draw(canvas,i/24);
    if(i===42)fs.writeFileSync(path.join(docs,'reveal-intro_v3-poster.jpg'),canvas.toBuffer('image/jpeg',89));
    if(!ff.stdin.write(canvas.data()))await once(ff.stdin,'drain');
    if(i%240===0)console.log(i/24,'seconds rendered');
  }
  ff.stdin.end();if((await done)[0])throw Error('ffmpeg failed');
  fs.copyFileSync(path.join(tmp,'v3.mp4'),dest);console.log(dest)
}
run().catch(e=>{console.error(e);process.exitCode=1});
