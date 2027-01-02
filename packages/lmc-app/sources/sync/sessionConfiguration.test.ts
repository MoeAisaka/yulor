import { beforeEach, expect, it, vi } from 'vitest';
const { rpc, machineRpc, req, resume, resolveMode, sendMessage, refreshSessions, setModes, getSessionReconnectKey, metadata, session, sessionMessages } = vi.hoisted(() => {
    const metadata: Record<string, any> = {flavor:'codex', sessionCapabilities: undefined as undefined | {refresh:boolean;authentication:boolean;runtimeConfiguration:boolean}, sessionConfiguration:true, sessionConfigState:'applied', sessionConfigUpdatedAt:Date.now(), machineId:'m'};
    return {
        rpc: vi.fn(), machineRpc: vi.fn(), req: vi.fn(), resume: vi.fn(), resolveMode: vi.fn(), sendMessage: vi.fn(), refreshSessions: vi.fn(() => Promise.resolve()), setModes: vi.fn(), getSessionReconnectKey: vi.fn(() => null as any), metadata,
        sessionMessages: {s:{messages:[] as any[]}},
        session: {id:'s', active:true, thinking:false, metadata},
    };
});
// Mocked because the real module pulls in react-native, which vitest cannot parse.
vi.mock('./sync', () => ({sync:{sendMessage,refreshSessions,encryption:{getSessionReconnectKey}}}));
vi.mock('./storage', () => ({storage:{getState:()=>({sessions:{s:session},machines:{},settings:{},sessionMessages})}}));
vi.mock('./apiSocket', () => ({apiSocket:{sessionRPC:rpc,machineRPC:machineRpc,request:req}}));
vi.mock('./ops', () => ({machineResumeSession:resume,sessionSetAgentModes:setModes}));
vi.mock('./messageMeta', () => ({resolveMessageModeMeta:resolveMode}));
vi.mock('@/text', () => ({t:(key:string)=>key,getCurrentLanguage:()=>'zh-Hans',isChineseLanguage:()=>true}));
import { applyPendingEngineModel, clearPendingEngineModel, dismissFailedSessionSwitch, formatSessionRefreshNotice, peekPendingEngineModel, refreshSessionCli, retrySessionRefresh, sessionRefreshNoticeTone, switchSessionEngine } from './sessionConfiguration';
beforeEach(()=>{
    rpc.mockReset();machineRpc.mockReset();req.mockReset();resume.mockReset();resolveMode.mockReset();sendMessage.mockReset().mockResolvedValue('sent');refreshSessions.mockClear();setModes.mockReset();getSessionReconnectKey.mockReset();getSessionReconnectKey.mockReturnValue(null);
    session.active=true;session.thinking=false;
    metadata.flavor='codex';metadata.sessionCapabilities=undefined;delete metadata.sharedDevice;
    metadata.sessionConfigState='applied';metadata.sessionConfigUpdatedAt=Date.now();
    (metadata as any).permissionMode=undefined;delete (metadata as any).modelCatalogs;sessionMessages.s.messages=[];
    resolveMode.mockReturnValue({model:'gpt-test',permissionMode:'auto'});
});
it('does not submit another refresh while the first RPC is pending', async()=>{
    let complete!: (value: unknown)=>void;
    rpc.mockImplementation(()=>new Promise(resolve=>{complete=resolve;}));
    const first=refreshSessionCli('s');
    await refreshSessionCli('s');
    expect(rpc).toHaveBeenCalledTimes(1);
    complete({status:'queued'});await first;
});
it('blocks duplicates across refresh stages and permits retry after failure', async()=>{
    for(const state of ['queued','refreshing','verifying']){
        metadata.sessionConfigState=state;
        await refreshSessionCli('s');
    }
    expect(rpc).not.toHaveBeenCalled();
    metadata.sessionConfigState='error';rpc.mockResolvedValue({status:'queued'});
    await refreshSessionCli('s');
    expect(rpc).toHaveBeenCalledTimes(1);
});
it('permits retry after a restart has exceeded its recovery deadline', async()=>{
    metadata.sessionConfigState='refreshing';
    metadata.sessionConfigUpdatedAt=Date.now()-91_000;
    rpc.mockResolvedValue({status:'queued'});
    await refreshSessionCli('s');
    expect(rpc).toHaveBeenCalledTimes(1);
});
it('resumes the same inactive Happy session when a refresh handoff stalls', async()=>{
    session.active=false;
    metadata.sessionConfigState='refreshing';
    metadata.sessionConfigUpdatedAt=Date.now()-91_000;
    resume.mockResolvedValue({type:'success',sessionId:'s'});

    await expect(retrySessionRefresh('s')).resolves.toEqual({type:'success',sessionId:'s'});
    expect(resume).toHaveBeenCalledWith({machineId:'m',sessionId:'s',model:'gpt-test',permissionMode:'auto'});
});
it('releases the submission lock after a transport failure', async()=>{
    rpc.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({status:'queued'});
    await expect(refreshSessionCli('s')).rejects.toThrow('offline');
    await expect(refreshSessionCli('s')).resolves.toEqual({status:'queued'});
});

it('asks for a relaunch and nothing else, on either engine', async()=>{
    metadata.flavor='claude';
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:false};
    rpc.mockResolvedValue({status:'queued'});
    await refreshSessionCli('s');
    expect(rpc).toHaveBeenCalledWith('s','configure-session',{refreshCli:true});
    metadata.flavor='codex';
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    metadata.sessionConfigState='applied';metadata.sessionConfigUpdatedAt=Date.now();
    rpc.mockClear();
    await refreshSessionCli('s');
    expect(rpc).toHaveBeenCalledWith('s','configure-session',{refreshCli:true});
});
it('refreshes a session whose migrated metadata still carries invalid Codex-only settings',async()=>{
 metadata.flavor='claude';metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:false};
 (metadata as any).codexServiceTier='unsupported';rpc.mockResolvedValue({status:'queued'});
 try{await expect(refreshSessionCli('s')).resolves.toEqual({status:'queued'});}
 finally{delete (metadata as any).codexServiceTier;}
});

it('asks the engine before requesting the switch, so an idle session cannot exit first', async()=>{
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    sessionMessages.s.messages=[{kind:'user-text',id:'u1',localId:null,createdAt:1,text:'Fix the grouping'}];
    rpc.mockResolvedValue({status:'queued'});
    await switchSessionEngine('s','claude');
    // An idle runner reaches its boundary the moment the switch lands. The
    // question has to be in its queue by then, or it is replayed to the engine
    // that has already taken over — which has nothing to hand over.
    expect(sendMessage.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[0]);
    expect(sendMessage.mock.calls[0][2]).toMatchObject({source:'engine_switch',awaitDelivery:true});
    const request=rpc.mock.calls[0][2] as any;
    expect(request.engine).toBe('claude');
    // The fallback still rides the switch itself: it has to be in place before
    // the engine is given a chance to refuse, crash, or say nothing.
    expect(request.fallbackBriefing).toContain('Fix the grouping');
});

it('asks the engine being left for its own handoff once the switch is queued', async()=>{
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    rpc.mockResolvedValue({status:'queued'});
    await switchSessionEngine('s','claude');
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][1]).toContain('submit_handoff');
    expect(sendMessage.mock.calls[0][2]).toMatchObject({source:'engine_switch'});
});

it('surfaces a refused switch, having already asked — the cost of asking first', async()=>{
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    rpc.mockResolvedValue({status:'rejected'});
    await expect(switchSessionEngine('s','claude')).rejects.toThrow();
    // The question is out by then and the engine will answer it. submit_handoff
    // refuses when nothing is pending and says why, which is the trade for not
    // losing the handoff on every idle switch.
    expect(sendMessage).toHaveBeenCalledTimes(1);
});

it('maps the permission mode into the target engine’s vocabulary', async()=>{
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    (metadata as any).permissionMode='read-only';
    rpc.mockResolvedValue({status:'queued'});
    await switchSessionEngine('s','claude');
    expect((rpc.mock.calls[0][2] as any).permissionMode).toBe('plan');
});

it('does nothing when asked to switch to the engine already running', async()=>{
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    await expect(switchSessionEngine('s','codex')).resolves.toEqual({status:'queued'});
    expect(rpc).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
});

it('refuses a session too old to refresh, rather than stranding it mid-switch', async()=>{
    metadata.sessionCapabilities={refresh:false,authentication:false,runtimeConfiguration:false};
    await expect(switchSessionEngine('s','claude')).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
});

it('keeps the chosen model off the engine being left, whose turn is still running', async()=>{
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    rpc.mockResolvedValue({status:'queued'});
    await switchSessionEngine('s','claude','claude-opus-5');
    // The handoff request goes out on this session's own model; a Claude model
    // reaching the running Codex would fail the one turn that must not.
    expect(setModes).not.toHaveBeenCalled();
    applyPendingEngineModel('s','codex');
    expect(setModes).not.toHaveBeenCalled();
});

it('applies it the moment the session is on the engine it was chosen for', async()=>{
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    rpc.mockResolvedValue({status:'queued'});
    await switchSessionEngine('s','claude','claude-opus-5');
    applyPendingEngineModel('s','claude');
    expect(setModes).toHaveBeenCalledWith('s',{modelMode:'claude-opus-5',effortLevel:null});
    setModes.mockClear();
    // Once applied it is spent: a later relaunch must not re-apply it over a
    // model the user has since chosen.
    applyPendingEngineModel('s','claude');
    expect(setModes).not.toHaveBeenCalled();
});

// The in-memory copy above only lands while the app that asked stays open.
// Switching several sessions and reloading, or picking on one device and
// reading on another, left each one on the new engine's default.
it('sends the chosen model with the switch so the runner launches on it', async()=>{
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    rpc.mockResolvedValue({status:'queued'});
    await switchSessionEngine('s','claude','claude-opus-5-5[1m]');
    expect(rpc.mock.calls[0][2]).toMatchObject({engine:'claude',model:'claude-opus-5-5[1m]'});
    // The in-memory copy stays as the fallback for runners that drop the field.
    applyPendingEngineModel('s','claude');
    expect(setModes).toHaveBeenCalledWith('s',{modelMode:'claude-opus-5-5[1m]',effortLevel:null});
});

it('leaves the model alone when the switch named none', async()=>{
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    rpc.mockResolvedValue({status:'queued'});
    await switchSessionEngine('s','claude');
    expect(rpc.mock.calls[0][2]).not.toHaveProperty('model');
    applyPendingEngineModel('s','claude');
    expect(setModes).not.toHaveBeenCalled();
});

// The direction the reported defect took. Every case above leaves Codex for
// Claude, so claude→codex had no coverage at all.
it('carries a chosen codex model onto a session leaving claude', async()=>{
    metadata.flavor='claude';
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    rpc.mockResolvedValue({status:'queued'});
    await switchSessionEngine('s','codex','gpt-6-astra');
    expect(setModes).not.toHaveBeenCalled();
    applyPendingEngineModel('s','claude');
    expect(setModes).not.toHaveBeenCalled();
    applyPendingEngineModel('s','codex');
    expect(setModes).toHaveBeenCalledWith('s',{modelMode:'gpt-6-astra',effortLevel:null});
});

it('switches to Antigravity Gemini 4 on its medium native variant even when an older catalog recorded high first', async()=>{
    (metadata as any).sessionCapabilities={refresh:true,engineHandoff:true,authentication:true,runtimeConfiguration:true};
    (metadata as any).modelCatalogs={agy:{runtimeVersion:'1.4.8',capturedAt:1,models:[{
        id:'gemini-4-argon',name:'Gemini 4 Argon',efforts:['high','medium','low'],defaultEffort:'high',
        effortModels:{medium:'gemini-4-argon-medium',high:'gemini-4-argon-high',low:'gemini-4-argon-low'},
        aliases:['gemini-4-argon-high','gemini-4-argon-medium','gemini-4-argon-low'],
    }]}};
    rpc.mockResolvedValue({status:'queued'});
    await switchSessionEngine('s','agy','gemini-4-argon');
    expect(rpc.mock.calls[0][2]).toMatchObject({engine:'agy',model:'gemini-4-argon-medium'});
});

it('routes shared-device refresh to server runtime refresh and blocks while thinking', async()=>{
    metadata.sharedDevice={deviceId:'d1',ownerAccountId:'owner1'};
    session.thinking=true;
    await expect(refreshSessionCli('s')).rejects.toThrow('当前回合仍在执行中');
    expect(req).not.toHaveBeenCalled();

    session.thinking=false;
    req.mockResolvedValue({ok:true,json:async()=>({status:'refreshing'})});
    await expect(refreshSessionCli('s')).resolves.toEqual({status:'refreshing'});
    expect(req).toHaveBeenCalledWith('/v1/lmc/runtime/s/refresh',expect.objectContaining({method:'POST'}));
    expect(rpc).not.toHaveBeenCalled();
    expect(refreshSessions).toHaveBeenCalledTimes(1);
});

it('surfaces RPC error text and accepts refreshing status on direct sessions', async()=>{
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    rpc.mockResolvedValueOnce({status:'rejected',error:'session busy'});
    await expect(refreshSessionCli('s')).rejects.toThrow('session busy');

    rpc.mockResolvedValueOnce({status:'refreshing'});
    await expect(refreshSessionCli('s')).resolves.toEqual({status:'refreshing'});
});

it('best-effort rehydrates owner session identity on daemon before sending configure-session', async()=>{
    metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:true};
    getSessionReconnectKey.mockReturnValue({encryptionKey:'a2V5',encryptionVariant:'dataKey'});
    machineRpc.mockResolvedValueOnce({ok:true,hostPid:9276});
    rpc.mockResolvedValueOnce({status:'queued'});

    await expect(refreshSessionCli('s')).resolves.toEqual({status:'queued'});
    expect(machineRpc).toHaveBeenCalledWith('m', 'rehydrate-session-identity', expect.objectContaining({
        sessionId: 's',
        encryptionKey: 'a2V5',
        encryptionVariant: 'dataKey',
    }));
    expect(machineRpc.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[0]);
});

it('words the refresh notice by what actually happens, and never claims "queued" for an idle session', () => {
    const applied = formatSessionRefreshNotice('applied');
    expect(formatSessionRefreshNotice('refreshed')).toBe(applied);
    expect(applied).toBe('会话配置已刷新');
    const refreshing = formatSessionRefreshNotice('refreshing');
    expect(refreshing).toMatch(/^正在刷新/);
    // Idle session: the queued status is really an immediate relaunch.
    expect(formatSessionRefreshNotice('queued', { isBusy: false })).toBe(refreshing);
    // Busy (or unknown) session: it waits for the turn to end.
    const queued = formatSessionRefreshNotice('queued', { isBusy: true });
    expect(queued).toMatch(/^当前回合结束后/);
    expect(formatSessionRefreshNotice('queued')).toBe(queued);
    expect(formatSessionRefreshNotice(undefined)).toBe(queued);
    expect(sessionRefreshNoticeTone('applied')).toBe('success');
    expect(sessionRefreshNoticeTone('queued')).toBe('info');
});

it('routes shared-device engine switch to server runtime switch-engine and blocks while thinking', async()=>{
    metadata.flavor='agy';
    metadata.sharedDevice=true;
    metadata.permissionMode='yolo';
    session.thinking=true;
    await expect(switchSessionEngine('s','claude','claude-opus-5-5')).rejects.toThrow('当前回合仍在执行中');
    expect(req).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();

    session.thinking=false;
    req.mockResolvedValueOnce({ok:true,json:async()=>({status:'refreshing'})});
    await expect(switchSessionEngine('s','claude','claude-opus-5-5','yolo')).resolves.toEqual({status:'refreshing'});
    expect(req).toHaveBeenCalledWith('/v1/lmc/runtime/s/switch-engine',expect.objectContaining({
        method:'POST',
        body:expect.any(String),
    }));
    const payload = JSON.parse(req.mock.calls[0][1].body);
    expect(payload).toMatchObject({
        engine:'claude',
        model:'claude-opus-5-5',
        permissionMode:'bypassPermissions',
    });
    expect(typeof payload.fallbackBriefing).toBe('string');
    expect(rpc).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(refreshSessions).toHaveBeenCalledTimes(1);
});

it('surfaces server error when shared-device engine switch is rejected', async()=>{
    metadata.flavor='agy';
    metadata.sharedDevice=true;
    req.mockResolvedValueOnce({
        ok:false,
        json:async()=>({error:'你没有在此设备上使用该 CLI 引擎的权限',code:'engine_forbidden'}),
    });
    await expect(switchSessionEngine('s','claude','claude-opus-5-5')).rejects.toThrow('你没有在此设备上使用该 CLI 引擎的权限');
});

it('carries the auto-reload request on both routes, and nothing extra on a refresh by hand', async()=>{
    metadata.flavor='claude';metadata.sessionCapabilities={refresh:true,authentication:true,runtimeConfiguration:false};
    rpc.mockResolvedValue({status:'skipped',reason:'preflight_failed',failedMcpIds:['fetch',1,'']});
    await expect(refreshSessionCli('s',undefined,{autoReload:true,expectedMcpRevision:'m2'})).resolves.toEqual({status:'skipped',reason:'preflight_failed',failedMcpIds:['fetch']});
    expect(rpc).toHaveBeenCalledWith('s','configure-session',{refreshCli:true,autoReload:true,expectedMcpRevision:'m2'});

    metadata.sharedDevice=true;
    req.mockResolvedValue({ok:true,json:async()=>({status:'skipped',reason:'local_mode'})});
    await expect(refreshSessionCli('s',undefined,{autoReload:true,expectedMcpRevision:'m2'})).resolves.toEqual({status:'skipped',reason:'local_mode'});
    expect(JSON.parse(req.mock.calls[0][1].body)).toEqual({autoReload:true,expectedMcpRevision:'m2'});
    await refreshSessionCli('s');
    expect(req.mock.calls[1][1].body).toBeUndefined();
});

it('never claims a skipped refresh is queued', ()=>{
    expect(formatSessionRefreshNotice('skipped')).not.toContain('自动应用');
    expect(sessionRefreshNoticeTone('skipped')).toBe('info');
});

it('clears pending engine model and best-effort notifies online runner when abandoning a failed switch', async () => {
    metadata.flavor = 'agy';
    (metadata as any).sessionCapabilities = { refresh: true, engineHandoff: true, authentication: true, runtimeConfiguration: false, cancelRefresh: true };
    rpc.mockResolvedValueOnce({ status: 'queued' });
    await switchSessionEngine('s', 'codex', 'gpt-6-luna');
    expect(peekPendingEngineModel('s')).toEqual({ engine: 'codex', modelKey: 'gpt-6-luna' });

    clearPendingEngineModel('s');
    expect(peekPendingEngineModel('s')).toBeNull();

    // Online error session clears stale error state via cancel-session-refresh({ clearError: true, target }).
    metadata.sessionConfigState = 'error';
    rpc.mockReset();
    rpc.mockResolvedValueOnce({ status: 'cancelled' });
    await expect(dismissFailedSessionSwitch('s', { target: 'codex', emitCancelledEvent: true })).resolves.toBe('cancelled');
    expect(rpc).toHaveBeenCalledWith('s', 'cancel-session-refresh', { clearError: true, target: 'codex' });

    // Offline or non-error sessions skip RPC cleanly.
    rpc.mockReset();
    session.active = false;
    await expect(dismissFailedSessionSwitch('s', { target: 'codex', emitCancelledEvent: true })).resolves.toBe('skipped');
    expect(rpc).not.toHaveBeenCalled();

    session.active = true;
    metadata.sessionConfigState = 'applied';
    await expect(dismissFailedSessionSwitch('s', { target: 'codex', emitCancelledEvent: true })).resolves.toBe('skipped');
    expect(rpc).not.toHaveBeenCalled();

    // Transport failure degrades silently without throwing.
    metadata.sessionConfigState = 'error';
    rpc.mockRejectedValueOnce(new Error('offline'));
    await expect(dismissFailedSessionSwitch('s', { target: 'codex', emitCancelledEvent: true })).resolves.toBe('skipped');
});

it.each(['rejected', 'cancelled', 'queued'])('keeps the current engine if the handoff request is %s', async outcome => {
    metadata.sessionCapabilities = { refresh: true, authentication: true, runtimeConfiguration: true };
    sendMessage.mockResolvedValueOnce(outcome);
    await expect(switchSessionEngine('s', 'claude')).rejects.toThrow();
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(rpc).not.toHaveBeenCalled();
});
