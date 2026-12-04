import * as React from 'react';
import { AppState } from 'react-native';
import { deviceEngineLoginRequest, engineLoginRequest } from '@/sync/engineLogin';
import {
    loginIsTerminal,
    type EngineLoginError,
    type EngineLoginReply,
    type EngineLoginSnapshot,
    type LoginEngine,
} from 'lmc-wire';

type EngineLoginTarget =
    | { kind: 'session'; sessionId: string }
    | { kind: 'device'; machineId: string; engine: LoginEngine };

function useEngineLoginCore(target: EngineLoginTarget, enabled = true) {
    const targetKey = target.kind === 'session' ? `s:${target.sessionId}` : `d:${target.machineId}:${target.engine}`;
    const [flow, setFlow] = React.useState<EngineLoginSnapshot | null>(null);
    const [error, setError] = React.useState<EngineLoginError>();
    const [busy, setBusy] = React.useState(false);
    const sequence = React.useRef(0);
    const mounted = React.useRef(true);
    const actionPending = React.useRef(0);
    const statusPending = React.useRef(0);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; sequence.current++; }; }, []);
    React.useEffect(() => {
        sequence.current++; actionPending.current = 0; statusPending.current = 0;
        setFlow(null); setError(undefined); setBusy(false);
    }, [targetKey]);
    const request = React.useCallback(async (action: 'status' | 'start' | 'check' | 'auto' | 'submit' | 'cancel', extra?: { id?: string; code?: string }) => {
        if (actionPending.current || (action === 'status' && statusPending.current)) return;
        const seq = ++sequence.current;
        if (action !== 'status') { actionPending.current = seq; setBusy(true); }
        else statusPending.current = seq;
        try {
            let reply: EngineLoginReply;
            if (target.kind === 'session') {
                reply = await engineLoginRequest(target.sessionId, action, extra);
            } else {
                const deviceAction = action === 'auto' ? 'check' : action;
                reply = await deviceEngineLoginRequest(target.machineId, target.engine, deviceAction, extra);
            }
            if (!mounted.current || seq !== sequence.current) return;
            if (reply.flow) setFlow(reply.flow);
            else if (!reply.error) setFlow(null);
            setError(previous => action === 'status' && !reply.flow && !reply.error ? 'stale' : action === 'status' && !reply.error && previous !== 'offline' ? previous : reply.error);
        } finally {
            if (statusPending.current === seq) statusPending.current = 0;
            if (actionPending.current === seq) { actionPending.current = 0; if (mounted.current) setBusy(false); }
        }
    }, [targetKey, target.kind === 'session' ? target.sessionId : target.machineId, target.kind === 'device' ? target.engine : '']);
    const polling = enabled || (!!flow && !loginIsTerminal(flow.state));
    React.useEffect(() => {
        if (!polling) return;
        const poll = () => { if (AppState.currentState !== 'background' && AppState.currentState !== 'inactive') void request('status'); };
        poll();
        const timer = setInterval(poll, 2500);
        const subscription = AppState.addEventListener('change', state => { if (state === 'active') poll(); });
        return () => { clearInterval(timer); subscription.remove(); };
    }, [polling, request]);
    return { flow, error, busy, request };
}

export function useEngineLogin(sessionId: string, enabled = true) {
    return useEngineLoginCore({ kind: 'session', sessionId }, enabled);
}

export function useDeviceEngineLogin(machineId: string, engine: LoginEngine, enabled = true) {
    return useEngineLoginCore({ kind: 'device', machineId, engine }, enabled);
}
