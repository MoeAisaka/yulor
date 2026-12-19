/**
 * Request body size limits.
 *
 * The global Fastify limit stays small so an unauthenticated or ordinary JSON request cannot make
 * the server buffer large bodies. Every route that legitimately carries large payloads (encrypted
 * blobs, base64 images, bulk encrypted metadata) opts into a larger limit explicitly.
 */
export const GLOBAL_BODY_LIMIT = 8 * 1024 * 1024;

/** Large encrypted JSON payloads: session creation, v3 message batches, artifacts, projects, KV. */
export const LARGE_JSON_BODY_LIMIT = 32 * 1024 * 1024;

/** Account profile updates carry an avatar data URI (8 MB decoded, ~11 MB base64). */
export const PROFILE_BODY_LIMIT = 16 * 1024 * 1024;

/** Project avatar blob upload: 10 MB file plus framing slack. */
export const PROJECT_AVATAR_BODY_LIMIT = 10 * 1024 * 1024 + 1024;

export interface AdmissionRequestLike {
    raw: {
        destroyed?: boolean;
        aborted?: boolean;
        socket?: { destroyed?: boolean } | null;
        once?: (event: string, listener: () => void) => unknown;
    };
}

export interface AdmissionReplyLike {
    raw: {
        destroyed?: boolean;
        writableEnded?: boolean;
        once: (event: string, listener: () => void) => unknown;
    };
}

/**
 * True when the underlying client connection has already terminated during an async `onRequest`
 * step (for example while awaiting auth), so registering `reply.raw.once('close')` afterwards
 * would miss the event and leak a concurrency slot.
 */
export function isRequestClosed(req: AdmissionRequestLike, reply: AdmissionReplyLike): boolean {
    return Boolean(
        req.raw.destroyed
        || req.raw.aborted
        || req.raw.socket?.destroyed
        || reply.raw.destroyed
        || reply.raw.writableEnded,
    );
}

/**
 * Bounded concurrency gate for large-body `onRequest` hooks.
 * Refuses already-disconnected sockets before claiming a slot, attaches deterministic release
 * hooks on `reply.raw` (`close`/`finish`) and `req.raw` (`aborted`), and re-checks post-attach
 * so a disconnect during an async auth lookup can never leak a slot.
 */
export function createInFlightAdmission(maxConcurrent: number): {
    acquire: (
        req: AdmissionRequestLike,
        reply: AdmissionReplyLike,
    ) => { ok: true; release: () => void } | { ok: false; reason: 'closed' | 'busy' };
    readonly active: number;
} {
    let active = 0;
    return {
        get active() {
            return active;
        },
        acquire(req, reply) {
            if (isRequestClosed(req, reply)) {
                return { ok: false, reason: 'closed' };
            }
            if (active >= maxConcurrent) {
                return { ok: false, reason: 'busy' };
            }
            active += 1;
            let released = false;
            const release = () => {
                if (released) return;
                released = true;
                active = Math.max(0, active - 1);
            };
            reply.raw.once('close', release);
            reply.raw.once('finish', release);
            req.raw.once?.('aborted', release);
            if (isRequestClosed(req, reply)) {
                release();
                return { ok: false, reason: 'closed' };
            }
            return { ok: true, release };
        },
    };
}
