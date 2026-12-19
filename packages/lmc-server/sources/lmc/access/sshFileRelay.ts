import { randomBytes } from 'node:crypto';

export const MAX_SSH_RELAY_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_SSH_RELAY_BODY_BYTES = 140 * 1024 * 1024;
// Counts decoded bytes; base64 JSON parsing + decoded buffer can peak at ~3x decoded size,
// so 256 MiB decoded keeps peak server RSS safely under ~800 MiB across up to 4 concurrent uploads.
const MAX_TOTAL_RELAY_BYTES = 256 * 1024 * 1024;
const MAX_INFLIGHT_RELAY_UPLOADS = 4;
const DEFAULT_TICKET_TTL_MS = 180_000;
// Safety-net stale cleanup; active requests release deterministically on reply close/finish/finally.
const RESERVATION_STALE_MS = 600_000;

export interface SshRelayEntry {
    ticket: string;
    accountId: string;
    hostOwnerId: string;
    machineId: string;
    alias: string;
    buf: Buffer;
    expiresAt: number;
}

export interface SshRelayUploadReservation {
    id: string;
    reservedBytes: number;
    release: () => void;
}

interface InFlightUploadState {
    bytes: number;
    createdAt: number;
}

function parseContentLengthHeader(raw: string | string[] | number | undefined): number | null {
    if (typeof raw === 'number') {
        return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null;
    }
    const str = Array.isArray(raw) ? raw[0] : raw;
    if (typeof str !== 'string') return null;
    const trimmed = str.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

class SshFileRelayStore {
    private readonly entries = new Map<string, SshRelayEntry>();
    private readonly inFlight = new Map<string, InFlightUploadState>();
    private totalBytes = 0;
    private inFlightBytes = 0;

    private sweepExpired(now = Date.now()): void {
        for (const [ticket, entry] of this.entries) {
            if (entry.expiresAt <= now) {
                this.entries.delete(ticket);
                this.totalBytes = Math.max(0, this.totalBytes - entry.buf.length);
            }
        }
        for (const [id, state] of this.inFlight) {
            if (now - state.createdAt >= RESERVATION_STALE_MS) {
                this.inFlight.delete(id);
                this.inFlightBytes = Math.max(0, this.inFlightBytes - state.bytes);
            }
        }
    }

    /**
     * Pre-body admission gate invoked before Fastify buffers/parses an incoming
     * save-file upload. Enforces both concurrent upload slot count and combined
     * (staged + in-flight) byte budget against MAX_TOTAL_RELAY_BYTES.
     */
    reserveUpload(
        contentLengthHeader?: string | string[] | number,
        now = Date.now(),
    ): { ok: true; reservation: SshRelayUploadReservation } | { ok: false; code: 'file_too_large' | 'relay_busy' } {
        this.sweepExpired(now);
        const contentLength = parseContentLengthHeader(contentLengthHeader);
        if (contentLength !== null && contentLength > MAX_SSH_RELAY_BODY_BYTES) {
            return { ok: false, code: 'file_too_large' };
        }
        const reservedBytes = contentLength !== null
            ? Math.min(MAX_SSH_RELAY_FILE_BYTES, Math.max(1024, Math.ceil((contentLength * 3) / 4)))
            : MAX_SSH_RELAY_FILE_BYTES;
        if (
            this.inFlight.size >= MAX_INFLIGHT_RELAY_UPLOADS
            || this.totalBytes + this.inFlightBytes + reservedBytes > MAX_TOTAL_RELAY_BYTES
        ) {
            return { ok: false, code: 'relay_busy' };
        }
        const id = randomBytes(12).toString('base64url');
        this.inFlight.set(id, { bytes: reservedBytes, createdAt: now });
        this.inFlightBytes += reservedBytes;
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            const current = this.inFlight.get(id);
            if (!current) return;
            this.inFlight.delete(id);
            this.inFlightBytes = Math.max(0, this.inFlightBytes - current.bytes);
        };
        return { ok: true, reservation: { id, reservedBytes, release } };
    }

    /**
     * Checks whether decoded bytes fit inside the shared cap before allocating
     * the decoded Buffer, accounting for any pre-body reservation held by this request.
     */
    canAccept(bytes: number, reservationId?: string, now = Date.now()): { ok: true } | { ok: false; code: 'file_too_large' | 'relay_busy' } {
        this.sweepExpired(now);
        if (bytes > MAX_SSH_RELAY_FILE_BYTES) {
            return { ok: false, code: 'file_too_large' };
        }
        const reservedForSelf = reservationId ? (this.inFlight.get(reservationId)?.bytes ?? 0) : 0;
        const otherInFlightBytes = Math.max(0, this.inFlightBytes - reservedForSelf);
        if (this.totalBytes + otherInFlightBytes + bytes > MAX_TOTAL_RELAY_BYTES) {
            return { ok: false, code: 'relay_busy' };
        }
        return { ok: true };
    }

    create(opts: {
        accountId: string;
        hostOwnerId: string;
        machineId: string;
        alias: string;
        buf: Buffer;
        reservationId?: string;
        ttlMs?: number;
        now?: number;
    }): { ok: true; ticket: string } | { ok: false; code: 'file_too_large' | 'relay_busy' } {
        const now = opts.now ?? Date.now();
        const check = this.canAccept(opts.buf.length, opts.reservationId, now);
        if (!check.ok) {
            return check;
        }
        const ticket = randomBytes(24).toString('base64url');
        const entry: SshRelayEntry = {
            ticket,
            accountId: opts.accountId,
            hostOwnerId: opts.hostOwnerId,
            machineId: opts.machineId,
            alias: opts.alias,
            buf: opts.buf,
            expiresAt: now + Math.max(5_000, opts.ttlMs ?? DEFAULT_TICKET_TTL_MS),
        };
        if (opts.reservationId) {
            const state = this.inFlight.get(opts.reservationId);
            if (state && state.bytes > 0) {
                this.inFlightBytes = Math.max(0, this.inFlightBytes - state.bytes);
                state.bytes = 0;
            }
        }
        this.entries.set(ticket, entry);
        this.totalBytes += opts.buf.length;
        return { ok: true, ticket };
    }

    /**
     * Single-use consume bound strictly to the host machine owner (`hostOwnerId`).
     * Deletes the buffer immediately on consume so memory is reclaimed right away.
     */
    consume(ticket: string, hostOwnerId: string, now = Date.now()): Buffer | null {
        this.sweepExpired(now);
        const entry = this.entries.get(ticket);
        if (!entry) return null;
        if (entry.hostOwnerId !== hostOwnerId || entry.expiresAt <= now) {
            return null;
        }
        this.entries.delete(ticket);
        this.totalBytes = Math.max(0, this.totalBytes - entry.buf.length);
        return entry.buf;
    }

    release(ticket: string): void {
        const entry = this.entries.get(ticket);
        if (!entry) return;
        this.entries.delete(ticket);
        this.totalBytes = Math.max(0, this.totalBytes - entry.buf.length);
    }

    get activeBytes(): number {
        this.sweepExpired();
        return this.totalBytes;
    }

    get reservedInFlightBytes(): number {
        this.sweepExpired();
        return this.inFlightBytes;
    }

    get activeUploadSlots(): number {
        this.sweepExpired();
        return this.inFlight.size;
    }
}

export const sshFileRelayStore = new SshFileRelayStore();
