/**
 * Request body size limits.
 *
 * The global Fastify limit stays small so an unauthenticated or ordinary JSON request cannot make
 * the server buffer large bodies. Every route that legitimately carries large payloads (encrypted
 * blobs, base64 images, bulk encrypted metadata) opts into a larger limit explicitly.
 */
export const GLOBAL_BODY_LIMIT = 4 * 1024 * 1024;

/** Large encrypted JSON payloads: session creation, v3 message batches, artifacts, projects, KV, feedback images. */
export const LARGE_JSON_BODY_LIMIT = 16 * 1024 * 1024;

/** Account profile updates carry an avatar data URI (2 MB decoded, ~2.7 MB base64). */
export const PROFILE_BODY_LIMIT = 8 * 1024 * 1024;

/** Project avatar blob upload: 10 MB file plus framing slack. */
export const PROJECT_AVATAR_BODY_LIMIT = 10 * 1024 * 1024 + 1024;
