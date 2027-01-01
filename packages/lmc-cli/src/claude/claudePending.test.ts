import { decideQueryBoundary } from './utils/queryBoundary';
import { it, expect } from 'vitest';
import fs from 'node:fs';
import ts from 'typescript';
it('prepares carried attachments and detects the next model switch', async () => {
const path=new URL('./claudeRemoteLauncher.ts', import.meta.url);
const sf=ts.createSourceFile(path.pathname,fs.readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true);let arrow = '';
function visit(n: ts.Node){if(ts.isPropertyAssignment(n)&&n.name.getText(sf)==='nextMessage')arrow=n.initializer.getText(sf);ts.forEachChild(n,visit);}visit(sf);expect(arrow).toBeTruthy();
const body=ts.transpileModule(`let exitReason=null,pending=null,safeIdle=true,lastTurnWasRoutine=false,modeHash='old',mode=null;const doneNotifier={cancel() {}};const controller=new AbortController();const next=${arrow};return {next,restart:()=>{modeHash=null;mode=null;}}`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
let saves=0;const batches=[{message:'inspect attached image',hash:'new-model',mode:{model:'new-model'},attachments:[{name:'example.png',data:new Uint8Array([1]),mimeType:'image/png'}]}, {message:'switch back',hash:'old',mode:{model:'old'}}];
const session={queue:{waitForMessagesAndGetAsString:async()=>batches.shift()},getRefreshSettings:()=>({}),getNativeMode:()=>({fastMode:false}),client:{sessionId:'audit'},path:'/tmp'};
const factory=new Function('session','permissionHandler','logger','saveAttachmentsToInbox','formatInboxNote','detectClaudeImageMime','decideQueryBoundary','backgroundTasks',body);
const run=factory(session,{handleModeChange:async()=>{}},{debug:()=>{}},async()=>{saves++;return []},()=>'',()=> 'image/png',decideQueryBoundary,new Map());
expect(await run.next()).toBeNull();
run.restart();
const initial = await run.next();
expect(saves).toBe(1);
expect(initial.message[0].type).toBe('image');
expect(await run.next()).toBeNull();
run.restart();
expect((await run.next()).mode.model).toBe('old');

// A background task keeps Claude alive: a batch in another mode goes into the
// running query instead of waiting on a query end that never comes.
const busy=[{message:'report from worker',hash:'new-model',mode:{model:'new-model'}}];
const busySession={...session,queue:{waitForMessagesAndGetAsString:async()=>busy.shift()}};
const runBusy=factory(busySession,{handleModeChange:async()=>{}},{debug:()=>{}},async()=>[],()=>'',()=> 'image/png',decideQueryBoundary,new Map([['task',{}]]));
expect((await runBusy.next())?.message).toBe('report from worker');

// Oversized images (>7 MiB raw) must still land in the inbox without inlining a base64 image block
// that would exceed Anthropic Vision's 10 MB base64 limit and poison the conversation.
let largeSaves = 0;
const largeBatches = [{
    message: 'inspect large photo',
    hash: 'old',
    mode: { model: 'old' },
    attachments: [{ name: 'huge.png', data: new Uint8Array(8 * 1024 * 1024), mimeType: 'image/png' }],
}];
const largeSession = { ...session, queue: { waitForMessagesAndGetAsString: async () => largeBatches.shift() } };
const runLarge = factory(largeSession, { handleModeChange: async () => {} }, { debug: () => {} }, async () => { largeSaves++; return ['/tmp/huge.png']; }, () => '\n[saved:/tmp/huge.png]', () => 'image/png', decideQueryBoundary, new Map());
const largeResult = await runLarge.next();
expect(largeSaves).toBe(1);
expect(largeResult.message).toHaveLength(1);
expect(largeResult.message[0].type).toBe('text');
expect(largeResult.message[0].text).toContain('/tmp/huge.png');
});
