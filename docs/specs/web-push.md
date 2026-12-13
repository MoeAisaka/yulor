# Web Push server delivery · Spec

Status: server side implemented on branch `task/web-push` (not merged, not deployed). Live push-service delivery (APNs/FCM/Mozilla/WNS), database migration apply against MySQL, the web/PWA client, and automatic runner push events are **not done in this task** (see §9 and §10).
Audience: engineering implementers and the Owner reviewing before merge and rollout.
Scope: `packages/lmc-server` VAPID key management, subscription persistence, authenticated management API, RFC 8291/8292 encrypted sending, and integration with `dispatchSessionEventPush`.

## 0. Requirement source and change log

| Version | Source | Change |
|---|---|---|
| v1 (governs) | Hub task `web-push-server` attempt 1 (building on Step 1 commit `26b9383`) | Per-centre sealed VAPID key store, `AccountWebPushSubscription` table/migration, fixed subscription API contract, RFC 8291/8292 outbound sender, `dispatchSessionEventPush` multi-channel outcome combination |

## 1. Requirements (R-IDs) -> implementation -> evidence

| R-ID | Requirement (abridged) | Where | Evidence (tests) |
|---|---|---|---|
| R-01 | Zero new npm dependencies; RFC 8291 `aes128gcm` encryption and RFC 8292 VAPID ES256 signing using Node built-in `crypto` and global `fetch` | `sources/app/push/webPushCrypto.ts`, `webPushSend.ts` | `webPushCrypto.spec.ts` (24 tests, RFC 8291 Appendix A byte-for-byte match + VAPID verify); `webPushSend.spec.ts` |
| R-02 | One VAPID key pair per centre, created on first use, persisted at `DATA_DIR/lmc-web-push.json` (mode `0600`, atomic temp-file rename), private key sealed with `LMC_MASTER_KEY` via HKDF-SHA256 (`lmc-web-push-v1`) + AES-256-GCM + AAD + version byte `1` | `sources/app/push/webPushKeys.ts` | `webPushKeys.spec.ts` ("creates keys once on first use, persists them with mode 0600...") |
| R-03 | Fail-closed key store: missing/malformed `LMC_MASTER_KEY`, tampered/corrupt file, wrong master key, or public/private key mismatch returns `null` and never overwrites the stored file | `sources/app/push/webPushKeys.ts` `loadVapidKeys` | `webPushKeys.spec.ts` (4 fail-closed cases asserting file unchanged) |
| R-04 | VAPID `sub` resolution: `LMC_WEB_PUSH_SUBJECT` (`mailto:` / `https://`) -> `LMC_PUBLIC_ORIGIN` (`https://`) -> `PUBLIC_URL` (`https://`) -> fixed `.invalid` `mailto:` | `sources/app/push/webPushKeys.ts` `vapidSubject` | `webPushKeys.spec.ts` ("resolves vapidSubject with expected precedence and fallback") |
| R-05 | Additive MySQL migration (`202612130001_web_push`) creating `AccountWebPushSubscription` (`utf8mb4_bin`) with `ON DELETE CASCADE` FK to `Account(id)`, unique `(accountId, endpointHash)`, no other indexes, no changes to existing tables | `prisma/schema.prisma`, `prisma/migrations/202612130001_web_push/migration.sql` | `prisma generate` + `tsc --noEmit` + migration SQL review (live MySQL apply not run) |
| R-06 | Authenticated, strict-body HTTP API matching the fixed client contract (`/v1/push/web/config`, `/v1/push/web/subscriptions`, `/:id`, `/:id/test`), never trusting client-supplied account IDs | `sources/app/api/routes/webPushRoutes.ts`, `sources/app/api/api.ts`, `sources/app/push/webPushService.ts` | `webPushService.spec.ts` (service + Fastify HTTP contract tests) |
| R-07 | Subscription validation: endpoint allowlist (`parsePushEndpoint`), 65-byte uncompressed on-curve P-256 `p256dh`, 16-byte `auth`; label trimmed, control chars stripped, max 80 chars, default `Browser`; upsert on `(accountId, endpointHash)`; cap of 20 per account (409) while allowing refresh at cap | `sources/app/push/webPushService.ts`, `webPushRepo.ts` | `webPushService.spec.ts` (10 invalid input cases, upsert + cap + refresh-at-cap tests) |
| R-08 | Cross-account isolation and zero secret leakage: list returns only metadata (`id`, `endpointHash`, `label`, `createdAt`, `lastSuccessAt`); account B cannot list, delete, or test account A's subscriptions | `sources/app/push/webPushService.ts`, `webPushRoutes.ts` | `webPushService.spec.ts` (explicit secret-absence assertions + cross-account HTTP/service tests) |
| R-09 | Outbound sender re-checks endpoint allowlist before every send, sends encrypted payload with required headers (`TTL: 3600`, `Urgency`, `Content-Encoding: aes128gcm`, `Content-Type: application/octet-stream`, `Authorization`), `redirect: 'manual'`, 10s `AbortSignal.timeout`, maps 200/201/202/204 -> `sent`, 404/410 -> `gone`, all else/errors -> `failed` | `sources/app/push/webPushSend.ts` `sendWebPush` | `webPushSend.spec.ts` (decrypts wire body, verifies all headers, 302 non-redirect, status codes, thrown errors, disallowed endpoint) |
| R-10 | Subscription lifecycle health: `sent` resets `failureCount=0` and updates `lastSuccessAt`; `gone` deletes immediately; `failed` increments `failureCount` and deletes on the 5th consecutive failure | `sources/app/push/webPushSend.ts` `deliverWebPush`, `webPushService.ts` `testWebPushSubscription`, `webPushRepo.ts` | `webPushSend.spec.ts` ("updates lastSuccessAt on sent, deletes on gone, and deletes on the 5th consecutive failure") |
| R-11 | `dispatchSessionEventPush` preserves presence suppression and Expo delivery while adding Web Push delivery and combining outcomes honestly (`no_tokens`, `sent`, `partial`, `failed`, `suppressed`) | `sources/app/push/pushDispatch.ts` | `webPushSend.spec.ts` ("combines Expo and Web Push outcomes honestly...") |

## 2. Architecture and delivery flow

```mermaid
flowchart TD
  A["CLI / Daemon POST /v1/sessions/:id/push-event"] --> B["dispatchSessionEventPush"]
  B --> C{"isUserActive(userId)?"}
  C -->|Yes| D["Return suppressed"]
  C -->|No / presence error| E["Load Expo tokens + deliverWebPush"]
  E --> F["Load VAPID keys (sealed file)"]
  F -->|Unavailable| G["Mark web_push_unavailable (keep rows)"]
  F -->|OK| H["Per subscription: parsePushEndpoint -> encryptWebPush -> POST (redirect: manual, 10s)"]
  H -->|200/201/202/204| I["failureCount=0, lastSuccessAt=now"]
  H -->|404/410 or bad URL| J["Delete subscription"]
  H -->|Other / timeout / error| K["failureCount+1; delete at 5"]
  I --> L["Combine Expo + Web outcomes -> PushOutcome"]
  J --> L
  K --> L
  G --> L
```

## 3. Data model

### 3.1 MySQL table (additive migration `202612130001_web_push`)

| Table | Columns | Keys & constraints |
|---|---|---|
| `AccountWebPushSubscription` | `id` (`VARCHAR(191)` PK, cuid), `accountId` (`VARCHAR(191)` FK -> `Account.id` `ON DELETE CASCADE`), `endpointHash` (`CHAR(64)` SHA-256 hex), `endpoint` (`TEXT`), `p256dh` (`VARCHAR(128)`), `auth` (`VARCHAR(64)`), `label` (`VARCHAR(80)`), `createdAt` (`DATETIME(3)`), `updatedAt` (`DATETIME(3)`), `lastSuccessAt` (`DATETIME(3)` nullable), `failureCount` (`INTEGER` default `0`) | `PRIMARY KEY (id)`; `UNIQUE INDEX AccountWebPushSubscription_accountId_endpointHash_key (accountId, endpointHash)`; `FOREIGN KEY (accountId) REFERENCES Account(id) ON DELETE CASCADE ON UPDATE CASCADE` |

- Table collation: `DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`.
- Index discipline: `accountId` is the leftmost prefix of the unique index `(accountId, endpointHash)`, which serves both the foreign key and per-account listing without adding redundant or speculative indexes, and without a redundant trailing `, id`.
- Existing tables: untouched. `Account` receives only a Prisma back-relation field (`AccountWebPushSubscription AccountWebPushSubscription[]`) and zero DDL alterations.

### 3.2 Centre VAPID key store (`DATA_DIR/lmc-web-push.json`)

- Written atomically via a same-directory `.tmp` file (`flag: 'wx'`, `mode: 0o600`, `chmodSync(0o600)`) followed by `renameSync`.
- JSON schema (strict): `{ schemaVersion: 1, publicKey: string, privateKeySealed: string, createdAt: number }`.
- Sealing scheme (identical to `sources/lmc/access/dingtalk/config.ts`):
  - Key derivation: `HKDF-SHA256(ikm = hexDecode(LMC_MASTER_KEY), salt = empty, info = "lmc-web-push-v1", len = 32)`.
  - Encryption: `AES-256-GCM` with 12-byte random nonce and AAD `"lmc-web-push:vapid-private-key"`.
  - Wire format (base64): `0x01 || nonce(12) || ciphertext || authTag(16)`.
  - Sensitive buffers (`master`, derived `key`, plaintext `input`) are zeroed in `finally` blocks.

## 4. Endpoint contract and authorization matrix

All routes require `app.authenticate` (Bearer token bound to `request.userId`), return `Cache-Control: no-store`, validate request bodies with strict Zod schemas (unknown keys return `400`), and scope every read/write/delete strictly to `request.userId`.

| Endpoint | Anonymous | Authenticated self | Other account's resource | When VAPID unavailable | Request / Response |
|---|---|---|---|---|---|
| `GET /v1/push/web/config` | `401` | `200` | N/A | `200 { available: false, publicKey: null }` | `200 { available: boolean, publicKey: string \| null }` |
| `POST /v1/push/web/subscriptions` | `401` | `200` / `400` / `409` | Scoped to caller only | `503 { error: 'web_push_unavailable' }` | Req: `{ endpoint (<=2048), keys: { p256dh (<=128), auth (<=64) }, label? (<=80) }`. Res `200`: `{ id, endpointHash, label, createdAt }`. Errors: `400 { error: 'invalid_subscription' }`, `409 { error: 'too_many_subscriptions' }`. |
| `GET /v1/push/web/subscriptions` | `401` | `200` (own rows only) | Never returned | `200` (own rows) | `200 { subscriptions: Array<{ id, endpointHash, label, createdAt, lastSuccessAt }> }` |
| `DELETE /v1/push/web/subscriptions/:id` | `401` | `200 { deleted: true \| false }` | `200 { deleted: false }` (no mutation) | `200` | `200 { deleted: boolean }` |
| `POST /v1/push/web/subscriptions/:id/test` | `401` | `200 { result }` / `404` | `404 { error: 'not_found' }` (no send) | `503 { error: 'web_push_unavailable' }` | Req: `{ title? (<=80), body? (<=200) }` (empty body accepted). Res `200`: `{ result: 'sent' \| 'gone' \| 'failed' }`. |

## 5. Notification payload format

Encrypted with RFC 8291 (`aes128gcm`, single 4096-byte record, `WEB_PUSH_MAX_PAYLOAD = 3000` bytes plaintext ceiling) and sent as UTF-8 JSON with the exact shape:

```json
{
  "title": "Waiting for approval",
  "body": "Session requested permission to run a command.",
  "kind": "permission",
  "sessionId": "clxExampleSessionId001",
  "url": "/session/clxExampleSessionId001"
}
```

| Field | Session event (`dispatchSessionEventPush`) | Test endpoint (`POST .../test`) |
|---|---|---|
| `title` | Truncated to 120 Unicode code points | Sanitized, max 80 chars, default `"Yulor"` |
| `body` | Truncated to 400 Unicode code points | Sanitized, max 200 chars, default `"Web Push notifications are working."` |
| `kind` | Event kind (`"done"`, `"permission"`, `"question"`, default `"done"`) | `"test"` |
| `sessionId` | Session ID string | `null` |
| `url` | `"/session/" + sessionId` | `"/"` |

Outbound HTTP headers:
- `TTL: 3600`
- `Urgency: high` when `kind` is `"permission"` or `"question"`, otherwise `normal`
- `Content-Encoding: aes128gcm`
- `Content-Type: application/octet-stream`
- `Authorization: vapid t=<ES256 JWT>, k=<base64url VAPID publicKey>` (12-hour `exp`, `aud` = push endpoint origin, `sub` = `vapidSubject()`)

## 6. Security notes

1. **SSRF protection (allowlist + no redirects)**: `parsePushEndpoint` accepts only `https:` URLs without credentials, non-default ports, or fragments, on exact hosts `fcm.googleapis.com` and `updates.push.services.mozilla.com` or strict subdomains of `.push.apple.com` and `.notify.windows.com` (max 2048 chars). It is enforced both at subscribe time and again before every outbound `POST`, and `fetch` uses `redirect: 'manual'` with `AbortSignal.timeout(10000)` so a 3xx response is never followed.
2. **Key material handling**: VAPID private keys are never stored in cleartext on disk, never returned by any endpoint, and never written to logs. On every load, the store validates schema, GCM authentication tag, and P-256 public/private key-pair correspondence; any failure returns `null` without overwriting the file.
3. **Subscription key validation**: `p256dh` is verified as base64url encoding a 65-byte uncompressed point (`0x04` prefix) that lies on the P-256 curve (`createPublicKey` JWK validation); `auth` is verified as 16 bytes.
4. **No secrets in logs or API responses**: `POST /v1/push/web/subscriptions` sets `logLevel: 'silent'`. `GET /v1/push/web/subscriptions` returns only `endpointHash` (SHA-256 hex digest) and never exposes `endpoint`, `p256dh`, or `auth`. Error responses use fixed symbolic codes (`invalid_subscription`, `too_many_subscriptions`, `not_found`, `web_push_unavailable`).
5. **Resource bounds**: Maximum 20 subscriptions per account; automatic deletion on `404`/`410` or after 5 consecutive delivery failures; 10-second per-request timeout.

## 7. Limitations

- **Mainland-China server reachability**: APNs (`*.push.apple.com`) is typically reachable from mainland China, whereas Google FCM (`fcm.googleapis.com`) and some other push relays may be unreachable or drop connections without an outbound HTTPS proxy. `sendWebPush` currently uses Node's global `fetch` directly without a dedicated push proxy configuration.
- **HTTPS / certificate requirement for browsers**: Browsers and iOS Home Screen PWAs require a trusted HTTPS certificate to register a Service Worker and obtain a `PushSubscription`. A centre served over plain HTTP or a self-signed certificate cannot register a Service Worker on client devices.
- **Separate tasks**: The web/PWA client (Service Worker registration, notification permission prompt, subscription settings UI) and automatic runner-triggered push events are implemented in separate tasks outside this server-only branch.
- **Database & live push relay testing**: Unit and Fastify HTTP contract tests run against an in-memory repository and injected `fetch`. Applying migration `202612130001_web_push` to a live MySQL instance and delivering to real APNs/FCM endpoints remain to be verified during integration and rollout.

## 8. Verification performed (branch `task/web-push`, 2026-12-13)

- `cd packages/lmc-server && PATH="$PWD/node_modules/.bin:$PWD/../../node_modules/.bin:$PATH" npx prisma generate --schema=prisma/schema.prisma && npx tsc --noEmit` -> exit 0.
- `cd packages/lmc-server && PATH="$PWD/node_modules/.bin:$PWD/../../node_modules/.bin:$PATH" npx vitest run sources/app/push` -> 4 test files passed, 43 tests passed (`webPushCrypto.spec.ts`: 24, `webPushKeys.spec.ts`: 6, `webPushService.spec.ts`: 8, `webPushSend.spec.ts`: 5).
- Diff audit: `git diff main --stat` restricted strictly to allowed server paths and `docs/specs/web-push.md`; migration creates one table and one foreign key with zero changes to existing tables.

## 9. Not covered yet

- Applying `202612130001_web_push` against a live MySQL 8 instance and verifying `prismaWebPushRepo` queries directly against MySQL.
- Live outbound delivery to APNs (`web.push.apple.com`), FCM (`fcm.googleapis.com`), Mozilla, or WNS.
- Web/PWA Service Worker, client UI, and iOS Home Screen PWA notification tap-to-open verification (separate client task).
- Automatic runner-side session-event emission (separate runner task).
- Deployment, version bump, and changelog updates (out of scope).

## 10. Pending decisions

- **P-1 Outbound proxy for FCM in mainland China**: Decide whether `sendWebPush` should honor a dedicated proxy setting (e.g. `LMC_WEB_PUSH_PROXY`) or host-level proxy/undici dispatcher for centres that cannot reach `fcm.googleapis.com` directly.
- **P-2 Rate limiting on `POST /v1/push/web/subscriptions/:id/test`**: Currently authenticated and scoped to the caller's own subscriptions, but has no per-account rate limit. Decide whether to add a short cooldown (e.g., 10 requests / 15 min) before public multi-user rollout.
- **P-3 `POST /v1/push/web/subscriptions` concurrent cap race**: The 20-subscription cap is checked via `findByAccountAndHash` + `countByAccount` before `upsert` without a serializable transaction lock. Under simultaneous requests from the same account, an account could briefly exceed 20 by the number of concurrent in-flight requests. Decide whether a DB transaction/lock is needed.
- **P-4 VAPID key rotation UX**: If `DATA_DIR/lmc-web-push.json` is intentionally rotated or master key changes, existing browser subscriptions bound to the old VAPID public key will stop receiving pushes until clients re-subscribe. Decide whether to document a manual wipe procedure or expose an admin rotation command later.
- **P-5 `LMC_WEB_PUSH_SUBJECT` default on LAN/IP centres**: When neither `LMC_WEB_PUSH_SUBJECT` nor an `https://` `LMC_PUBLIC_ORIGIN`/`PUBLIC_URL` is set, the fallback is `mailto:web-push@yulor.invalid`. Some push services may prefer a real contact address in production; confirm whether deployment docs should recommend setting `LMC_WEB_PUSH_SUBJECT` or `LMC_PUBLIC_ORIGIN`.
- **P-6 Session-scoped token access**: Confirm whether session-scoped runtime credentials (`runtimeScope`) should remain blocked from `/v1/push/web/*` (default fail-closed via `allowsRuntimeHttp` allowlist, since `/v1/push/web/*` is not allowlisted for session tokens).
