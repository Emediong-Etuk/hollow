module.exports=async({btn,say,to,mark,unmark,go,click,move,sleep,p,waitDone})=>{
await say('p1');
await say('p2',async at=>{const li=p.locator('.hero li');await at('file');await mark(li.nth(0));await at('bug');await mark(li.nth(1));});
await say('p3',async at=>{await mark(p.locator('.hero h1'));await at('break');await unmark();await to(p.locator('#break'),1200,0);await at('forty');await click(btn(/Swap 40/));});
await say('p4',async at=>{await at('server');await to(p.locator('.choices'),900,40);await mark(p.locator('.steps').first());},.2);
await waitDone('.versus');await unmark();
await say('p5',async at=>{await to(p.locator('.versus'),900,40);await at('counting');await mark(p.locator('.simple'))});
await say('p6',async at=>{await mark(p.locator('.ours .verdict'));await at('exactly');await mark(p.locator('.ours .broken .scroll'))},.7);
await unmark();
await say('p7',async at=>{await to(p.locator('#how'),1300,0);const f=p.locator('#how .flow');await at('one');await mark(f.nth(0).locator('li').nth(0));await at('another');await mark(f.nth(0).locator('li').nth(1));await at('only');await mark(f.nth(0).locator('li').nth(2));await at('plain');await unmark();await to(f.nth(1),700,200);await mark(f.nth(1).locator('li').nth(2))});
await unmark();
await say('p8',async at=>{await to(p.locator('#results'),1300,0);const s=p.locator('#results .pair > section');await at('hollow');await mark(s.nth(0));await at('counting');await mark(s.nth(1));await at('neither');await mark(p.locator('#results dl > div').first());});
await unmark();
await say('p9',async()=>{await to(p.locator('.top'),1500,0)},1.6);
};
