// Exercise the real exported sidebar, phone drawer and account menu in Chrome
// with a fixture machine that reports several subscriptions: the avatar row
// must keep the person's name readable, the account menu must stay a short
// list, and an opened card must read the same for every engine. No app
// bootstrap, authentication, browser profile or production API.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.LMC_PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(process.argv[2] || '/tmp/lmc-web-export');
const out = process.env.LMC_SMOKE_OUT ? path.resolve(process.env.LMC_SMOKE_OUT) : fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lmc-account-quota-layout-'));
fs.mkdirSync(out, { recursive: true });
console.log('Artifacts: '+out);
const originalHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const scripts = [...originalHtml.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
const main = scripts.at(-1);
const capture = `window.modules = new Map(); const define = window.__d;
window.__d = (factory,id,deps) => { window.modules.set(id,{factory,deps}); define(factory,id,deps); };
window.moduleExport = name => {
 const re = new RegExp('\\\\.'+name+'\\\\s*=(?!=)');
 for (const [id,m] of window.modules) if (re.test(m.factory.toString()) || m.factory.toString().includes(JSON.stringify(name))) { const e=window.__r(id); if(e[name]) return e; }
 throw new Error('Module export not found: '+name);
};`;
const fixture = `
for(const id of window.__entryRequires.slice(0,-1)) __r(id);
const init=modules.get(window.__entryRequires.at(-1)); __r(init.deps[0]);__r(init.deps[1]);
const React=moduleExport('useState'),h=React.createElement,{createRoot}=moduleExport('createRoot');
const {AccountMenuLayer,useAccountMenu}=moduleExport('AccountMenuLayer'),{AuthProvider}=moduleExport('AuthProvider');
const {FloatingSessionDrawer}=moduleExport('FloatingSessionDrawer');
const {useSessionDrawer}=moduleExport('useSessionDrawer');
const {GestureHandlerRootView}=moduleExport('GestureHandlerRootView');
useSessionDrawer.getState().setOpen(true);
const {SidebarView}=moduleExport('SidebarView');
window.closeQuotaMenu=()=>useAccountMenu.getState().close();
const {storage}=moduleExport('storage'),{apiSocket}=moduleExport('apiSocket');
const {UnistylesRuntime}=moduleExport('UnistylesRuntime');
const {SafeAreaProvider}=moduleExport('SafeAreaProvider');
// A single-account centre, where the owner sees quota. The real answer comes
// from the server, which this page never reaches.
function override(name,value) {
 const re=new RegExp('\\\\.'+name+'\\\\s*=');let count=0;
 for(const [id,m] of modules) if(re.test(m.factory.toString())){
  const e=__r(id),desc=Object.getOwnPropertyDescriptor(e,name);
  if(desc&&desc.writable){e[name]=value;count++}
 }
 if(!count) throw new Error('Cannot stub '+name);
}
const owner={loaded:true,accountId:null,username:null,role:null,isAdmin:false,isCoAdmin:false,canManageDevices:true,canManageMarketplace:true,canViewTeamUsage:false,showQuota:true,effectivePolicy:null,hasOtherAccounts:false};
override('useCurrentLmcAccount',()=>owner);
// ?traffic=N adds an operator tab with N data-plan cards, as a centre with configured external quota would.
const trafficCount=Number(new URLSearchParams(location.search).get('traffic')||0);
if(trafficCount){
 const plan=(i,left,total,warn)=>({id:'sim-'+i,title:'UK SIM '+i+' · Mobile data plan',icon:'cellular-outline',stale:false,footerText:null,metrics:[
  {id:'data',label:'Data',remainingText:String(left),totalText:'GB left / '+total+' GB',percent:left/total*100,tone:warn?'warning':'normal',metaLeft:'Renews 01/05',metaRight:'UK + EU'},
  {id:'roam',label:'Roaming',remainingText:String(Math.round(left/4*10)/10),totalText:'GB left / 12 GB',percent:left/4/12*100,tone:'normal',metaLeft:null,metaRight:null}]});
 const trafficState={tabs:[{id:'traffic',label:'Data plans'}],tabStates:{traffic:{data:{title:'Data plans',footnote:null,updatedAt:Date.now(),stale:false,cards:[plan(1,40,60,false),plan(2,6.5,60,true),plan(3,120,120,false),plan(4,18,30,false)].slice(0,trafficCount)},loading:false,failed:false,forbidden:false}},refreshTab:async()=>{}};
 override('useExternalQuotaTabs',()=>trafficState);
}
const now=Date.now();
const w=(id,left,days=4)=>({id,remaining:left,resetsAt:id==='five_hour'?now+4.3*3600000:now+days*86400000,durationMins:id==='five_hour'?300:10080,pending:false});
// Antigravity reports its weekly window first; the card must not.
const agy=(pool,label,egress,host,g,c)=>({engine:'agy',poolId:pool,accountLabel:label,egressLabel:egress,machineId:pool,machineIds:[pool],machineNames:[host],status:'ready',plan:null,capturedAt:now-60000,refreshFailed:false,stale:false,windows:[],resetCredits:null,groups:[{id:'gemini',windows:[w('seven_day',g,6),w('five_hour',100)]},{id:'claude_gpt',windows:[w('seven_day',c,6),w('five_hour',100)]}]});
const all=[
 {engine:'claude',plan:'max',poolId:'claude-main',accountLabel:'Main #1',egressLabel:'UK-1',machineId:'m1',machineIds:['m1'],machineNames:['Studio'],capturedAt:now-60000,refreshFailed:false,stale:false,windows:[w('five_hour',98),w('seven_day',100),w('fable_week',99)],resetCredits:null},
 {...agy('agy-work','Work #2','UK-2','build-server-ubuntu',95.5,100),concurrencyLimit:3},
 agy('agy-home','Home #3','UK-1','Studio',12,0.4),
 {engine:'codex',plan:'pro',poolId:'codex-main',accountLabel:'Main #1',machineId:'m1',machineIds:['m1'],machineNames:['Studio'],capturedAt:now-120000,refreshFailed:false,stale:false,windows:[w('five_hour',64),w('seven_day',72)],usageCredits:{balance:53480.07,capturedAt:now,unlimited:false,stale:false},resetCredits:null,concurrencyLimit:4},
 {engine:'claude',plan:'max',poolId:'claude-work',accountLabel:'Work #2',egressLabel:'UK-2',machineId:'m2',machineIds:['m2'],machineNames:['build-server-ubuntu'],capturedAt:now-60000,refreshFailed:false,stale:false,windows:[w('five_hour',41),w('seven_day',33),w('fable_week',20)],resetCredits:null},
 agy('agy-spare','Spare #4','UK-3','laptop',70,55),
];
window.accountCount=Number(new URLSearchParams(location.search).get('accounts')||4);
// Sessions generating at once travel beside each machine's reading, attributed by its slot pool ids.
// The quota machine counts 1 Claude, 6 Codex and 2 Antigravity (Work #2) sessions. A second machine has
// no reading at all (its reply is an error) and no Claude provider, yet runs 1 more busy Claude session
// on the same subscription and 1 on Work #2: Claude reads 2/15 only if that machine is counted, Work #2 3/3
// against its own limit, Codex 6/4 over its limit. Home #3 has no counts and must show nothing new; the
// second machine's Codex count names no pool and matches no card, so it is dropped.
const counts={'quota-fixture':[{engine:'claude',poolId:'claude-main',busy:1,live:1},{engine:'codex',poolId:'codex-main',busy:6,live:6},{engine:'agy',poolId:'agy-work',busy:2,live:3}],
 'counts-fixture':[{engine:'claude',poolId:'claude-main',busy:1,live:2},{engine:'codex',busy:3,live:3},{engine:'agy',poolId:'agy-work',busy:1,live:1}]};
apiSocket.machineRPC=async(id,method)=>{
 if(method!=='account-quota'||!counts[id])throw Error('Unexpected RPC '+method);
 return id==='quota-fixture'?{snapshot:{providers:structuredClone(all.slice(0,window.accountCount))},machineConcurrency:counts[id]}:{error:'unavailable',machineConcurrency:counts[id]};
};
const name=new URLSearchParams(location.search).get('name')||'Aisaka Demo';
storage.setState({isDataReady:true,profile:{id:'demo',firstName:name.split(' ')[0],lastName:name.split(' ').slice(1).join(' ')},machines:{'quota-fixture':{id:'quota-fixture',active:true,createdAt:1,metadata:{host:'Demo',accountQuota:true,happyCliVersion:'1.2.256'}},'counts-fixture':{id:'counts-fixture',active:true,createdAt:2,metadata:{host:'Runner',accountQuota:true,happyCliVersion:'1.2.256'}}}});
window.setTheme=theme=>{UnistylesRuntime.setAdaptiveThemes(false);UnistylesRuntime.setTheme(theme);document.body.style.background=theme==='dark'?'#141414':'#efeff2'};
function App(){const [size,setSize]=React.useState({w:innerWidth,h:innerHeight});React.useEffect(()=>{const f=()=>setSize({w:innerWidth,h:innerHeight});addEventListener('resize',f);return()=>removeEventListener('resize',f)},[]);
return h(SafeAreaProvider,{initialMetrics:{frame:{x:0,y:0,width:size.w,height:size.h},insets:{top:0,bottom:0,left:0,right:0}}},h(AuthProvider,{initialCredentials:null},h('div',{style:{width:size.w,height:size.h}},size.w>=768?h('div',{style:{display:'flex',height:size.h,width:360}},h(SidebarView,{})):h(GestureHandlerRootView,{style:{flex:1}},h(FloatingSessionDrawer,{})),h(AccountMenuLayer,{}))));}
// The chosen language's strings load on demand; wait for them so the first paint is already in that language.
(async()=>{const lang=new URLSearchParams(location.search).get('lang');if(lang)await moduleExport('ensureLanguageLoaded').ensureLanguageLoaded(lang);createRoot(document.getElementById('root')).render(h(App));})();
`;
const fonts=fs.readdirSync(path.join(root,'assets/sources/assets/fonts')).filter(f=>f.startsWith('IBMPlexSans-')).map(f=>`@font-face{font-family:'${f.split('.')[0]}';src:url('/assets/sources/assets/fonts/${f}')}`).join('');
const styles=[...originalHtml.matchAll(/<style[^>]*>[\s\S]*?<\/style>|<link[^>]+rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('');
const html = `<!doctype html>${styles}<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${fonts}body{margin:0;font-family:IBMPlexSans-Regular,Arial,sans-serif}</style><div id="root"></div>${scripts.map(s=>`<script src="${s}"></script>`).join('')}<script src="/fixture.js"></script>`;
const server=http.createServer((req,res)=>{
 let content, type='text/javascript';
 const pathname=decodeURIComponent(req.url.split('?')[0]);
 if(pathname==='/'){content=html;type='text/html';}
 else if(pathname==='/fixture.js')content=fixture;
 else {
  const file=path.resolve(root,'.'+pathname);
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
  content=fs.readFileSync(file);
  if(pathname===main){
   // The export is one script: Metro's prelude, every module, then the entry
   // requires. Hook module definitions right after the prelude and hold the
   // entry requires back so the fixture decides what boots.
   let text=content.toString();
   const entry=[...text.matchAll(/\n__r\((\d+)\);/g)].map(m=>Number(m[1]));
   text=text.replace(/(\n__r\(\d+\);)+\s*$/,'');
   const firstDefine=text.indexOf('\n__d(');
   if(firstDefine<0||!entry.length)throw new Error('Unexpected bundle layout');
   content=text.slice(0,firstDefine)+'\n'+capture+text.slice(firstDefine)+'\nwindow.__entryRequires='+JSON.stringify(entry)+';';
  }
  if(pathname.endsWith('.ttf'))type='font/ttf';
  if(pathname.endsWith('.png'))type='image/png';
  if(pathname.endsWith('.css'))type='text/css';
 }
 res.setHeader('Content-Type',type);res.end(content);
});
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch({headless:true,executablePath:process.env.LMC_CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',args:['--disk-cache-size=0','--renderer-process-limit=4','--disable-extensions']});
 const errors=[];
 const language=process.env.LMC_UI_LANGUAGE || 'en';
 const origin='http://127.0.0.1:'+server.address().port;
 try{
  // Phone widths open the drawer, desktop the sidebar. 440 is the widest phone, 360 a narrow one.
  for(const [width,height] of [[440,956],[360,740],[1280,820]]){
   for(const theme of ['light','dark']){
    const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:2,hasTouch:width<768,locale:language==='zh-Hans'?'zh-CN':'en-US'});
    await context.addInitScript(language=>localStorage.setItem(['lmc-signed-out','settings'].join(String.fromCharCode(92)),JSON.stringify({settings:{preferredLanguage:language},version:1})),language);
    await context.route('**/*',route=>route.request().url().startsWith(origin)||route.request().url().startsWith('data:')?route.continue():route.abort());
    const page=await context.newPage();page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
    // A long name is what the rings used to squeeze out.
    await page.goto(origin+'/?lang='+language+'&name='+encodeURIComponent('Aisaka Moe Demo'));
    await page.evaluate(theme=>setTheme(theme),theme);
    const labels=await page.evaluate(()=>{const {t}=moduleExport('getCurrentLanguage');return {
     account:t('lmc.list.accountAndSettings'),five:t('localFeatures.quotaFiveHour'),weekly:t('localFeatures.quotaWeekly'),concurrency:t('localFeatures.quotaConcurrency'),signOut:t('lmc.menu.signOut')}});
    // The tone colours of quotaDisplay.quotaToneColor, as the browser reports them.
    const toneRgb={good:theme==='dark'?'rgb(61, 190, 139)':'rgb(33, 160, 107)',warn:theme==='dark'?'rgb(240, 184, 74)':'rgb(224, 154, 13)',low:theme==='dark'?'rgb(240, 115, 120)':'rgb(227, 72, 77)'};
    const tag=`${width}-${theme}`;
    const row=page.getByRole('button',{name:labels.account,exact:true});
    await row.waitFor({timeout:15000});
    await page.getByTestId('avatar-quota-rings').waitFor({timeout:15000});
    // Wait for the row to settle on a density after its first layout.
    await page.waitForTimeout(300);

    // 1. The avatar row: three engines, one ring each, and the whole name.
    const rowFit=await row.evaluate((node)=>{
     const rings=node.querySelector('[data-testid=avatar-quota-rings]');
     const texts=[...node.querySelectorAll('div[dir=auto]')].filter(t=>!rings.contains(t));
     const r=node.getBoundingClientRect(),g=rings.getBoundingClientRect();
     const ringSvgs=[...rings.querySelectorAll('svg')].filter(svg=>svg.getAttribute('width')==='22');
     return {row:r.width,rings:g.width,ringCount:ringSvgs.length,ringCircleCounts:ringSvgs.map(svg=>svg.querySelectorAll('circle').length),ringText:rings.innerText.trim(),
      texts:texts.map(t=>({text:t.innerText,clipped:t.scrollWidth>t.clientWidth+0.5,width:t.getBoundingClientRect().width}))};
    });
    assert.equal(rowFit.ringCount,3,'one ring per engine, however many accounts: '+JSON.stringify(rowFit));
    assert.deepEqual(rowFit.ringCircleCounts,[2,2,2],'all three engines render a single primary-weekly ring (no split ring): '+JSON.stringify(rowFit));
    // The ring's dot also marks an account generating above its recommended concurrency.
    assert.equal(await row.getByTestId('avatar-quota-low-codex').count(),1,'Codex is over its concurrency limit');
    assert.equal(await row.getByTestId('avatar-quota-low-claude').count(),0,'Claude is within its limit and its only account is healthy');
    const nameText=rowFit.texts.find(text=>text.text==='Aisaka Moe Demo');
    assert.ok(nameText,'the row shows the whole name: '+JSON.stringify(rowFit));
    // The name always keeps its guaranteed room. On the narrowest phone that room is all there is, so a
    // fifteen-character name may still be shortened there; everywhere else it is whole.
    assert.ok(nameText.width>=100,'the name keeps its room: '+JSON.stringify(rowFit));
    for(const text of rowFit.texts)if(width>=400||text!==nameText)assert.equal(text.clipped,false,`"${text.text}" is cut off in the ${width}px avatar row: ${JSON.stringify(rowFit)}`);
    await row.screenshot({path:path.join(out,`row-${tag}.png`)});

    // 2. The menu with four accounts: four lines, nothing to scroll past.
    await row.click();
    const cards=page.getByTestId('account-quota-cards');
    await cards.waitFor({timeout:10000});
    await page.getByTestId('quota-claude-summary').waitFor();
    assert.equal(await page.getByRole('progressbar').count(),0,'several accounts start folded');
    const folded=await page.evaluate(()=>{
     const scroll=document.querySelector('[data-testid=account-menu-scroll]');
     const heights=[...document.querySelectorAll('[data-testid^=quota-]')].filter(n=>/^quota-(claude|codex|agy)(-[a-z-]+)?$/.test(n.dataset.testid)&&!/-(summary|toggle|summary-concurrency)$/.test(n.dataset.testid)&&!/^quota-agy-(gemini|claude_gpt)$/.test(n.dataset.testid)).map(n=>Math.round(n.getBoundingClientRect().height));
     return {scrollable:scroll.scrollHeight>scroll.clientHeight+1,menu:Math.round(scroll.getBoundingClientRect().height),heights,overflowX:document.documentElement.scrollWidth>innerWidth};
    });
    assert.equal(folded.heights.length,4,'four account cards: '+JSON.stringify(folded));
    assert.ok(new Set(folded.heights).size===1&&folded.heights[0]<=46,'folded cards are one line each and all alike: '+JSON.stringify(folded));
    assert.equal(folded.scrollable,false,`four folded accounts fit a ${width}x${height} screen without scrolling: ${JSON.stringify(folded)}`);
    assert.equal(folded.overflowX,false);
    assert.equal(await page.getByTestId('quota-engine-filter-bar').count(),0,'a folding list needs no second way to shorten it');
    assert.ok(folded.menu<=height*0.62,'four accounts leave the menu well short of the screen: '+JSON.stringify(folded));
    for(const id of ['quota-claude-summary','quota-agy-agy-work-summary','quota-agy-agy-home-summary','quota-codex-summary']){
     const fit=await page.getByTestId(id).evaluate(n=>{const card=n.closest('[data-testid^=quota-]:not([data-testid$=-summary])');const texts=[...card.querySelectorAll('div[dir=auto]')];
      // Text that does not overflow its own box can still run under its neighbour when a line is too full.
      const side=n.parentElement.getBoundingClientRect().left,main=n.parentElement.parentElement.children[0];
      const overlapping=[...main.querySelectorAll('div[dir=auto]')].filter(t=>t.getBoundingClientRect().right>side+0.5).map(t=>t.innerText);
      return {right:n.getBoundingClientRect().right,card:card.getBoundingClientRect().right,clippedSummary:[...n.querySelectorAll('div[dir=auto]')].some(t=>t.scrollWidth>t.clientWidth+0.5),name:texts[0].innerText,nameClipped:texts[0].scrollWidth>texts[0].clientWidth+0.5,overlapping}});
     assert.ok(fit.right<=fit.card&&!fit.clippedSummary&&!fit.nameClipped&&fit.overlapping.length===0,`${id} fits its line at ${width}px: ${JSON.stringify(fit)}`);
    }
    assert.match(await page.getByTestId('quota-agy-agy-home-summary').innerText(),/12%[\s\S]*<1%/,'a nearly empty pool is not rounded to 0%');
    // Above 80 % of the limit a folded line keeps its figures and gains a mark in front of them, in the
    // meter's tone and without text; the reading itself is in the line's label.
    const mark=async(id)=>page.getByTestId(id).evaluate(n=>{const summary=n.closest('[data-testid$=-summary]');const r=n.getBoundingClientRect();
     return {text:n.innerText.replace(/[\uE000-\uF8FF\s]/g,''),colors:[...n.querySelectorAll('*')].map(e=>getComputedStyle(e).color),w:Math.round(r.width),h:Math.round(r.height),
      beforeFigures:[...summary.querySelectorAll('div[dir=auto]')].filter(t=>/\d%/.test(t.innerText)).every(t=>t.getBoundingClientRect().left>=r.right-0.5),label:summary.getAttribute('aria-label')}});
    const codexMark=await mark('quota-codex-summary-concurrency');
    assert.ok(codexMark.colors.includes(toneRgb.low)&&codexMark.text===''&&codexMark.w<=14&&codexMark.h<=16&&codexMark.beforeFigures,'over the limit: a small red mark before the figures: '+JSON.stringify(codexMark));
    assert.match(codexMark.label,/6 \/ 4/,'the reading is in the label');
    assert.match(await page.getByTestId('quota-codex-summary').innerText(),/64%[\s\S]*72%/,'the figures stay');
    const workMark=await mark('quota-agy-agy-work-summary-concurrency');
    assert.ok(workMark.colors.includes(toneRgb.warn)&&workMark.beforeFigures,'at the limit: an amber mark: '+JSON.stringify(workMark));
    assert.match(await page.getByTestId('quota-agy-agy-work-summary').innerText(),/96%[\s\S]*100%/);
    assert.equal(await page.getByTestId('quota-claude-summary-concurrency').count(),0,'within 80 % of the limit the line has no mark');
    await page.waitForTimeout(450); // the popover's entrance
    if(width<768){
     const align=await page.evaluate(()=>{
      const d=document.querySelector('[data-testid=floating-session-drawer]').getBoundingClientRect();
      const m=document.querySelector('[data-testid=account-menu-card]').getBoundingClientRect();
      return {dLeft:d.left,dRight:d.right,dWidth:d.width,mLeft:m.left,mRight:m.right,mWidth:m.width};
     });
     assert.ok(Math.abs(align.mLeft-align.dLeft)<=0.5&&Math.abs(align.mRight-align.dRight)<=0.5,'settled phone account menu aligns flush with drawer edges: '+JSON.stringify(align));
    }
    await page.screenshot({path:path.join(out,`menu-folded-${tag}.png`)});

    // 3. Opening a card: the same anatomy for Claude and Antigravity, 5-hour window on the left.
    const columns=async(scope)=>scope.getByRole('progressbar').evaluateAll(nodes=>nodes.map(n=>({label:n.getAttribute('aria-label'),x:Math.round(n.getBoundingClientRect().x),y:Math.round(n.getBoundingClientRect().y),w:Math.round(n.getBoundingClientRect().width)})));
    await page.getByTestId('quota-claude-toggle').click();
    await page.getByTestId('quota-fable-legend').waitFor();
    const claudeAll=await columns(page.getByTestId('quota-claude'));
    const concurrencyMeter=claudeAll.find(c=>c.label===labels.concurrency);
    const claude=claudeAll.filter(c=>c!==concurrencyMeter);
    assert.deepEqual(claude.map(c=>c.label),[labels.five,labels.weekly]);
    // One more meter under the windows, in the same anatomy, as wide as both columns.
    assert.ok(concurrencyMeter&&concurrencyMeter.y>claude[0].y&&concurrencyMeter.x===claude[0].x&&concurrencyMeter.w>=claude[0].w+claude[1].w,'the concurrency meter sits under the windows: '+JSON.stringify(claudeAll));
    // 2 busy: one on the quota machine and one on the machine without a reading or a Claude provider.
    assert.equal(await page.getByTestId('quota-claude-concurrency-value').innerText(),'2 / 15');
    assert.doesNotMatch(await page.getByTestId('quota-claude').innerText(),/Runner/,'counting a machine does not add it to the card as a quota source');
    assert.equal(await page.getByTestId('quota-claude-concurrency-bar').evaluate(n=>getComputedStyle(n).backgroundColor),toneRgb.good,'within 80 % of the limit reads green');
    assert.match(await page.getByTestId('quota-claude-concurrency').innerText(),/3/,'the meter says how many sessions are live');
    assert.ok(claude[0].x<claude[1].x&&claude[0].y===claude[1].y&&Math.abs(claude[0].w-claude[1].w)<=1,'Claude windows sit side by side: '+JSON.stringify(claude));
    await page.getByTestId('quota-agy-agy-work-toggle').click();
    await page.getByTestId('quota-agy-agy-work').getByTestId('quota-agy-claude_gpt').waitFor();
    for(const group of ['gemini','claude_gpt']){
     const pool=await columns(page.getByTestId('quota-agy-agy-work').getByTestId('quota-agy-'+group));
     assert.deepEqual(pool.map(c=>c.label),[labels.five,labels.weekly],'Antigravity '+group+' follows the shared order');
     assert.ok(pool[0].x===claude[0].x&&pool[1].x===claude[1].x&&pool[0].w===claude[0].w,'Antigravity columns line up with the Claude card: '+JSON.stringify({pool,claude}));
    }
    assert.equal(await page.getByTestId('quota-agy-agy-work-concurrency-value').innerText(),'3 / 3');
    assert.equal(await page.getByTestId('quota-agy-agy-work-concurrency-bar').evaluate(n=>getComputedStyle(n).backgroundColor),toneRgb.warn,'above 80 % up to the limit reads amber');
    // What the pace allows is said for every weekly window, not only Claude's.
    assert.equal(await page.getByTestId('quota-claude').getByTestId('quota-weekly-balance').count(),1);
    assert.equal(await page.getByTestId('quota-agy-agy-work').getByTestId('quota-weekly-balance').count(),2);
    const open=await page.evaluate(()=>({claude:Math.round(document.querySelector('[data-testid=quota-claude]').getBoundingClientRect().height),agy:Math.round(document.querySelector('[data-testid=quota-agy-agy-work]').getBoundingClientRect().height),overflowX:document.documentElement.scrollWidth>innerWidth,
     clipped:[...document.querySelectorAll('[data-testid=account-quota-cards] div[dir=auto]')].filter(t=>t.scrollWidth>t.clientWidth+0.5).map(t=>({text:t.innerText,marked:!!t.closest('[data-testid$=-toggle]')?.querySelector('[data-testid$=-summary-concurrency]')}))}));
    // On a 360px phone a folded line may shorten its account label to keep the figures whole, and so may a
    // line carrying the concurrency mark at any width; nothing else gives way.
    open.clipped=open.clipped.filter(c=>!((width<400||c.marked)&&/^(Main|Work|Home|Spare) #\d$/.test(c.text))).map(c=>c.text);
    await page.getByTestId('account-menu-scroll').evaluate(n=>n.scrollTo(0,0));
    await page.screenshot({path:path.join(out,`menu-open-${tag}.png`)});
    // Narrow phones wrap the notes under each bar onto more lines.
    // Both carry the concurrency meter under their windows.
    assert.ok(open.claude<=(width>=400?245:270)&&open.agy<=(width>=400?325:355),'opened cards stay compact: '+JSON.stringify(open));
    assert.equal(open.overflowX,false);
    assert.deepEqual(open.clipped,[],'nothing inside an opened card is cut off at '+width+'px');
    // The other two stayed folded, and the sign-out row is still reachable.
    assert.equal(await page.getByTestId('quota-agy-agy-home').getByRole('progressbar').count(),0);
    // An agent that does not count sessions: its opened card shows nothing new.
    await page.getByTestId('quota-agy-agy-home-toggle').click();
    await page.getByTestId('quota-agy-agy-home').getByTestId('quota-agy-gemini').waitFor();
    assert.equal(await page.getByTestId('quota-agy-agy-home').getByRole('progressbar').count(),4,'two pools, two windows each, no concurrency meter');
    assert.equal(await page.getByTestId('quota-agy-agy-home-concurrency').count(),0);
    await page.getByTestId('quota-agy-agy-home-toggle').click();
    await page.getByTestId('quota-agy-agy-home-summary').waitFor();
    await page.getByText(labels.signOut,{exact:true}).scrollIntoViewIfNeeded();

    // 3b. Touch, on phones: a drag that starts on the menu or on the dimmed page behind it must not
    //     reach the page (iOS Safari pans the whole document otherwise), and the list itself still
    //     scrolls under the finger. Chrome cannot show the iOS pan; it can show which moves were cancelled.
    if(width<768){
     const client=await context.newCDPSession(page);
     await page.evaluate(()=>{window.__moves=[];document.addEventListener('touchmove',e=>window.__moves.push(e.defaultPrevented),{passive:true})});
     const drag=async(x,y1,y2)=>{
      await page.evaluate(()=>{window.__moves=[]});
      await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y:y1}]});
      for(let i=1;i<=8;i++){await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y1+(y2-y1)*i/8}]});await page.waitForTimeout(16);}
      await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await page.waitForTimeout(120);
      return page.evaluate(()=>window.__moves);
     };
     const scroll=page.getByTestId('account-menu-scroll');
     const state=()=>scroll.evaluate(n=>({top:Math.round(n.scrollTop),room:Math.round(n.scrollHeight-n.clientHeight)}));
     // A touch drag ends in a fling. Wait for it to stop before placing the list for the next drag.
     // Under load the fling can start late, after two equal reads: wait for three, and place again if it still moved.
     const settle=async()=>{let last=-1,still=0;for(let i=0;i<60&&still<2;i++){const now=(await state()).top;still=now===last?still+1:0;last=now;await page.waitForTimeout(120);}};
     const place=async(to)=>{let st,dbg;for(let attempt=0;attempt<3;attempt++){await settle();dbg=await scroll.evaluate((n,to)=>{const a=n.scrollTop;n.scrollTop=to==='end'?n.scrollHeight:0;return [a,n.scrollTop,getComputedStyle(n).scrollBehavior,n.scrollHeight,n.clientHeight]},to);await page.waitForTimeout(200);st=await state();if(to==='end'?st.top>=st.room-1:st.top===0)break;}if(process.env.LMC_SMOKE_DEBUG)console.log('place',to,JSON.stringify(dbg),JSON.stringify(st));return st;};
     // Open the other two cards as well so the list is longer than the menu.
     await page.getByTestId('quota-agy-agy-home-toggle').click();
     await page.getByTestId('quota-codex-toggle').click();
     const before=await place('top');
     const box=await scroll.boundingBox();
     assert.ok(before.room>40,'four open cards overflow the menu: '+JSON.stringify(before));
     const x=box.x+box.width/2;
     const up=await drag(x,box.y+box.height*0.75,box.y+box.height*0.25);
     const scrolled=await state();
     assert.ok(scrolled.top>before.top,'the list scrolls under the finger: '+JSON.stringify({before,scrolled,up}));
     assert.ok(up.length===0||up[0]===false,'a move that scrolls the list is not cancelled: '+JSON.stringify(up));
     assert.equal((await place('top')).top,0);
     const pull=await drag(x,box.y+box.height*0.25,box.y+box.height*0.75);
     assert.ok(pull.length>0&&pull.every(Boolean),'pulling down at the top of the list is cancelled instead of dragging the page: '+JSON.stringify(pull));
     const atEnd=await place('end');
     assert.ok(atEnd.top>=atEnd.room-1,'the list is at its end: '+JSON.stringify(atEnd));
     const push=await drag(x,box.y+box.height*0.75,box.y+box.height*0.25);
     const chain=await page.evaluate(([x,y])=>{const out=[];for(let n=document.elementFromPoint(x,y);n;n=n.parentElement){const o=getComputedStyle(n).overflowY;if(o==='auto'||o==='scroll')out.push({id:n.dataset.testid||n.tagName,o,top:n.scrollTop,room:n.scrollHeight-n.clientHeight});}return out},[x,box.y+box.height*0.75]);
     assert.ok(push.length>0&&push.every(Boolean),'pushing up at the end of the list is cancelled as well: '+JSON.stringify({push,chain,state:await state()}));
     await place('top');
     await page.getByTestId('quota-agy-agy-home-toggle').click();
     await page.getByTestId('quota-codex-toggle').click();
     // The dimmed page beside the menu: nothing there scrolls, so every move is cancelled.
     const outside=await drag(width-5,height*0.3,height*0.5);
     assert.ok(outside.length>0&&outside.every(Boolean),'a drag on the dimmed page is cancelled: '+JSON.stringify(outside));
     assert.deepEqual(await page.evaluate(()=>[scrollY,document.documentElement.scrollTop,document.body.scrollTop]),[0,0,0],'the page itself has not moved');
    }

    // 4. Closing and reopening keeps what was opened; folding again restores the line.
    await page.evaluate(()=>closeQuotaMenu());
    await cards.waitFor({state:'detached'});
    await row.click();
    await page.getByTestId('quota-fable-legend').waitFor();
    assert.equal(await page.getByTestId('quota-claude-toggle').getAttribute('aria-expanded'),'true');
    await page.getByTestId('quota-claude-toggle').click();
    await page.getByTestId('quota-agy-agy-work-toggle').click();
    await page.getByTestId('quota-claude-summary').waitFor();
    assert.equal(await page.getByRole('progressbar').count(),0);
    await page.evaluate(()=>closeQuotaMenu());
    await cards.waitFor({state:'detached'});

    // 5. Two accounts need no folding: both open, the menu still short. A fresh
    //    context, so neither the cached snapshot nor what was opened carries over.
    await context.close();
    const small=await browser.newContext({viewport:{width,height},deviceScaleFactor:2,locale:language==='zh-Hans'?'zh-CN':'en-US'});
    await small.addInitScript(language=>localStorage.setItem(['lmc-signed-out','settings'].join(String.fromCharCode(92)),JSON.stringify({settings:{preferredLanguage:language},version:1})),language);
    await small.route('**/*',route=>route.request().url().startsWith(origin)||route.request().url().startsWith('data:')?route.continue():route.abort());
    const two=await small.newPage();two.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
    await two.goto(origin+'/?accounts=2&lang='+language+'&name='+encodeURIComponent('Aisaka Moe Demo'));
    await two.evaluate(theme=>setTheme(theme),theme);
    const twoRow=two.getByRole('button',{name:labels.account,exact:true});
    await twoRow.waitFor({timeout:15000});await two.getByTestId('avatar-quota-rings').waitFor({timeout:15000});
    await two.waitForTimeout(300);
    // Two engines leave room on a wide row: the figures come back beside the rings.
    const twoFit=await twoRow.evaluate((node)=>{const rings=node.querySelector('[data-testid=avatar-quota-rings]');const name=[...node.querySelectorAll('div[dir=auto]')].find(t=>t.innerText==='Aisaka Moe Demo');return {rings:[...rings.querySelectorAll('svg')].filter(svg=>svg.getAttribute('width')==='22').length,figures:rings.innerText.trim().length>0,nameClipped:name.scrollWidth>name.clientWidth+0.5,name:Math.round(name.getBoundingClientRect().width)}});
    assert.equal(twoFit.rings,2);assert.equal(twoFit.nameClipped,false,'with two engines the name is whole at every width: '+JSON.stringify(twoFit));
    assert.ok(twoFit.name>=100,JSON.stringify(twoFit));
    await twoRow.click();
    await two.getByTestId('quota-claude').getByRole('progressbar').first().waitFor();
    assert.equal(await two.getByRole('progressbar').count(),2+4+2,'two accounts open in full, each with its concurrency meter');
    assert.equal(await two.getByTestId('quota-claude-toggle').getAttribute('aria-expanded'),'true');
    await two.waitForTimeout(450);
    await two.screenshot({path:path.join(out,`menu-two-${tag}.png`)});
    await small.close();

    // 6. The operator tab (data plans) is drawn by the same rules: folded lines when there are several,
    //    the figures whole, and an opened card with one compact meter per metric.
    const plans=await browser.newContext({viewport:{width,height},deviceScaleFactor:2,locale:language==='zh-Hans'?'zh-CN':'en-US'});
    await plans.addInitScript(language=>localStorage.setItem(['lmc-signed-out','settings'].join(String.fromCharCode(92)),JSON.stringify({settings:{preferredLanguage:language},version:1})),language);
    await plans.route('**/*',route=>route.request().url().startsWith(origin)||route.request().url().startsWith('data:')?route.continue():route.abort());
    const tp=await plans.newPage();tp.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
    await tp.goto(origin+'/?traffic=4&accounts=2&lang='+language+'&name='+encodeURIComponent('Aisaka Moe Demo'));
    await tp.evaluate(theme=>setTheme(theme),theme);
    const tpRow=tp.getByRole('button',{name:labels.account,exact:true});
    await tpRow.waitFor({timeout:15000});
    await tpRow.click();
    await tp.getByRole('tab',{name:'Data plans',exact:true}).click();
    await tp.getByTestId('external-quota-summary-sim-1').waitFor();
    const planFold=await tp.evaluate(()=>{
     const cards=[...document.querySelectorAll('[data-testid^=external-quota-card-]')];
     return {heights:cards.map(n=>Math.round(n.getBoundingClientRect().height)),bars:document.querySelectorAll('[data-testid=quota-tab-panels] [role=progressbar]').length,
      summaries:cards.map(n=>n.querySelector('[data-testid^=external-quota-summary-]').innerText.replace(/\s+/g,' ').trim()),
      clipped:cards.flatMap(n=>[...n.querySelectorAll('[data-testid^=external-quota-summary-] div[dir=auto]')].filter(t=>t.scrollWidth>t.clientWidth+0.5).map(t=>t.innerText)),
      filter:document.querySelectorAll('[data-testid=external-quota-card-filter]').length,overflowX:document.documentElement.scrollWidth>innerWidth};
    });
    assert.equal(planFold.heights.length,4);
    assert.ok(new Set(planFold.heights).size===1&&planFold.heights[0]<=46,'folded plan cards are one line each: '+JSON.stringify(planFold));
    assert.deepEqual(planFold.summaries,['40 GB 10 GB','6.5 GB 1.6 GB','120 GB 30 GB','18 GB 4.5 GB']);
    assert.deepEqual(planFold.clipped,[],'folded figures are whole at '+width+'px');
    assert.equal(planFold.filter,0);assert.equal(planFold.overflowX,false);
    await tp.waitForTimeout(450);
    if(width<768){
     const midAlign=await tp.evaluate(()=>{
      const d=document.querySelector('[data-testid=floating-session-drawer]').getBoundingClientRect();
      const m=document.querySelector('[data-testid=account-menu-card]').getBoundingClientRect();
      return {dLeft:d.left,dRight:d.right,dWidth:d.width,mLeft:m.left,mRight:m.right,mWidth:m.width};
     });
     assert.ok(Math.abs(midAlign.mLeft-midAlign.dLeft)<=0.5&&Math.abs(midAlign.mRight-midAlign.dRight)<=0.5,'phone account menu tapped during drawer slide-in still aligns flush with settled drawer edges: '+JSON.stringify(midAlign));
    }
    await tp.screenshot({path:path.join(out,`plans-folded-${tag}.png`)});
    await tp.getByTestId('external-quota-toggle-sim-2').click();
    const openPlan=tp.getByTestId('external-quota-card-sim-2');
    await openPlan.getByRole('progressbar').first().waitFor();
    assert.equal(await openPlan.getByTestId('external-quota-metric').count(),2);
    assert.equal(await tp.getByTestId('external-quota-card-sim-1').getByRole('progressbar').count(),0,'the others stay folded');
    const planOpen=await openPlan.evaluate(n=>({height:Math.round(n.getBoundingClientRect().height),
     clipped:[...n.querySelectorAll('div[dir=auto]')].filter(t=>t.scrollWidth>t.clientWidth+0.5).map(t=>t.innerText),
     bars:[...n.querySelectorAll('[role=progressbar]')].map(b=>Math.round(b.getBoundingClientRect().width)),card:Math.round(n.getBoundingClientRect().width)}));
    assert.ok(planOpen.height<=175,'an opened plan card stays compact: '+JSON.stringify(planOpen));
    // The plan's long title may be shortened to keep its line; the figures and meters may not.
    assert.deepEqual(planOpen.clipped.filter(text=>!text.startsWith('UK SIM')),[],'nothing but the title gives way: '+JSON.stringify(planOpen));
    assert.ok(planOpen.bars.every(w=>w===planOpen.bars[0]&&w>=planOpen.card-30),'meters run the width of the card: '+JSON.stringify(planOpen));
    assert.equal(await tp.getByTestId('external-quota-toggle-sim-2').getAttribute('aria-expanded'),'true');
    await tp.screenshot({path:path.join(out,`plans-open-${tag}.png`)});
    await plans.close();
   }
  }
  assert.deepEqual(errors,[]);
  console.log('PASS '+out);
 } finally { await browser.close(); server.close(); }
})().catch(e=>{console.error(e);process.exit(1)});
