"""The Midnight Shift. Run with numpy, scipy, ffmpeg and Kokoro FastAPI (am_santa).
Then render with node tools/midnight.js. Intermediate files stay in the system temp folder.
"""
import io, os, json, tempfile, hashlib, urllib.request
from pathlib import Path
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt, resample_poly

docs = Path(__file__).resolve().parents[1]/'docs'
tmp = Path(tempfile.gettempdir())/'midnight-v3'
tmp.mkdir(exist_ok=True)
server = os.environ.get('KOKORO_URL','http://192.168.0.107:8880/v1/audio/speech')
# Seconds of business before each line. Keep the printed name separate from phonetic TTS.
lines = [
 ('note',3.5,'Note to self.'),
 ('wrap',.34,'Next year, put the names on the presents BEFORE you wrap them.'),
 ('time',.7,"It's midnight."),
 ('songs',.18,"I've got twenty-two songs, eleven people in the Westwood–Steinbrenner family,"),
 ('tags',.12,"and every single tag says, “From Anonymous.”"),
 ('easy',.62,'Well… this one ought to be easy.'),
 ('john',1.08,'John.'),
 ('won',.36,"Two years running, he's won best song AND most points."),
 ('chair',.3,"If he wins again, I'm going to have to give him the chair."),
 ('unless',1.05,"Unless… somebody put that in here so we'd all write down John."),
 ('last',.65,"Last year, everybody knew Jeannette's Spanish picks."),
 ('points',.24,'Two points short of winning.'),
 ('bunny',.38,"This year, there's Bad Bunny."),
 ('obvious',.35,'Too obvious?'),
 ('singer',.47,"Well, somebody's gone and picked a singer named Jeanette."),
 ('one',.38,'With one N.'),
 ('attack',.47,"That's either a clue, or a very personal attack."),
 ('years',3.32,'Two years I wait for a little Christmas music.'),
 ('twice',.24,"You finally send me some, and it's the same song twice!"),
 ('rock',.74,'Classic rock for Jai?'),
 ('tango',.17,'A tango for Sophia?'),
 ('tyler',.17,'Tyler, is this you?'),
 ('rice',.82,'Why am I holding a bag of brown rice?'),
 ('detect',1.18,'Adam, Sharon, you were our best detectives last year.'),
 ('back',.33,"Justine's back, this time as Giang."),
 ('new',.26,"Let's see how you do with three newcomers in the mix."),
 ('names',.14,'Dave, David, and Jessie.'),
 ('ah',.91,"Ah! Here's a name."),
 ('santa',.96,'Santa.'),
 ('sleeve',.67,"That's my sleeve."),
 ('welcome',.91,'Welcome to the 2026 Song Contest reveal!'),
 ('who',.42,'Who got the most guesses right?'),
]
def speech(key, text):
    spoken = (text.replace('Jai','Jay').replace('Giang','Zang').replace('2026','twenty twenty-six')
              .replace('–',' ').replace('…','...').replace('“','').replace('”','').replace(' N.',' en.'))
    data = json.dumps(dict(model='kokoro',input=spoken,voice='am_santa',speed=1.025,
                           response_format='wav')).encode()
    p=tmp/(key+hashlib.md5(data).hexdigest()[:8]+'.wav')
    if not p.exists():
        req=urllib.request.Request(server,data,{'Content-Type':'application/json'})
        with urllib.request.urlopen(req,timeout=90) as r:
            p.write_bytes(r.read())
    # Kokoro streams WAV with an unknown RIFF length. Finalize it before decoding.
    data=bytearray(p.read_bytes())
    if data[4:8]==b'\xff'*4:
        data[4:8]=(len(data)-8).to_bytes(4,'little')
        offset=data.index(b'data')+4
        data[offset:offset+4]=(len(data)-offset-4).to_bytes(4,'little')
    sr,y=wavfile.read(io.BytesIO(data))
    y=sosfilt(butter(2,72,fs=sr,btype='highpass',output='sos'),y.astype(float))
    active=np.where(abs(y)>abs(y).max()*.012)[0]
    y=y[max(0,active[0]-int(sr*.045)):active[-1]+int(sr*.085)]
    y=resample_poly(y,S,sr)
    y=np.tanh(.192*y/np.sqrt(np.mean(y*y)))
    y[:240]*=np.linspace(0,1,240)
    y[-720:]*=np.linspace(1,0,720)
    return y
S=48000
t=0
clips={}
starts={}
ends={}
def stamp(x):
    m,s=divmod(x,60)
    return f'00:{int(m):02}:{s:06.3f}'
cc='WEBVTT\n\n'
for key,gap,phrase in lines:
    t+=gap
    y=clips[key]=speech(key,phrase)
    starts[key]=t
    t+=len(y)/S
    ends[key]=t
    print(key,round(starts[key],2),round(t,2),flush=True)
    if key=='years':
        for at,description in [(ends['attack']+.28,'One box chimes Carol of the Bells.'),
                               (ends['attack']+1.7,'Another answers in a different key.')]:
            cc+=f'{stamp(at)} --> {stamp(at+1.36)}\n[{description}]\n\n'
    cc+=f'{stamp(starts[key])} --> {stamp(t+min(.10,gap))}\n{phrase}\n\n'
dur=np.ceil((t+3.48)*24)/24
cc+=f'{stamp(t+.18)} --> {stamp(t+1.6)}\n[A box chimes again.]\n'
(docs/'reveal-intro_v3.vtt').write_text(cc,encoding='utf8',newline='\n')


# Score and foley in stereo. Generate the envelope from the isolated performance.
rng=np.random.default_rng(26)
n=int(round(dur*S))
voice=np.zeros(n)
bed=np.zeros((n,2))
for k,y in clips.items():
    a=int(starts[k]*S)
    voice[a:a+len(y)]=y
rms=np.sqrt(np.mean(voice.reshape(-1,S//24)**2,axis=1))
(tmp/'cues.json').write_text(json.dumps(dict(start=starts,end=ends,dur=dur,
    mouth=np.clip((rms-.014)*4.7,0,1).round(3).tolist())))
def put(at,y,pan):
    i=int(at*S)
    l=min(len(y),n-i)
    if l>0:
        bed[i:i+l]+=y[:l,None]*np.sqrt([1-pan,1+pan])
def xaxis(d):
    return np.arange(int(S*d))/S
def tone(at,midi,vol=.05,inst='celesta',pan=0,d=1.2):
    x=xaxis(d)
    f=440*2**((midi-69)/12)
    w=x*2*np.pi*f
    if inst=='strings':
        env=np.minimum(1,x*3)*np.minimum(1,(d-x)*3)
        y=sum(np.sin(w*b+.12*np.sin(31*x+b*30)+.5*b) for b in (.995,1,1.006))/3
        y+=.18*np.sin(2*w)
    elif inst=='pluck':
        env=np.exp(-x*7)*(1-np.exp(-x*400))
        y=np.sin(w)+.43*np.sin(2*w)+.24*np.sin(w*3)*np.exp(-x*10)
    else:
        env=np.exp(-x*3)*(1-np.exp(-x*900))
        y=np.sin(w)+.33*np.sin(w*2.003)+.22*np.sin(w*3.991)*np.exp(-5*x)
        if inst=='bell':
            y+=.42*np.sin(2.74*w)+.35*np.sin(4.13*w)+.25*np.sin(5.45*w)
    put(at,vol*env*y*np.minimum(1,(d-x)*15),pan)
def noise(at,d,v,f,pan=0):
    x=xaxis(d)
    y=sosfilt(butter(2,[f*.5,f*1.5],fs=S,btype='band',output='sos'),rng.normal(size=len(x)))
    put(at,v*y*np.sin(np.pi*x/d)**1.5,pan)
A,B=starts,ends
# A lilting miniature waltz, with gaps for the chair, bells and sleeve.
chords=[(38,57,65,69,76),(43,59,65,70,74),(36,55,64,67,74),(41,57,60,67,72),
        (34,53,62,69,72),(40,55,62,67,70),(33,52,61,67,74),(33,55,61,64,70)]
for i,at in enumerate(np.arange(.08,dur,1.5)):
    if any(l<at<r for l,r in [(B['chair']-.9,A['unless']+.1),(B['attack']-1,A['years']+.2),
                               (B['tyler']-.45,B['rice']),(B['names']-.2,A['welcome']), (B['who']-1,dur)]):continue
    chord=chords[i%8]
    v=1.45 if at<3 or at>A['welcome'] else .84
    tone(at,chord[0],v*.059,'pluck',-.21)
    for j in (1,2):
        for h in chord[1:4]:
            tone(at+.5*j,h,.013*v,'pluck',.25)
    if i%4 in (0,1) or at>89:
        for h in chord[1:4]:
            tone(at,h,.012*v,'strings',rng.uniform(-.65,.65),1.76)
    for j,p in enumerate(([4,3,2,3],[4,2],[2,3,4],[])[i%4]):
        tone(at+[0,.35,.5,1][j],chord[p]+(12 if i%8<2 else 0),.023*v,pan=-.24)
    if i%2==0:noise(at+.98,.12,.03,8200,.4)
for at in [B['attack']+.28,B['attack']+1.7,B['who']+.18]:
    right=at>B['attack']+1 and at<A['years']
    for j,(dt,h) in enumerate(zip([0,.38,.57,.76],[0,-1,0,-4])):
        tone(at+dt,(83 if right else 76)+h,.092,'bell',.62 if right else -.6,1.72)
for i,h in enumerate([50,57,62,66,69,74,78,81,86]):
    tone(B['who']+1.29+i*.055,h,.061,'celesta',-.44+i*.11,2)
    if i<6:tone(B['who']+1.3,h,.05,'strings',.24,1.94)
for at in [3.16,3.26,9,10,11,12,13,14,A['santa']-.67,B['santa']+.22]:
    tone(at,84,.052,'pluck',-.35,.06)
    noise(at,.039,.17,3400,-.4)
for at in [A['tags']-.4,A['john']-.94,A['john']-.59,A['last']-.42,A['singer']-.28,
           A['rock']-.54,A['tango']-.32,A['tyler']-.28,A['rice']-.62,B['rice'],A['ah']-.68]:
    for j in range(6):noise(at+j*.041,.098,.052,1600+j*560,.24)
    tone(at+.22,44,.071,'pluck',.21,.32)
for at in np.arange(A['rock']-.62,A['rice']-.3,.18):
    noise(at,.09,.063,940)
    tone(at,53,.032,'pluck',-.1,.1)
for at in [B['chair']+.08,B['rice']+.29,B['sleeve']+.18]:
    x=xaxis(.43)
    put(at,np.sin(2*np.pi*(182*x-125*x*x))*np.exp(-x*9)*.12,0)
# Short room reflections and a light master limiter.
mix=bed+voice[:,None]*1.19
for dt,amt in [(.044,.078),(.071,.056),(.117,.035),(.178,.023),(.24,.015)]:
    s=int(S*dt)
    mix[s:]+=amt*mix[:-s,::-1]
mix*=np.clip((dur-np.arange(n)/S)*2,0,1)[:,None]
wavfile.write(tmp/'mix.wav',S,(np.tanh(1.35*mix)*30700).astype(np.int16))
print(tmp,dur)
