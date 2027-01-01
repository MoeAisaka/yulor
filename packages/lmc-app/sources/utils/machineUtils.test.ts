import { expect, it } from 'vitest';
import type { MachineMetadata } from '@/sync/storageTypes';
import { machineCliStatus } from './machineUtils';

it('shows quota opt-outs separately from missing executables, including after re-enabling and on legacy agents', () => {
    const metadata = { cliAvailability: { claude: false, codex: true }, disabledCliProviders: ['claude'] } as MachineMetadata;
    expect(machineCliStatus(metadata, 'agy')).toBeUndefined();
    expect(machineCliStatus(metadata, 'codex')).toBe('installed');
    expect(machineCliStatus(metadata, 'claude')).toBe('disabled');
    metadata.disabledCliProviders = undefined;
    expect(machineCliStatus(metadata, 'claude')).toBe('missing');
});
