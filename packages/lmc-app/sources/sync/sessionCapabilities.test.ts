import { expect, it } from 'vitest';
import { sessionCapabilities } from './sessionCapabilities';
import type { Metadata } from './storageTypes';
it('uses explicit capabilities for both engines and refuses unadvertised Claude RPCs', () => {
    for (const flavor of ['claude','codex']) {
        expect(sessionCapabilities({ flavor, sessionCapabilities: { refresh:true, authentication:true, runtimeConfiguration:false } } as Metadata)).toEqual({refresh:true,authentication:true,runtimeConfiguration:false});
    }
    expect(sessionCapabilities({flavor:'claude',sessionConfiguration:true} as Metadata).refresh).toBe(false);
    expect(sessionCapabilities({flavor:'codex',sessionConfiguration:true} as Metadata).refresh).toBe(true);
    expect(sessionCapabilities(undefined).refresh).toBe(false);
});
it('shared-device sessions keep the device login while allowing runtime configuration and refresh', () => {
    expect(sessionCapabilities({ sharedDevice: true, sessionCapabilities: { refresh: true, authentication: true, runtimeConfiguration: true, fileInbox: true } } as Metadata)).toMatchObject({ refresh: true, authentication: false, runtimeConfiguration: true, fileInbox: true });
});
it('backfills resource and persistent-file capabilities for live agy sessions from <= 1.2.190 without overriding explicit false', () => {
    expect(sessionCapabilities({
        flavor: 'agy',
        sessionCapabilities: { refresh: true, authentication: true, runtimeConfiguration: false, fileInbox: true, largeFiles: true },
    } as Metadata)).toMatchObject({
        resourceFiles: true,
        resourceSearch: true,
        persistentFiles: true,
        fileInbox: true,
    });
    expect(sessionCapabilities({
        flavor: 'agy',
        sessionCapabilities: { refresh: true, authentication: true, runtimeConfiguration: false, fileInbox: true, resourceFiles: false, persistentFiles: false },
    } as Metadata)).toMatchObject({
        resourceFiles: false,
        resourceSearch: true,
        persistentFiles: false,
    });
    expect(sessionCapabilities({
        flavor: 'claude',
        sessionCapabilities: { refresh: true, authentication: true, runtimeConfiguration: false, fileInbox: true },
    } as Metadata).resourceFiles).toBeUndefined();
});
