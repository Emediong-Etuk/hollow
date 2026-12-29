const {chromium}=require('playwright');const fs=require('fs');const B='https://hollow-tndz.onrender.com';
const V=process.argv[2],T=JSON.parse(fs.readFileSync(`time-${V}.json`));const D=`raw-${V}`;fs.rmSync(D,{recursive:true,force:true});fs.mkdirSync(D);
const sleep=ms=>new Promise(r=>setTimeout(r,Math.max(0,ms)));
(async()=>{
const b=await chromium.launch({args:['--force-device-scale-factor=1.5','--window-size=1280,648','--hide-scrollbars']});
const c=await b.newContext({viewport:null,timezoneId:'Africa/Lagos',locale:'en-GB',colorScheme:'light'});const p=await c.newPage();
await p.addInitScript(()=>{ // a visible pointer and an outline round the thing being talked about; the page itself is untouched
 addEventListener('DOMContentLoaded',()=>{const m=document.createElement('div');m.id='__c';m.innerHTML='<svg width="26" height="30" viewBox="0 0 26 30"><path d="M2 2v22l6-5 4 9 4-2-4-9h8z" fill="#111" stroke="#fff" stroke-width="2"/></svg>';
 Object.assign(m.style,{position:'fixed',left:'0',top:'0',zIndex:99999,pointerEvents:'none',transform:`translate(${sessionStorage.cx||1258}px,${sessionStorage.cy||330}px)`});document.documentElement.append(m);
 addEventListener('mousemove',e=>{m.style.transform=`translate(${e.clientX}px,${e.clientY}px)`;sessionStorage.cx=e.clientX;sessionStorage.cy=e.clientY},true);
 const h=document.createElement('div');h.id='__h';Object.assign(h.style,{position:'fixed',zIndex:99998,pointerEvents:'none',border:'4px solid #e8a317',borderRadius:'8px',opacity:0,transition:'opacity .25s'});document.documentElement.append(h);
 let el=null;window.__mark=e=>{el=e;h.style.opacity=e?1:0};const f=()=>{if(el&&!el.isConnected){el=null;h.style.transition='none';h.style.opacity=0;setTimeout(()=>h.style.transition='opacity .25s',50)}if(el){const r=el.getBoundingClientRect(),q=el.tagName==='LI'&&!el.closest('.flow')?3:8;const t=Math.max(3,r.top-q),bt=Math.min(innerHeight-3,r.bottom+q);Object.assign(h.style,{left:r.left-q+'px',top:t+'px',width:r.width+2*q+'px',height:Math.max(0,bt-t)+'px'})}requestAnimationFrame(f)};f();
 window.__scroll=(y,ms)=>new Promise(r=>{y=Math.max(0,Math.min(y,document.documentElement.scrollHeight-innerHeight));const a=scrollY,t0=performance.now();const s=t=>{let k=Math.min(1,(t-t0)/ms);const e=k<.5?4*k*k*k:1-Math.pow(-2*k+2,3)/2;scrollTo(0,a+(y-a)*e);k<1?requestAnimationFrame(s):r()};requestAnimationFrame(s)});
 })});
let mx=1258,my=330;
const move=async(loc,ms=700)=>{const r=await loc.boundingBox();const x=r.x+Math.min(r.width/2,140),y=r.y+r.height/2;const n=Math.round(ms/16),x0=mx,y0=my,t0=Date.now();for(let i=1;i<=n;i++){const k=i/n,e=k*k*(3-2*k);await p.mouse.move(x0+(x-x0)*e,y0+(y-y0)*e);await sleep(t0+ms*k-Date.now())}mx=x;my=y};
const click=async(loc,stay)=>{await move(loc);await sleep(120);await p.mouse.down();await sleep(70);await p.mouse.up();await sleep(250);if(stay)return;const x0=mx,y0=my;for(let i=1;i<=40;i++){const k=i/40,e=k*k*(3-2*k);await p.mouse.move(x0+(1258-x0)*e,y0+(330-y0)*e);await sleep(14)}mx=1258;my=330};
const to=async(loc,ms=1100,off=40)=>loc.first().evaluate((e,[ms,off])=>__scroll(e.getBoundingClientRect().top+scrollY-off,ms),[ms,off]);
const mark=loc=>loc.first().evaluate(e=>__mark(e)),unmark=()=>p.evaluate(()=>__mark(null));
const go=async u=>{await p.goto(B+u);await p.waitForSelector(u.startsWith('/runs')===false?'.status':'.facts');};
for(let i=0;i<20;i++){try{await go('/');break}catch{await sleep(3000)}}
await p.waitForSelector('.recorded');await p.mouse.move(mx,my);
const s=await c.newCDPSession(p);const F=[];s.on('Page.screencastFrame',f=>{const n=String(F.length).padStart(6,'0')+'.jpg';F.push([f.metadata.timestamp,n]);fs.writeFile(`${D}/${n}`,Buffer.from(f.data,'base64'),()=>{});s.send('Page.screencastFrameAck',{sessionId:f.sessionId}).catch(()=>{})});
await s.send('Page.startScreencast',{format:'jpeg',quality:93,maxWidth:1920,maxHeight:972,everyNthFrame:1});await sleep(500);
const S=[];const G=0.45;
const say=async(k,fn=async()=>{},gap=G)=>{const t0=Date.now();S.push([k,t0/1000]);
 const at=async(word,n=1)=>{let hit;for(const w of T[k].words)if(w[0].toLowerCase().replace(/[^a-z-]/g,'')===word&&--n===0){hit=w[1];break}if(hit===undefined)throw Error(`${k}: no word ${word}`);await sleep(t0+hit*1000-150-Date.now())};
 await fn(at);const late=Date.now()-t0-T[k].dur*1000;if(late>0)console.log(k,'action ran over by',late,'ms');await sleep(t0+(T[k].dur+gap)*1000-Date.now())};
const btn=n=>p.getByRole('button',{name:n});const waitDone=async sel=>{const t=Date.now();await p.waitForSelector(sel,{timeout:60000});console.log('waited',Date.now()-t,'ms for result')};
const ms={btn,say,to,mark,unmark,go,click,move,sleep,p,waitDone};
await require('./plan-'+V+'.cjs')(ms);await sleep(900);const end=Date.now()/1000;await s.send('Page.stopScreencast');await sleep(300);
fs.writeFileSync(`rec-${V}.json`,JSON.stringify({F,S,end}));console.log(V,F.length,'frames',(end-S[0][1]).toFixed(1),'s');await b.close()})().catch(e=>{console.error(e);process.exit(1)});
