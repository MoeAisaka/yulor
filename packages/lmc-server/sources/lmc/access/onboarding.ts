import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';

const SAFE_ID = /^[A-Za-z0-9_-]{1,191}$/;

export const OnboardingMachineActionSchema = z.enum([
    'read',
    'execute',
    'execute:agy',
    'execute:codex',
    'execute:claude',
]);

export const OnboardingMachineGrantPresetSchema = z
    .object({
        machineId: z.string().regex(SAFE_ID),
        actions: z.array(OnboardingMachineActionSchema).min(1).max(6),
    })
    .strict()
    .refine(
        (item) => item.actions.includes('read') && new Set(item.actions).size === item.actions.length,
        '共享设备预设须包含查看权限且不可重复',
    );

export const OnboardingPresetSchema = z
    .object({
        machines: z.array(OnboardingMachineGrantPresetSchema).max(50).default([]),
        extensions: z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)).max(32).default([]),
    })
    .strict()
    .refine(
        (preset) => new Set(preset.machines.map((m) => m.machineId)).size === preset.machines.length,
        '设备授权预设包含重复设备',
    )
    .refine(
        (preset) => new Set(preset.extensions).size === preset.extensions.length,
        '扩展权限预设包含重复项',
    );

export type OnboardingMachineGrantPreset = z.infer<typeof OnboardingMachineGrantPresetSchema>;
export type OnboardingPreset = z.infer<typeof OnboardingPresetSchema>;

export interface OnboardingExtensionOption {
    id: string;
    title: string;
}

export interface OnboardingExtensionHandler {
    listAvailable: (actorId: string) => OnboardingExtensionOption[];
    applyGrants: (input: {
        actorId: string;
        targetAccountId: string;
        extensionIds: string[];
    }) => Promise<void> | void;
}

interface StoredOnboardingState {
    schemaVersion: 1;
    defaultPreset: OnboardingPreset;
    invitations: Record<string, OnboardingPreset>;
}

const EMPTY_PRESET: OnboardingPreset = { machines: [], extensions: [] };

const extensionHandlers = new Set<OnboardingExtensionHandler>();

export function registerOnboardingExtension(handler: OnboardingExtensionHandler): () => void {
    extensionHandlers.add(handler);
    return () => {
        extensionHandlers.delete(handler);
    };
}

export function listAvailableOnboardingExtensions(actorId: string): OnboardingExtensionOption[] {
    const seen = new Set<string>();
    const options: OnboardingExtensionOption[] = [];
    for (const handler of extensionHandlers) {
        for (const item of handler.listAvailable(actorId)) {
            if (!item || typeof item.id !== 'string' || seen.has(item.id)) continue;
            seen.add(item.id);
            options.push({ id: item.id, title: item.title });
        }
    }
    return options;
}

export async function applyOnboardingExtensions(input: {
    actorId: string;
    targetAccountId: string;
    extensionIds: string[];
}): Promise<void> {
    if (!input.extensionIds.length) return;
    for (const handler of extensionHandlers) {
        await handler.applyGrants(input);
    }
}

export function normalizeOnboardingPreset(raw: unknown): OnboardingPreset {
    const parsed = OnboardingPresetSchema.parse(raw ?? EMPTY_PRESET);
    return {
        machines: parsed.machines.map((m) => ({
            machineId: m.machineId,
            actions: [...m.actions],
        })),
        extensions: [...parsed.extensions],
    };
}

export function isPresetEmpty(preset: OnboardingPreset | null | undefined): boolean {
    return !preset || (preset.machines.length === 0 && preset.extensions.length === 0);
}

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-onboarding.json');
}

function readState(): StoredOnboardingState {
    const filePath = storePath();
    if (!existsSync(filePath)) {
        return { schemaVersion: 1, defaultPreset: { machines: [], extensions: [] }, invitations: {} };
    }
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        const defaultPreset = OnboardingPresetSchema.safeParse(raw?.defaultPreset);
        const invitations: Record<string, OnboardingPreset> = {};
        if (raw?.invitations && typeof raw.invitations === 'object' && !Array.isArray(raw.invitations)) {
            for (const [id, entry] of Object.entries(raw.invitations)) {
                if (!SAFE_ID.test(id)) continue;
                const parsed = OnboardingPresetSchema.safeParse(entry);
                if (parsed.success) invitations[id] = parsed.data;
            }
        }
        return {
            schemaVersion: 1,
            defaultPreset: defaultPreset.success ? defaultPreset.data : { machines: [], extensions: [] },
            invitations,
        };
    } catch {
        return { schemaVersion: 1, defaultPreset: { machines: [], extensions: [] }, invitations: {} };
    }
}

function writeState(state: StoredOnboardingState): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
    } finally {
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {
                // Best-effort cleanup of temp file.
            }
        }
    }
}

export const onboardingStore = {
    getDefaultPreset(): OnboardingPreset {
        return readState().defaultPreset;
    },
    setDefaultPreset(preset: OnboardingPreset): OnboardingPreset {
        const normalized = normalizeOnboardingPreset(preset);
        const state = readState();
        state.defaultPreset = normalized;
        writeState(state);
        return normalized;
    },
    getInvitationPreset(invitationId: string): OnboardingPreset | null {
        if (!SAFE_ID.test(invitationId)) return null;
        return readState().invitations[invitationId] ?? null;
    },
    setInvitationPreset(invitationId: string, preset: OnboardingPreset): void {
        if (!SAFE_ID.test(invitationId)) return;
        const normalized = normalizeOnboardingPreset(preset);
        const state = readState();
        if (isPresetEmpty(normalized)) {
            delete state.invitations[invitationId];
        } else {
            state.invitations[invitationId] = normalized;
        }
        writeState(state);
    },
    deleteInvitationPreset(invitationId: string): void {
        if (!SAFE_ID.test(invitationId)) return;
        const state = readState();
        if (!(invitationId in state.invitations)) return;
        delete state.invitations[invitationId];
        writeState(state);
    },
    listInvitationPresets(ids: string[]): Record<string, OnboardingPreset> {
        const state = readState();
        const out: Record<string, OnboardingPreset> = {};
        for (const id of ids) {
            const found = state.invitations[id];
            if (found && !isPresetEmpty(found)) out[id] = found;
        }
        return out;
    },
};
