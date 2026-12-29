# python3 build.py <video> [voice.mp3 starts.json]  -> out/<video>.mp4 ; silent draft if there is no voice
import json,sys,subprocess,os
V=sys.argv[1]; R=json.load(open(f'rec-{V}.json')); T=json.load(open(f'time-{V}.json')); os.makedirs('out',exist_ok=True)
t0=R['S'][0][1]-.35; end=R['end']; F=[f for f in R['F']]
first=[f for f in F if f[0]<=t0][-1:] ; F=[[t0,first[0][1]]]+[f for f in F if f[0]>t0]
# one picture for every 1/30 s: the newest frame the browser had shown by then, so picture and voice cannot drift apart
import shutil
seq=f'seq-{V}'; shutil.rmtree(seq,ignore_errors=True); os.makedirs(seq); j=0
for n in range(int((end-t0)*30)+1):
    while j+1<len(F) and F[j+1][0]<=t0+n/30: j+=1
    os.symlink(f'../raw-{V}/{F[j][1]}',f'{seq}/{n:06d}.jpg')
ts=lambda s:f"{int(s//3600)}:{int(s%3600//60):02d}:{s%60:05.2f}"
ev=[];srt=[]
for k,st in R['S']:
    st-=t0; w=T[k]['words']; page=[]; pages=[]
    for x in w:
        page.append(x)
        n=len(' '.join(y[0] for y in page))
        if x[0][-1] in '.?' or (n>58 and x[0][-1] in ',:') or n>78: pages.append(page); page=[]
    if page: pages.append(page)
    for i,pg in enumerate(pages):
        a=st+pg[0][1]; b=st+(pages[i+1][0][1] if i+1<len(pages) else T[k]['dur']+.35); ev.append((a,b,' '.join(y[0] for y in pg)))
L=end-t0
URL='hollow-tndz.onrender.com'
H=f"""[Script Info]
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2

[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: C,Hollow Caption,42,&H00F6F8F4,&H0,&H0,&H0,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1

[Events]
Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
"""
credit=(L-1.7,L,f"{URL}   |   Voice: ElevenLabs AI (elevenlabs.io)")
ev=[(a,min(b,credit[0]),t) for a,b,t in ev if a<credit[0]]+[credit]
open(f'{V}.ass','w').write(H+''.join(f"Dialogue: 0,{ts(a)},{ts(b)},C,,0,0,0,,{{\\pos(960,1027)}}{t}\n" for a,b,t in ev))
q=lambda s:f"{int(s//3600):02d}:{int(s%3600//60):02d}:{int(s%60):02d},{int(s%1*1000):03d}"
open(f'out/{V}.srt','w').write('\n'.join(f"{i+1}\n{q(a)} --> {q(b)}\n{t}\n" for i,(a,b,t) in enumerate(ev[:-1])))
vf=f"scale=1920:972,pad=1920:1080:0:0:color=0x12211C,ass={V}.ass:fontsdir=fonts,format=yuv420p"
cmd=['ffmpeg','-v','error','-y','-framerate','30','-i',f'{seq}/%06d.jpg']
if len(sys.argv)>2:
    A=json.load(open(sys.argv[3])); cmd+=['-i',sys.argv[2]]; fc=[f'[0:v]{vf}[v]',f'[1:a]aresample=48000,asplit={len(R["S"])}'+''.join(f'[i{n}]' for n in range(len(R['S'])))]
    for n,(k,st) in enumerate(R['S']):
        a,d=A[k],T[k]['dur']; fc.append(f"[i{n}]atrim={a:.3f}:{a+d+.12:.3f},asetpts=PTS-STARTPTS,afade=t=in:d=0.02,afade=t=out:st={d+.06:.3f}:d=0.06,adelay={int((st-t0)*1000)}:all=1[a{n}]")
    fc.append(''.join(f'[a{n}]' for n in range(len(R['S'])))+f'amix=inputs={len(R["S"])}:normalize=0,apad=whole_dur={L:.3f}[a]')
    cmd+=['-filter_complex',';'.join(fc),'-map','[v]','-map','[a]','-c:a','aac','-b:a','256k']
else: cmd+=['-vf',vf]
subprocess.run(cmd+['-t',f'{L:.3f}','-c:v','libx264','-preset','veryfast','-crf','18','-r','30','-movflags','+faststart',f'out/{V}-raw.mp4'],check=True); print(V,round(L,1),'s')
