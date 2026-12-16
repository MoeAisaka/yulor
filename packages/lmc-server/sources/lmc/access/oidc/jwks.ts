import { constants, createPublicKey, timingSafeEqual, verify as cryptoVerify, type JsonWebKey as CryptoJsonWebKey } from 'node:crypto';

/**
 * Dependency-free OIDC ID token verifier using Node's native `node:crypto` JWK support.
 *
 * Enforces asymmetric-only algorithms (blocking `none` / `HS*` algorithm-confusion),
 * verifies JWK key type & curve parity, exact `iss` match (preserving trailing slashes),
 * strict `aud` / `azp`, `exp` / `nbf` / `iat`, non-empty `sub`, and optional `nonce`.
 */

export type JwkEntry = CryptoJsonWebKey & {
    kid?: string;
    kty?: string;
    use?: string;
    alg?: string;
    crv?: string;
};

export type VerifiedIdToken = {
    sub: string;
    iss: string;
    aud: string | string[];
    exp: number;
    iat?: number;
    nbf?: number;
    nonce?: string;
    azp?: string;
    rawClaims: Record<string, unknown>;
};

export class OidcTokenError extends Error {
    constructor(readonly code: string, message?: string) {
        super(message ?? code);
    }
}

type AlgSpec = {
    hash: 'sha256' | 'sha384' | 'sha512';
    kty: 'RSA' | 'EC';
    crv?: 'P-256' | 'P-384' | 'P-521';
    pss?: boolean;
};

const SUPPORTED_ALGS: Readonly<Record<string, AlgSpec>> = {
    RS256: { hash: 'sha256', kty: 'RSA' },
    RS384: { hash: 'sha384', kty: 'RSA' },
    RS512: { hash: 'sha512', kty: 'RSA' },
    PS256: { hash: 'sha256', kty: 'RSA', pss: true },
    PS384: { hash: 'sha384', kty: 'RSA', pss: true },
    PS512: { hash: 'sha512', kty: 'RSA', pss: true },
    ES256: { hash: 'sha256', kty: 'EC', crv: 'P-256' },
    ES384: { hash: 'sha384', kty: 'EC', crv: 'P-384' },
    ES512: { hash: 'sha512', kty: 'EC', crv: 'P-521' },
};

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const DEFAULT_CLOCK_SKEW_SEC = 60;

function decodeBase64UrlJson(segment: string, label: string): Record<string, unknown> {
    if (!segment || !B64URL_RE.test(segment)) throw new OidcTokenError(`malformed_${label}`);
    try {
        const parsed = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new OidcTokenError(`malformed_${label}`);
        }
        return parsed as Record<string, unknown>;
    } catch (error) {
        if (error instanceof OidcTokenError) throw error;
        throw new OidcTokenError(`malformed_${label}`);
    }
}

function jwkMatchesAlg(jwk: JwkEntry, alg: string, spec: AlgSpec): boolean {
    if (jwk.kty !== spec.kty) return false;
    if (jwk.use && jwk.use !== 'sig') return false;
    if (jwk.alg && jwk.alg !== alg) return false;
    if (spec.crv && jwk.crv !== spec.crv) return false;
    return true;
}

function verifySignatureWithJwk(
    signingInput: Buffer,
    signature: Buffer,
    alg: string,
    spec: AlgSpec,
    jwk: JwkEntry,
): boolean {
    try {
        const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
        if (spec.kty === 'EC') {
            return cryptoVerify(spec.hash, signingInput, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature);
        }
        if (spec.pss) {
            return cryptoVerify(
                spec.hash,
                signingInput,
                {
                    key: publicKey,
                    padding: constants.RSA_PKCS1_PSS_PADDING,
                    saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
                },
                signature,
            );
        }
        return cryptoVerify(spec.hash, signingInput, publicKey, signature);
    } catch {
        return false;
    }
}

function safeEqualString(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export async function verifyOidcIdToken(input: {
    idToken: string;
    expectedIssuer: string;
    expectedAudience: string;
    expectedNonce?: string | null;
    nowSeconds?: number;
    clockSkewSeconds?: number;
    getJwks: (forceRefresh: boolean) => Promise<JwkEntry[]>;
}): Promise<VerifiedIdToken> {
    if (typeof input.idToken !== 'string' || input.idToken.length > 16_384) {
        throw new OidcTokenError('invalid_token');
    }
    const parts = input.idToken.split('.');
    if (parts.length !== 3) throw new OidcTokenError('invalid_token');
    const [rawHeader, rawPayload, rawSig] = parts;
    if (!rawSig || !B64URL_RE.test(rawSig)) throw new OidcTokenError('malformed_signature');

    const header = decodeBase64UrlJson(rawHeader, 'header');
    if (header.crit !== undefined) throw new OidcTokenError('unsupported_crit');
    const alg = typeof header.alg === 'string' ? header.alg : '';
    const spec = SUPPORTED_ALGS[alg];
    if (!spec) throw new OidcTokenError('unsupported_alg');

    const kid = typeof header.kid === 'string' && header.kid.length > 0 ? header.kid : null;
    const signingInput = Buffer.from(`${rawHeader}.${rawPayload}`, 'ascii');
    const signature = Buffer.from(rawSig, 'base64url');

    const selectCandidates = (keys: JwkEntry[]): JwkEntry[] => {
        const compatible = keys.filter((k) => jwkMatchesAlg(k, alg, spec));
        if (kid) return compatible.filter((k) => k.kid === kid);
        return compatible.length === 1 ? compatible : [];
    };

    let keys = await input.getJwks(false);
    let candidates = selectCandidates(keys);
    let verified = candidates.some((jwk) => verifySignatureWithJwk(signingInput, signature, alg, spec, jwk));
    if (!verified) {
        // Key rotation fallback: refresh JWKS once and retry.
        keys = await input.getJwks(true);
        candidates = selectCandidates(keys);
        verified = candidates.some((jwk) => verifySignatureWithJwk(signingInput, signature, alg, spec, jwk));
    }
    if (!verified) throw new OidcTokenError('signature_invalid');

    const claims = decodeBase64UrlJson(rawPayload, 'payload');

    // Exact issuer match (trailing slash preserved verbatim).
    if (typeof claims.iss !== 'string' || claims.iss !== input.expectedIssuer) {
        throw new OidcTokenError('issuer_mismatch');
    }

    // Subject must be a bounded non-empty string.
    if (typeof claims.sub !== 'string' || claims.sub.length === 0 || claims.sub.length > 255) {
        throw new OidcTokenError('subject_invalid');
    }

    // Audience check (OIDC Core §3.1.3.7).
    const aud = claims.aud;
    let audOk = false;
    if (typeof aud === 'string') {
        audOk = aud === input.expectedAudience
            && (claims.azp === undefined || claims.azp === input.expectedAudience);
    } else if (Array.isArray(aud) && aud.every((v) => typeof v === 'string')) {
        if (aud.includes(input.expectedAudience)) {
            if (aud.length === 1) {
                audOk = claims.azp === undefined || claims.azp === input.expectedAudience;
            } else {
                audOk = typeof claims.azp === 'string' && claims.azp === input.expectedAudience;
            }
        }
    }
    if (!audOk) throw new OidcTokenError('audience_mismatch');

    // Time claims.
    const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000);
    const skew = input.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SEC;
    if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp + skew <= nowSec) {
        throw new OidcTokenError('token_expired');
    }
    if (claims.nbf !== undefined) {
        if (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || claims.nbf - skew > nowSec) {
            throw new OidcTokenError('token_not_yet_valid');
        }
    }
    if (claims.iat !== undefined && (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat))) {
        throw new OidcTokenError('iat_invalid');
    }

    // Nonce check: verify whenever echoed by IdP (some minimal IdPs omit `nonce` when only `sub` is emitted).
    if (claims.nonce !== undefined) {
        if (typeof claims.nonce !== 'string' || !input.expectedNonce || !safeEqualString(claims.nonce, input.expectedNonce)) {
            throw new OidcTokenError('nonce_mismatch');
        }
    }

    return {
        sub: claims.sub,
        iss: claims.iss,
        aud: aud as string | string[],
        exp: claims.exp,
        ...(typeof claims.iat === 'number' ? { iat: claims.iat } : {}),
        ...(typeof claims.nbf === 'number' ? { nbf: claims.nbf } : {}),
        ...(typeof claims.nonce === 'string' ? { nonce: claims.nonce } : {}),
        ...(typeof claims.azp === 'string' ? { azp: claims.azp } : {}),
        rawClaims: claims,
    };
}
