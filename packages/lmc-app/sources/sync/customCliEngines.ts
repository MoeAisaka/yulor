import { apiSocket } from './apiSocket';

export interface CustomCliEnginePreset {
    id: string;
    name: string;
    command: string;
    args: string[];
    description: string;
    docsUrl: string;
    installed: boolean;
    resolvedPath?: string;
}

export interface CustomCliEngineItem {
    id: string;
    name: string;
    command: string;
    args: string[];
    envKeys: string[];
    description?: string;
    enabled: boolean;
    installed: boolean;
    resolvedPath?: string;
    updatedAt: number;
}

export async function fetchMachineCustomCliEngines(machineId: string): Promise<{
    ok: boolean;
    engines: CustomCliEngineItem[];
    presets: CustomCliEnginePreset[];
    error?: string;
}> {
    try {
        const res = await apiSocket.machineRPC<{
            ok?: boolean;
            engines?: CustomCliEngineItem[];
            presets?: CustomCliEnginePreset[];
            error?: string;
        }, Record<string, never>>(machineId, 'custom-engines-list', {});
        return {
            ok: Boolean(res?.ok),
            engines: Array.isArray(res?.engines) ? res.engines : [],
            presets: Array.isArray(res?.presets) ? res.presets : [],
            error: res?.error,
        };
    } catch (error) {
        return {
            ok: false,
            engines: [],
            presets: [],
            error: error instanceof Error ? error.message : String(error),
        };
    }
}

export async function saveMachineCustomCliEngine(
    machineId: string,
    input: {
        id: string;
        name: string;
        command: string;
        args?: string[];
        description?: string;
        enabled?: boolean;
    },
): Promise<{ ok: boolean; engine?: CustomCliEngineItem; error?: string }> {
    try {
        return await apiSocket.machineRPC(machineId, 'custom-engines-save', input);
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function deleteMachineCustomCliEngine(
    machineId: string,
    id: string,
): Promise<{ ok: boolean; error?: string }> {
    try {
        return await apiSocket.machineRPC(machineId, 'custom-engines-delete', { id });
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}
