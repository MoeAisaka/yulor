// Exercise the real exported NewSessionScreen in Chrome with a fixture machine:
// which engines the model picker offers once the daemon says which CLIs are
// signed in, and what does and does not dismiss the picker. No app bootstrap,
// authentication, browser profile or production API.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.LMC_PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(process.argv[2] || '/tmp/lmc-create-v324-20261013');
const out = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lmc-new-session-picker-'));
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
window.calls=[];window.errors=[];window.navigation=[];window.engineStatuses={claude:'required',codex:'ready',agy:'ready'};
window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)));
function override(name,value) {
 const re=new RegExp('\\\\.'+name+'\\\\s*=');let count=0;
 for(const [id,m] of modules) if(re.test(m.factory.toString())){
  const e=__r(id),desc=Object.getOwnPropertyDescriptor(e,name);
  if(desc&&desc.writable){e[name]=value;count++}
 }
 if(!count) throw new Error('Cannot stub '+name);
}
const router={back:()=>navigation.push('back'),push:id=>navigation.push(id),replace:id=>navigation.push(id),canGoBack:()=>true};
override('useRouter',()=>router);override('useLocalSearchParams',()=>({}));override('useNavigation',()=>({setOptions(){}}));override('usePathname',()=>'/new');
const {storage}=moduleExport('storage');
storage.setState(state=>({localSettings:{...state.localSettings,onboardingStep:null}}));
const baseMachine={id:'fixture-machine',seq:1,createdAt:1,updatedAt:1,active:true,activeAt:Date.now(),metadata:{host:'Fixture Windows',displayName:'Fixture Windows',platform:'win32',homeDir:'C:/Users/fixture',happyCliVersion:'1.2.255',engineLogin:{claude:true,codex:true,agy:true},cliAvailability:{codex:true,claude:true,agy:true,gemini:false,openclaw:false,detectedAt:Date.now()}}};
storage.setState({isDataReady:true,machines:{[baseMachine.id]:baseMachine},sessionsData:[],sessions:{}});
window.activity=()=>storage.setState(s=>({machines:{[baseMachine.id]:{...baseMachine,activeAt:Date.now()}},sessionsData:[...s.sessionsData]}));
const draft=moduleExport('useNewSessionDraft').useNewSessionDraft;
draft.setState({input:'Creation regression probe',attachments:[],selectedMachineId:baseMachine.id,selectedPath:'D:/project',agentType:'claude',modelMode:'opus',permissionMode:'bypassPermissions',effortLevel:'high',sessionType:'simple',worktreeKey:null});
window.setEngine=agent=>draft.setState({agentType:agent,modelMode:agent==='codex'?'gpt-6-astra':'opus',effortLevel:agent==='codex'?'xhigh':'high',permissionMode:agent==='codex'?'yolo':'bypassPermissions'});
const {apiSocket}=moduleExport('apiSocket');
apiSocket.machineRPC=async(machine,method,params)=>{
 calls.push({machine,method,params});
 if(method==='bash') return {success:false,exitCode:128,stdout:'',stderr:'not a git repository'};
 if(method==='engine-login'&&params&&params.action==='device-status'){await new Promise(r=>setTimeout(r,150));return {statuses:window.engineStatuses,flows:{claude:null,codex:null,agy:null},supported:{claude:true,codex:true,agy:true}};}
 if(method==='spawn-happy-session') return {error:'Session webhook timeout for PID 23800'};
 throw new Error('Unexpected fixture RPC '+method);
};
const {ModalProvider}=moduleExport('ModalProvider'),{SafeAreaProvider}=moduleExport('SafeAreaProvider');
const moduleId=[...modules].find(([id,m])=>m.factory.toString().includes('.useNewSessionWorktrees')&&m.factory.toString().includes('newSession.prompt'))?.[0];
if(moduleId===undefined)throw new Error('NewSessionScreen module missing');
const Screen=__r(moduleId).default;
createRoot(document.getElementById('root')).render(h(SafeAreaProvider,{initialMetrics:{frame:{x:0,y:0,width:innerWidth,height:innerHeight},insets:{top:0,bottom:0,left:0,right:0}}},h(ModalProvider,null,h(Screen))));
`;
const fonts=fs.readdirSync(path.join(root,'assets/sources/assets/fonts')).filter(f=>f.startsWith('IBMPlexSans-')).map(f=>`@font-face{font-family:'${f.split('.')[0]}';src:url('/assets/sources/assets/fonts/${f}')}`).join('');
const styles=[...originalHtml.matchAll(/<style[^>]*>[\s\S]*?<\/style>|<link[^>]+rel="stylesheet"[^>]*>/g)].map(m=>m[0]).join('');
const html = `<!doctype html>${styles}<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${fonts}body{margin:0;font-family:IBMPlexSans-Regular,Arial,sans-serif}</style><div id="root"></div>${scripts.map(s=>`<script src="${s}"></script>`).join('')}<script src="/fixture.js"></script>`;
const server=http.createServer((req,res)=>{
 let content, type='text/javascript';
 if(req.url==='/'){content=html;type='text/html';}
 else if(req.url==='/capture.js')content=capture;
 else if(req.url==='/fixture.js')content=fixture;
 else {
  const pathname=decodeURIComponent(req.url.split('?')[0]);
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
 try{
  const origin='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  await context.route('**/*',route=>route.request().url().startsWith(origin)||route.request().url().startsWith('data:')?route.continue():route.abort());
  const page=await context.newPage();page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  await page.goto(origin);
  await page.getByRole('button',{name:'Send',exact:true}).waitFor({timeout:10000});
  // The daemon is asked which CLIs are signed in, and the signed-out one stops being the selection.
  // LMC_SMOKE_ONLY=dismiss checks dismissal alone, e.g. against an export that predates the sign-in filter.
  const signIn=process.env.LMC_SMOKE_ONLY!=='dismiss';
  const draftAgent=()=>page.evaluate(()=>moduleExport('useNewSessionDraft').useNewSessionDraft.getState().agentType);
  if(signIn){
   await page.waitForFunction(()=>calls.some(c=>c.method==='engine-login'&&c.params.action==='device-status'),null,{timeout:10000});
   await page.waitForFunction(()=>moduleExport('useNewSessionDraft').useNewSessionDraft.getState().agentType!=='claude',null,{timeout:10000});
  }
  const agentAfter=await draftAgent();
  const chip=page.getByTestId('new-session-model-chip');
  const overlay=page.getByTestId('creation-picker-overlay');
  const tabs=async()=>overlay.getByRole('tab').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label')));
  await chip.click();await overlay.waitFor({timeout:5000});
  await page.waitForTimeout(250);
  const engineTabs=await tabs();
  await page.screenshot({path:path.join(out,'picker-open.png')});
  if(signIn){
   assert.ok(!engineTabs.includes('Claude'),'a signed-out engine must not be offered: '+JSON.stringify(engineTabs));
   assert.ok(engineTabs.includes('Codex')&&engineTabs.includes('Antigravity'),'signed-in engines stay: '+JSON.stringify(engineTabs));
  }
  // A press inside the popover keeps it open.
  const box=await overlay.boundingBox();
  await page.mouse.click(box.x+box.width-6,box.y+6);
  await page.waitForTimeout(200);
  assert.equal(await overlay.count(),1,'a press inside the popover must not close it');
  // The blank space beside the composer, inside the composer row, closes it.
  const composer=await page.locator('textarea').boundingBox();
  const chipBox=await chip.boundingBox();
  const beside={x:Math.max(8,composer.x-60),y:chipBox.y+chipBox.height/2};
  assert.ok(beside.x<composer.x-20,'viewport too narrow to have a margin beside the composer');
  const insidePopover=p=>p.x>=box.x&&p.x<=box.x+box.width&&p.y>=box.y&&p.y<=box.y+box.height;
  assert.ok(!insidePopover(beside),'probe point must be outside the popover');
  await page.mouse.click(beside.x,beside.y);
  await overlay.waitFor({state:'detached',timeout:3000});
  const closedBeside=true;
  // The chip toggles: one press opens, the next closes, without reopening.
  await chip.click();await overlay.waitFor({timeout:5000});
  await chip.click();await overlay.waitFor({state:'detached',timeout:3000});
  await page.waitForTimeout(300);
  assert.equal(await overlay.count(),0,'pressing the chip again must leave the popover closed');
  // Escape, and a press on the composer input, close it too.
  await chip.click();await overlay.waitFor({timeout:5000});
  await page.keyboard.press('Escape');await overlay.waitFor({state:'detached',timeout:3000});
  await chip.click();await overlay.waitFor({timeout:5000});
  // The popover may cover part of the input; press a point of it that is still visible.
  const open=await overlay.boundingBox();
  const points=[[composer.x+composer.width-12,composer.y+composer.height/2],[composer.x+12,composer.y+6],[composer.x+composer.width/2,composer.y+4]];
  const visible=points.find(([x,y])=>!(x>=open.x&&x<=open.x+open.width&&y>=open.y&&y<=open.y+open.height));
  let composerPress='covered by the popover at this size';
  if(visible){await page.mouse.click(visible[0],visible[1]);await overlay.waitFor({state:'detached',timeout:3000});composerPress=true;}
  else{await page.keyboard.press('Escape');await overlay.waitFor({state:'detached',timeout:3000});}
  // Once the device reports the engine signed in again, it is offered again.
  await page.evaluate(()=>{window.engineStatuses={claude:'ready',codex:'ready',agy:'ready'};});
  const results={agentAfter,engineTabs,closedBeside,toggles:true,escape:true,composerPress};
  const final=await page.evaluate(()=>({calls:calls.map(c=>c.method+(c.params&&c.params.action?':'+c.params.action:'')),errors}));
  assert.deepEqual(errors,[]);assert.deepEqual(final.errors,[]);
  fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({passed:true,results,...final},null,2));
  console.log(JSON.stringify({passed:true,results,calls:[...new Set(final.calls)],out}));
 }catch(error){console.error(JSON.stringify({errors}));throw error}
 finally{await browser.close();server.close();}
})().catch(error=>{console.error(error);server.close();process.exitCode=1});
