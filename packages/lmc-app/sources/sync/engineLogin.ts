import { apiSocket } from './apiSocket';
import { storage } from './storage';
import type {
    DeviceEngineLoginStatusReply,
    EngineLoginError,
    EngineLoginReply,
    LoginEngine,
} from 'lmc-wire';
import { t, type TranslationKey } from '@/text';

export function engineLoginError(error: EngineLoginError): string {
    const suffix = error[0].toUpperCase() + error.slice(1);
    return t(`localFeatures.loginError${suffix}` as TranslationKey) as string;
}

export function engineDisplayName(engine: LoginEngine): string {
    if (engine === 'agy') return 'Antigravity';
    if (engine === 'codex') return 'Codex';
    return 'Claude Code';
}

export async function engineLoginRequest(
    sessionId: string,
    action: 'status' | 'start' | 'check' | 'auto' | 'submit' | 'cancel',
    extra?: { id?: string; code?: string },
): Promise<EngineLoginReply> {
    const session = storage.getState().sessions[sessionId];
    const flavor = session?.metadata?.flavor;
    if (flavor !== 'claude' && flavor !== 'codex' && flavor !== 'agy') return { flow: null, error: 'unsupported' };
    const machineId = session?.metadata?.machineId;
    const machine = machineId ? storage.getState().machines[machineId] : undefined;
    const engine: LoginEngine = flavor;
    if (!machineId || !machine?.active) return { flow: null, error: 'offline' };
    if (!session?.metadata?.sessionCapabilities?.authenticationRecovery || !machine.metadata?.engineLogin?.[engine]) return { flow: null, error: 'upgrade' };
    try {
        return await apiSocket.machineRPC<EngineLoginReply, unknown>(machineId, 'engine-login', { engine, action, sessionId, ...extra });
    } catch { return { flow: null, error: 'offline' }; }
}

export async function deviceEngineLoginRequest(
    machineId: string,
    engine: LoginEngine,
    action: 'status' | 'start' | 'check' | 'submit' | 'cancel',
    extra?: { id?: string; code?: string },
): Promise<EngineLoginReply> {
    const machine = storage.getState().machines[machineId];
    if (!machineId || !machine?.active) return { flow: null, error: 'offline' };
    if (engine === 'agy' && machine.metadata?.engineLogin?.agy === undefined) return { flow: null, error: 'upgrade' };
    if (!machine.metadata?.engineLogin?.[engine]) return { flow: null, error: engine === 'agy' ? 'unsupported' : 'upgrade' };
    try {
        return await apiSocket.machineRPC<EngineLoginReply, unknown>(machineId, 'engine-login', { engine, action, ...extra });
    } catch { return { flow: null, error: 'offline' }; }
}

export async function deviceEngineLoginStatus(
    machineId: string,
): Promise<{ ok: true; data: DeviceEngineLoginStatusReply } | { ok: false; error: EngineLoginError }> {
    const machine = storage.getState().machines[machineId];
    if (!machineId || !machine?.active) return { ok: false, error: 'offline' };
    if (!machine.metadata?.engineLogin) return { ok: false, error: 'upgrade' };
    try {
        const reply = await apiSocket.machineRPC<DeviceEngineLoginStatusReply | EngineLoginReply, unknown>(
            machineId,
            'engine-login',
            { action: 'device-status' },
        );
        if (reply && typeof reply === 'object' && 'statuses' in reply && reply.statuses) {
            return { ok: true, data: reply };
        }
        return { ok: false, error: 'upgrade' };
    } catch {
        return { ok: false, error: 'offline' };
    }
}

// One automatic attempt per observed failure per client. No message is resent.
const attempted = new Map<string, number>();
export function shouldAutoRecover(sessionId: string, checkedAt: number): boolean {
    if ((attempted.get(sessionId) ?? 0) >= checkedAt) return false;
    if (attempted.size > 512) attempted.delete(attempted.keys().next().value!);
    attempted.set(sessionId, checkedAt);
    return true;
}
