import os from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { collectRegisteredAgentHostTargets } from './forbiddenAgentHosts';

vi.mock('@/storage/db', () => ({ db: { machine: { findMany: async () => [] }, account: { findMany: async () => [] } } }));

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

it.each(['https://CONTROL.example.test:8443', 'invalid origin'])('protects standalone interfaces without a blocklist for %s', async origin => {
    vi.stubEnv('LMC_AGENT_HOST_BLOCKLIST', '');
    vi.stubEnv('LMC_PUBLIC_ORIGIN', origin);
    vi.spyOn(os, 'networkInterfaces').mockReturnValue({
        test: [{ address: '192.0.2.12' }, { address: '2001:db8::1' }] as os.NetworkInterfaceInfo[],
    });
    const hosts = await collectRegisteredAgentHostTargets();
    expect(hosts).toEqual(expect.arrayContaining(['192.0.2.12', '2001:db8::1', '::1']));
    expect(hosts.includes('control.example.test')).toBe(origin.startsWith('https:'));
    expect(hosts).not.toContain('invalid origin');
});
