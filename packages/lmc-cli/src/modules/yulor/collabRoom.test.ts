import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCollabRoom } from './collabRoom';
import { specialistToolAllowed } from './specialistRuntime';
import { getYulorToolNamesForActor, YULOR_PLATFORM_TOOL_DEFS } from './toolSchemas';

describe('collab_room', () => {
    afterEach(() => vi.unstubAllEnvs());
    const roomId = 'cr_1234567890abcdef';
    const port = { marketplaceRequest: vi.fn(async () => ({ result: { roomEpoch: 2 } })) };
    it('is available through the shared tool catalog and excludes child workers', () => {
        expect(getYulorToolNamesForActor({ role: 'member' })).toContain('collab_room');
        expect(YULOR_PLATFORM_TOOL_DEFS.collab_room.inputSchema).toBeDefined();
        expect(getYulorToolNamesForActor({ role: 'member', excludeAccountTools: true })).not.toContain('collab_room');
        expect(specialistToolAllowed('collab_room', { specialistChildWorker: true } as any)).toBe(false);
    });
    it('normalizes /stop and rejects caller-supplied hops', async () => {
        vi.stubEnv('LMC_SPECIALIST_ID', '');
        expect((await runCollabRoom(port, { action: 'interrupt', roomId, text: ' /stop ' })).isError).toBe(false);
        expect(port.marketplaceRequest).toHaveBeenCalledWith('POST', '/v1/lmc/specialists/collab-room', { action: 'stop', roomId });
        expect((await runCollabRoom(port, { action: 'send', roomId, hop: 0 })).isError).toBe(true);
    });
    it('refuses specialist control and permits reads', async () => {
        vi.stubEnv('LMC_SPECIALIST_ID', 'sp_12345678');
        vi.stubEnv('LMC_SPECIALIST_RUN_ID', 'sr_1234567890');
        expect((await runCollabRoom(port, { action: 'stop', roomId })).isError).toBe(true);
        expect((await runCollabRoom(port, { action: 'read', roomId })).isError).toBe(false);
    });
});
