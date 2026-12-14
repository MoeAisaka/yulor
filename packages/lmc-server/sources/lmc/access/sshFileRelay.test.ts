import { describe, expect, it } from 'vitest';
import {
    MAX_SSH_RELAY_BODY_BYTES,
    MAX_SSH_RELAY_FILE_BYTES,
    sshFileRelayStore,
} from './sshFileRelay';

describe('sshFileRelayStore', () => {
    it('creates single-use tickets bound strictly to hostOwnerId and releases memory on consume', () => {
        const buf = Buffer.from('hello-bound-pc');
        const created = sshFileRelayStore.create({
            accountId: 'member-1',
            hostOwnerId: 'owner-host-1',
            machineId: 'machine-1',
            alias: 'office-win',
            buf,
            now: 1000,
        });
        expect(created.ok).toBe(true);
        if (!created.ok) return;

        // Wrong host owner cannot consume
        expect(sshFileRelayStore.consume(created.ticket, 'other-owner', 1500)).toBeNull();

        // Exact host owner consumes once
        const out = sshFileRelayStore.consume(created.ticket, 'owner-host-1', 1500);
        expect(out?.toString('utf8')).toBe('hello-bound-pc');

        // Replay is rejected
        expect(sshFileRelayStore.consume(created.ticket, 'owner-host-1', 1600)).toBeNull();
    });

    it('rejects expired tickets and oversized buffers', () => {
        const created = sshFileRelayStore.create({
            accountId: 'member-1',
            hostOwnerId: 'owner-host-1',
            machineId: 'machine-1',
            alias: 'office-mac',
            buf: Buffer.from('ttl-test'),
            ttlMs: 5_000,
            now: 10_000,
        });
        expect(created.ok).toBe(true);
        if (!created.ok) return;
        expect(sshFileRelayStore.consume(created.ticket, 'owner-host-1', 20_000)).toBeNull();

        const oversized = sshFileRelayStore.create({
            accountId: 'member-1',
            hostOwnerId: 'owner-host-1',
            machineId: 'machine-1',
            alias: 'office-mac',
            buf: Buffer.alloc(MAX_SSH_RELAY_FILE_BYTES + 1),
        });
        expect(oversized).toEqual({ ok: false, code: 'file_too_large' });
    });

    it('enforces pre-body concurrent slot and combined byte budget before decoding', () => {
        const now = Date.now();
        // Oversized Content-Length rejected immediately before parsing
        expect(sshFileRelayStore.reserveUpload(MAX_SSH_RELAY_BODY_BYTES + 1, now)).toEqual({
            ok: false,
            code: 'file_too_large',
        });

        // Two chunked/max-sized uploads consume the full 96 MiB budget & 2 slots
        const r1 = sshFileRelayStore.reserveUpload(undefined, now);
        const r2 = sshFileRelayStore.reserveUpload(undefined, now);
        expect(r1.ok).toBe(true);
        expect(r2.ok).toBe(true);
        if (!r1.ok || !r2.ok) return;

        // Third concurrent request is rejected before body parsing
        expect(sshFileRelayStore.reserveUpload(1024, now)).toEqual({
            ok: false,
            code: 'relay_busy',
        });

        // Converting r1 into a staged entry transfers its byte reservation cleanly without double counting
        const buf = Buffer.alloc(1024, 7);
        expect(sshFileRelayStore.canAccept(buf.length, r1.reservation.id, now)).toEqual({ ok: true });
        const staged = sshFileRelayStore.create({
            accountId: 'member-1',
            hostOwnerId: 'owner-host-1',
            machineId: 'machine-1',
            alias: 'office-win',
            buf,
            reservationId: r1.reservation.id,
            now,
        });
        expect(staged.ok).toBe(true);
        expect(sshFileRelayStore.activeBytes).toBe(1024);
        expect(sshFileRelayStore.reservedInFlightBytes).toBe(MAX_SSH_RELAY_FILE_BYTES);

        // Cleanup restores slots & byte counters completely (release is idempotent)
        if (staged.ok) sshFileRelayStore.release(staged.ticket);
        r1.reservation.release();
        r1.reservation.release();
        r2.reservation.release();
        expect(sshFileRelayStore.activeBytes).toBe(0);
        expect(sshFileRelayStore.reservedInFlightBytes).toBe(0);
        expect(sshFileRelayStore.activeUploadSlots).toBe(0);
    });
});
