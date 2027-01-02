import { createHash } from 'node:crypto';
import type { MarketplaceRuntimeBundle } from '../marketplace/types';
import { memoryBackend, type Backend } from './config';

export function selectMemoryBackend(bundle: MarketplaceRuntimeBundle, mode: Backend) {
    if (mode !== 'native') return { ...bundle, memoryBackend: mode };
    const external = 'nowledge-mem';
    const {
        groupSafeTopDeptId, groupSafeSharedMemorySpace, quickAskSharedMemorySpace, confidentialSharedMemorySpace,
        specialistSharedMemorySpace, specialistDeptMemorySpace, specialistPersonalSpaceId,
        specialistOwnerReadOnlySpaceId, specialistCallerReadOnlySpaceId, specialistCallerDeptSpaceId,
        ...rest
    } = bundle;
    const mcpServers = bundle.mcpServers.filter(m => m.itemId !== external && m.serverName !== external);
    const activeMcps = bundle.summary.activeMcps.filter(m => m.id !== external && m.serverName !== external);
    return {
        ...rest, memoryBackend: mode, mcpServers,
        builtinRequiredMcps: bundle.builtinRequiredMcps.filter(id => id !== external),
        catalogDigest: bundle.catalogDigest.filter(item => item.id !== external),
        summary: { ...bundle.summary, activeMcps, mcpCount: activeMcps.length },
    };
}

export async function memoryRuntime(bundle: MarketplaceRuntimeBundle) {
    const backend = await memoryBackend();
    const selected = selectMemoryBackend(bundle, backend);
    return { ...selected, mcpRevision: revision(bundle.mcpRevision, backend) };
}

function revision(previous: string, mode: Backend) {
    return mode === 'external-nmem' ? previous :
        createHash('sha256').update(previous + ':' + mode).digest('hex').slice(0, 16);
}

export async function memoryRevision<T extends { mcpRevision: string }>(input: T) {
    return { ...input, mcpRevision: revision(input.mcpRevision, await memoryBackend()) };
}
