import { afterEach, expect, it, vi } from 'vitest';
import { runTeamLiaison, type YulorToolPort } from './tools';

afterEach(() => vi.unstubAllEnvs());
it('reads linked context via AI liaison without accepting caller-selected sessions', async () => {
    vi.stubEnv('LMC_SPECIALIST_ID', '');
    const marketplaceRequest = vi.fn().mockResolvedValue({ kind: 'readonly_query' });
    const port = { marketplaceRequest } as unknown as YulorToolPort;
    const params = { action: 'ask_context' as const, specialist_id: 'sp_12345678', question: 'Which definition?' };
    expect((await runTeamLiaison(port, { ...params, target_session_id: 'other' })).isError).toBe(true);
    expect(marketplaceRequest).not.toHaveBeenCalled();
    expect((await runTeamLiaison(port, params)).isError).toBe(false);
    expect(marketplaceRequest).toHaveBeenCalledWith('POST', '/v1/lmc/specialists/context-query', {
        specialistId: params.specialist_id, question: params.question,
    });
});
