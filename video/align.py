# python3 align.py <video> <voice.mp3>: matches the pauses in the voice to the punctuation in the script
import json,re,subprocess,sys
V,A=sys.argv[1:3]; L=json.load(open('lines.json'))[V]
o=subprocess.run(['ffmpeg','-hide_banner','-i',A,'-af','silencedetect=noise=-36dB:d=0.12','-f','null','-'],capture_output=True,text=True).stderr
st=[float(x) for x in re.findall(r'silence_start: ([-\d.]+)',o)]; en=[float(x) for x in re.findall(r'silence_end: ([\d.]+)',o)]
total=float(subprocess.run(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',A],capture_output=True,text=True).stdout)
if len(st)>len(en): en.append(total)
sil=[(max(0,a),b) for a,b in zip(st,en)]
head=sil[0][1] if sil and sil[0][0]<.05 else 0; tail=sil[-1][0] if sil and sil[-1][1]>total-.1 else total
sil=[s for s in sil if s[0]>=.05 and s[1]<=total-.1]
syl=lambda x:max(1,len(re.findall(r'[aeiouy]+',re.sub(r'e\b','',x.lower()))))*1.0+len(x)*.12 if x not in('SQL','SQL.') else 3.5
W=[];ks=list(L)
for k in ks:
    for x in L[k].split(): W.append([k,x])
# phrases = words up to punctuation; class: 3 end of line, 2 sentence, 1 comma/colon
P=[];cur=[]
for i,(k,x) in enumerate(W):
    cur.append(i); last=i+1==len(W) or W[i+1][0]!=k
    c=3 if last else 2 if x[-1] in '.?' else 1 if x[-1] in ',:' else 0
    if c: P.append((cur,c)); cur=[]
w=[sum(syl(W[i][1]) for i in p) for p,_ in P]; speech=(tail-head)-sum(b-a for a,b in sil); r=speech/sum(w)
# DP: boundary after phrase i -> silence j (or none, only for commas)
N=len(P)-1; M=len(sil); INF=1e9; best={(-1,-1):(0,None)} ; import functools
gap=lambda j1,j2:(sil[j2][0] if j2<M else tail)-(sil[j1][1] if j1>=0 else head)-sum(sil[q][1]-sil[q][0] for q in range(j1+1,min(j2,M)))
sys.setrecursionlimit(9999)
@functools.lru_cache(None)
def f(i,j): # best cost with boundary i placed on silence j
    if i==-1: return (0,None) if j==-1 else (INF,None)
    c=P[i][1] if i<N else 3; d=0
    if j<M: ln=sil[j][1]-sil[j][0]; d={3:max(0,.45-ln)*3,2:max(0,.3-ln)*3,1:0}[c]+(.0 if c>1 else max(0,ln-.6))
    b=(INF,None); s=0
    for i0 in range(i-1,max(-2,i-7),-1):
        s+=w[i0+1]
        if i0+1<i and P[i0+1][1]>1: break
        skip=.12*(i-i0-1)
        for j0 in ([-1] if i0==-1 else range(max(0,j-9),j)):
            q=f(i0,j0)[0]
            if q>=INF: continue
            e=s*r; g=gap(j0,j); miss=sum(max(0,sil[x][1]-sil[x][0]-.15) for x in range(j0+1,min(j,M)))
            t=q+(g-e)**2/e*2+skip+miss*1.5+d
            if t<b[0]: b=(t,(i0,j0))
    return b
cost,p=f(N,M); path=[(N,M)]
while p and p[0]!=-1: path.append(p); p=f(*p)[1]
path=path[::-1]; T=[None]*len(W); i0=-1; a=head; off=[]
for i,j in path:
    e=sil[j][0] if j<M else tail; ix=[q for x in range(i0+1,i+1) for q in P[x][0]]; tw=sum(syl(W[q][1]) for q in ix); t=a
    off.append((round((e-a)/(tw*r),2),' '.join(W[q][1] for q in ix)))
    for q in ix: d=(e-a)*syl(W[q][1])/tw; T[q]=[t,t+d]; t+=d
    a=sil[j][1] if j<M else None; i0=i
out={};S={}
for k in ks:
    ix=[i for i in range(len(W)) if W[i][0]==k]; s0=max(0,T[ix[0]][0]-.08); S[k]=s0
    out[k]={'dur':round(T[ix[-1]][1]+.1-s0,3),'words':[[W[i][1],round(T[i][0]-s0,3),round(T[i][1]-s0,3)] for i in ix]}
json.dump(out,open(f'time-{V}.json','w')); json.dump(S,open(f'starts-{V}.json','w'))
print(V,'cost',round(cost,2),'pauses',M,'line total',round(sum(x['dur'] for x in out.values()),1)); print({k:(round(S[k],2),out[k]['dur']) for k in ks}); print('most stretched:',sorted(off)[:3],sorted(off)[-3:])
