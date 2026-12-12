# DingTalk sign-in and offboarding-linked suspension · Spec

Status: implemented on branch `task/dingtalk-oauth` (not merged, not deployed). Real DingTalk integration and real-browser acceptance are **not done yet** (see §12).
Audience: AI/engineering implementers and the Owner reviewing before launch.
Scope: self-hosted centres used by an organisation (company deployment). Home centres never enable it.

## 0. Requirement source and change log

| Version | Source | Change |
|---|---|---|
| v1 | Hub task `dingtalk-oauth-login` attempt 1 | Env-var activation, OAuth login, identity binding, offboarding linkage |
| v2 (governs) | Owner decision relayed by the hub, same task | Admin switch + credentials in settings (secret sealed, write-only); env vars only as presets; bind prompt; DingTalk becomes primary on the login page; new switch "allow password sign-in"; LAN http origin allowed; app-creation checklist |

Where v1 and v2 differ, v2 wins. Requirement IDs below are stable.

## 1. Requirements (R-IDs) → implementation → evidence

| R-ID | Requirement (abridged) | Where | Evidence (tests) |
|---|---|---|---|
| R-01 | Off by default; on only when an admin switches it on **and** App Key, App Secret, Corp ID are complete; off ⇒ every existing behaviour unchanged | `access/dingtalk/config.ts` `isDingtalkActive`; `routes.ts` gates | unit "feature off: zero impact" ×3; IT "is invisible while off" |
| R-02 | Secret is write-only: sealed with the centre master key, never echoed/logged/sent to the front end; only "configured" + metadata returned | `config.ts` seal/open, `DingtalkConfigView` | unit "members and anonymous callers…secret is never echoed…"; IT "admin switches it on; secret is sealed"; `assertNoSecretLeak` in 12 tests |
| R-03 | Env vars `DINGTALK_APP_KEY/APP_SECRET/CORP_ID` are presets only, not activation | `config.ts` `resolveCredentialSources` | unit "stays off with env presets alone…" |
| R-04 | OAuth2 authorization-code web login; redirect URI = `LMC_PUBLIC_ORIGIN` + fixed path, built server-side | `service.ts` `startAuthorization`, `client.ts` `buildAuthorizeUrl` | unit "signs a bound member in…" (asserts every authorize param) |
| R-05 | `state`: server generated, bound to the starting browser, single use, 10-minute TTL, any failure ⇒ reject | `service.ts` + `repo.ts consumeState` | unit "rejects missing, forged, expired, replayed and cross-browser state"; IT replay against MySQL; negative controls NC1/NC4 |
| R-06 | Organisation returned by DingTalk must equal configured Corp ID | `service.ts handleCallback` | unit "rejects another organisation and a missing corpId" |
| R-07 | No auto-provisioning: a DingTalk identity must be bound to an existing account; one identity ↔ one account | Prisma unique keys; `createBinding` | unit "refuses an identity already bound…", "admin binds…conflicts both ways" |
| R-08 | Unbound identity gets a clear message that does not reveal whether any account exists | `not_bound` result | unit "tells an unbound identity to bind first…" |
| R-09 | Successful DingTalk login issues exactly the password-login web session | `repo.issueWebLogin` = `lmcAuth.createToken(id, undefined, 'web')`; same `lmc_session` cookie | unit cookie assertion; IT `/v1/lmc/session` secret equals password-login secret, 30-day expiry |
| R-10 | Binding paths: member self-service (one OAuth round trip, back to the original page); admin binds/unbinds for a member | `bind/start` + callback; `PUT/DELETE /bindings/:accountId` | unit "self-service binding…", "admin binds and unbinds…" |
| R-11 | Bind prompt for signed-in unbound members: visible, non-blocking; status in personal settings; clear success/failure/taken feedback | `DingtalkLinkPrompt`, `DingtalkAccountGroup`, `DingtalkResultHandler` | app spec `apiDingtalk.spec.ts`; **real browser: not done** |
| R-12 | When on, login page shows DingTalk as the primary action; password secondary | `LmcLogin.tsx` | app spec (login methods); **real browser: not done** |
| R-13 | Admin switch "allow password sign-in" (default on). Off ⇒ bound members DingTalk-only; unbound members may still use password (to bind); `admin` role always may use password. Enforced server-side | `lmcAuth.loginWithGate` + `service.passwordLoginAllowed` | unit "with password sign-in off…"; IT "password sign-in switch…" (real `/v1/lmc/login`); negative control NC3 |
| R-14 | Periodic membership check (default 30 min, configurable) + check at every DingTalk login; confirmed gone ⇒ disable account, revoke all logins, audit; any ambiguity ⇒ no change; no auto-restore; admin restores manually; `admin` role and unbound accounts unaffected | `service.runMembershipSync`, `repo.suspendForOffboarding/restoreOffboarded` | unit "suspends confirmed leavers…", 9× "changes nothing when DingTalk answers …", "skips…aborts…"; IT "membership sync…"; negative control NC2 |
| R-15 | Reuse existing account/session/disable/audit/permission mechanisms; additive migration only | `repo.ts` mirrors `accountsService.update`; migration `202612120001_dingtalk_login` | §7 migration verification |
| R-16 | Every new endpoint: server-side identity + role check, strict whitelist schemas; errors never echo secrets or DingTalk tokens | `access/dingtalk/routes.ts` | unit authz cases; `assertNoSecretLeak` |
| R-17 | Front end: settings panel, personal status, member management status/bind/unbind/offboarded badge/restore; existing components/theme; wide and narrow; all 11 locales | `components/lmc/dingtalk/*`, translations | `lmcTranslations.test.ts` (parity, no CJK in Latin locales); **real browser: not done** |
| R-18 | LAN first: redirect URI may be an internal `http://` origin decided by `LMC_PUBLIC_ORIGIN`; cookie `Secure` follows the scheme; going public only changes config | `routes.ts` nonce cookie, `CALLBACK_PATH` | unit uses `http://192.0.2.10:4193` and asserts no `Secure` |
| R-19 | DingTalk endpoints verified against official docs; permission list for app creation | §2, §8 | — |

## 2. DingTalk endpoints used (verified 2026-12-12 against official docs)

Docs on open.dingtalk.com render client-side. They were read in a headless browser; the internal-app token page was read from the official mirror.

| # | Purpose | Method / URL | Key request | Key response | Errors we rely on | Source |
|---|---|---|---|---|---|---|
| D1 | Authorization page | GET `https://login.dingtalk.com/oauth2/auth` | `redirect_uri`, `response_type=code`, `client_id`=AppKey, `scope=openid corpid`, `state`, `prompt=consent`, optional `corpId` (pre-select org) | redirect `…?authCode=xxx&state=…`, on denial `…?error=…&state=…` | — | https://open.dingtalk.com/document/app/obtain-identity-credentials |
| D2 | User token | POST `https://api.dingtalk.com/v1.0/oauth2/userAccessToken` | JSON `clientId`, `clientSecret`, `code`, `grantType=authorization_code` | `accessToken`, `refreshToken`, `expireIn`, `corpId` (only with `scope=openid corpid`) | non-200 ⇒ reject | https://open.dingtalk.com/document/development/obtain-user-token ; corpId note: https://open.dingtalk.com/document/orgapp/common-errors |
| D3 | Current user | GET `https://api.dingtalk.com/v1.0/contact/users/me` | header `x-acs-dingtalk-access-token` | `unionId`, `openId`, `nick`… | 404 `invalidParameter.user.notFound` | https://open.dingtalk.com/document/orgapp/dingtalk-retrieve-user-information |
| D4 | App token (internal app) | POST `https://api.dingtalk.com/v1.0/oauth2/accessToken` | JSON `appKey`, `appSecret` | `accessToken`, `expireIn` (7200 s; cache, refresh early, do not call frequently) | 400 `invalidClientIdOrSecret` | https://help.dingtalk.io/zh/open/development/obtain-the-access-token-of-an-internal-app.md (official mirror; the open.dingtalk.com page is the legacy `gettoken` one: https://open.dingtalk.com/document/orgapp/obtain-orgapp-token) |
| D5 | unionId → userId | POST `https://oapi.dingtalk.com/topapi/user/getbyunionid?access_token=` | `unionid` | `errcode`, `result.userid`, `result.contact_type` | `60121` 未找到对应员工, `-1` busy | https://open.dingtalk.com/document/orgapp/query-a-user-by-the-union-id |
| D6 | Member detail (membership) | POST `https://oapi.dingtalk.com/topapi/v2/user/get?access_token=` | `userid`, `language` | `errcode`, `result.userid`, `result.unionid`, … | `33012`, `400002`, `-1` documented on page; `60121` 找不到该用户 = left / pending / never accepted or token from another org | https://open.dingtalk.com/document/orgapp/query-user-details ; 60121 meaning: https://open.dingtalk.com/document/orgapp/common-errors |
| — | Rate limits | 40 calls/s per app per API (`90018`), global `90002`; new API `403 Forbidden.AccessDenied.QpsLimitFor*`, `429 system.busy` | — | — | all treated as "unknown" | https://open.dingtalk.com/document/orgapp/invocation-frequency-limit ; https://open.dingtalk.com/document/orgapp/server-api-error-codes-1 |

**Departure rule.** Only `errcode == 60121` from D6 counts as gone. Everything else counts as unknown: HTTP ≠ 200, timeout (8 s), network error, any other errcode (including `33012`, `50002` out of scope, rate limits), malformed JSON, missing fields, a `userid` mismatch or a `unionid` mismatch. Unknown never changes an account.

## 3. Flows

```mermaid
sequenceDiagram
  participant B as Browser
  participant C as Centre
  participant L as login.dingtalk.com
  participant A as api/oapi.dingtalk.com
  B->>C: POST /v1/lmc/dingtalk/login/start (or bind/start with Bearer)
  C-->>B: {authorizeUrl} + Set-Cookie lmc_dingtalk_nonce (HttpOnly, Lax, 10 min)
  B->>L: authorize (state)
  L-->>B: 302 → ORIGIN/v1/lmc/dingtalk/callback?authCode&state
  B->>C: GET callback (nonce cookie)
  C->>C: consume state once (hash(state)+hash(nonce), not expired)
  C->>A: D2 user token → D3 unionId; corpId must match
  C->>A: D6 membership (login) / D5+D6 (self-bind)
  C-->>B: 200 HTML meta-refresh → returnPath?dingtalk=<result> (+ lmc_session on login)
```

- The callback answers with a same-origin HTML hop instead of a 302. The next navigation is therefore not cross-site initiated, so the `SameSite=Strict` session cookie applies. Headers: `Referrer-Policy: no-referrer` (the URL holds the auth code), `CSP default-src 'none'`, `no-store`.
- `returnPath` must be a same-origin relative path, not `//…`, not `/v1/…`, with no whitespace or backslash. Anything else falls back to `/`.
- A self-bind state stores `sha256(Bearer token)`. At callback time that web login must still exist, be unexpired and belong to the same enabled account, otherwise the result is `session_expired`.

## 4. State machine (per account)

```mermaid
stateDiagram-v2
  [*] --> Unbound
  Unbound --> Bound: self-bind (OAuth) / admin bind (userId)
  Bound --> Unbound: admin unbind / self unbind (only while password sign-in allowed, or role=admin)
  Bound --> Offboarded: D6 says 60121 (sync or login), role≠admin, enabled
  Offboarded --> Bound: admin "restore" (enable + clear marker)
  Offboarded --> Offboarded: sync/login never auto-restores
```

- **Offboarded** means `Account.enabled=false` and `LmcDingtalkBinding.offboardedAt` set. Suspension runs one `accessTransaction`: disable, `accessVersion+1`, delete every `LmcLogin`, consume pending terminal pairing, set the marker, then write the audit row `dingtalk.offboarding.suspend`. After commit it emits `authRevocations('user')`, which disconnects live sockets.
- **Restore** enables the account and clears the marker, then writes the audit row `dingtalk.offboarding.restore`. The binding stays. If the person is still missing from DingTalk, the next check suspends the account again; the UI warns about this (see pending decision P-3).
- **Bulk brake**: if one sync run sees more than `max(3, floor(20% × checked))` members gone, it suspends nobody. It writes `dingtalk.sync.aborted` instead. This protects against a wrong Corp ID or app turning everyone into 60121.

## 5. Data model (additive migration `202612120001_dingtalk_login`)

| Table | Columns | Keys |
|---|---|---|
| `LmcDingtalkBinding` | `accountId` (PK, FK→Account ON DELETE CASCADE), `corpId`, `unionId`, `userId`, `boundById`, `createdAt`, `lastCheckedAt?`, `offboardedAt?` | PK accountId (one identity per account); UNIQUE `unionId` (one account per identity); UNIQUE `(corpId,userId)` |
| `LmcDingtalkLoginState` | `stateHash` (PK), `nonceHash`, `purpose` (`login`/`bind`), `accountId?`, `loginHash?`, `returnPath`, `expiresAt`, `consumedAt?`, `createdAt` | INDEX `expiresAt` (purged after 1 h) |

The migration has no `ALTER` on existing tables and uses `utf8mb4_bin`, like the other LMC tables, so `unionId` stays case-sensitive. `Account` gets only a Prisma relation field and no column.
Settings live in `DATA_DIR/lmc-dingtalk.json` (mode 0600), the same pattern as the onboarding and member-policy stores: `enabled`, `allowPasswordLogin`, `appKey`, `corpId`, `appSecretSealed` (HKDF(`LMC_MASTER_KEY`, "lmc-dingtalk-v1") + AES-256-GCM + AAD), `syncIntervalMinutes`. If the file is corrupt or the master key is wrong, the feature stays off.

## 6. Endpoints and authorization matrix

All endpoints answer `Cache-Control: no-store` and reject a foreign `Origin`. Request bodies use strict zod schemas (unknown keys ⇒ 400). The error body is `{error, code}` with a fixed message and never contains secrets or tokens.

| Endpoint | Anonymous | Member / co_admin | Admin | When feature off |
|---|---|---|---|---|
| `GET/PUT /v1/lmc/dingtalk/config` | 401 | 403 | ✔ (secret write-only) | ✔ for admin (needed to switch on); 404 if multi-account off |
| `POST /v1/lmc/dingtalk/login/start` | ✔ (Origin must equal, 30/15 min/IP) | ✔ | ✔ | 404 `not_enabled` |
| `GET /v1/lmc/dingtalk/callback` | ✔ (state+nonce, 30/15 min/IP) | ✔ | ✔ | 404 `not_enabled` |
| `GET /v1/lmc/dingtalk/me` | 401 | ✔ self | ✔ self | 404 |
| `POST /v1/lmc/dingtalk/bind/start` | 401 | ✔ self only (20/15 min/account) | ✔ self | 404 |
| `DELETE /v1/lmc/dingtalk/me/binding` | 401 | ✔ self, only while password sign-in allowed, else 403 `unbind_requires_admin` | ✔ self | 404 |
| `GET /v1/lmc/dingtalk/bindings` | 401 | 403 | ✔ | 404 |
| `PUT/DELETE /v1/lmc/dingtalk/bindings/:accountId` | 401 | 403 | ✔ | 404 |
| `POST /v1/lmc/dingtalk/bindings/:accountId/restore` | 401 | 403 | ✔ | 404 |
| `POST /v1/lmc/dingtalk/sync` | 401 | 403 | ✔ | 404 |

Changed existing endpoints (no change while off):

- `GET /v1/lmc/setup/status` adds `loginMethods: {dingtalk: true, password: <allowPasswordLogin>}` only while active.
- `GET /v1/lmc/accounts/me` adds `capabilities.dingtalkLogin: true` only while active.
- `POST /v1/lmc/login` calls the original `lmcAuth.login` while inactive. While active it calls `loginWithGate`. The gate runs only after the password has verified, and answers 403 `password_login_disabled` for a bound non-admin when password sign-in is off.

"Admin" means role `admin`. `co_admin` is treated as a member here (see P-1).

## 7. Zero-impact argument (feature off)

1. Activation requires `multiAccountEnabled()`, the stored admin switch and complete credentials. A home centre has no `lmc-dingtalk.json`, so `enabled=false`; env presets alone do not switch it on. Tests: unit "stays off with env presets alone".
2. Login: while inactive, `/v1/lmc/login` runs the untouched `lmcAuth.login` call. The pre-existing `loginRateLimit.test.ts` (which mocks only `login`) passes. `setup/status` and `accounts/me` bodies are byte-identical: IT asserts the exact string `{"needsSetup":false,"tokenRequired":false}` and the exact capabilities key list.
3. Scheduler: `reconcileScheduler()` creates no timer while inactive (`schedulerMinutes()==0`). No DingTalk call happens: the simulator recorded zero calls.
4. New endpoints answer 404 `not_enabled`. The admin config endpoints answer only to admins and change nothing until saved.
5. Front end: the login page and prompt read capability fields that are absent when off. No new request is made: the prompt, settings group and member controls fetch only when `capabilities.dingtalkLogin` is true. The result handler only reads the URL.
6. Database: the migration only creates two tables, verified by checksums of existing tables before and after (§9).

## 8. Owner checklist: creating the DingTalk app (the hub does this; this branch creates nothing)

1. **App type**: DingTalk developer console → enterprise internal development → create an **enterprise internal app** (企业内部应用). H5 micro-app or web app with "login" capability enabled.
2. **Credentials**: in Basic info / Credentials, copy the **Client ID (AppKey)** and **Client Secret (AppSecret)**. Copy the **CorpId** from the developer console home page or org info. Enter all three in Yulor under Settings → Account → DingTalk sign-in. The secret field is write-only.
3. **Redirect URL** (Development config → Security settings → redirect URL / callback domain). Register exactly what the Yulor panel shows as "Redirect URL":
   - LAN first: `http://<LAN-IP-or-host>:<port>/v1/lmc/dingtalk/callback`, which must equal `LMC_PUBLIC_ORIGIN` + path. Example placeholder: `http://192.0.2.10:4193/v1/lmc/dingtalk/callback`.
   - Public later: `https://<public-domain>/v1/lmc/dingtalk/callback`. Change `LMC_PUBLIC_ORIGIN` and re-register the redirect URL; no code change.
   - **Caveat**: the centre currently refuses to start with a non-loopback `http:` `LMC_PUBLIC_ORIGIN` (`routes.ts`: "Public LMC origin requires HTTPS"). A LAN `http://` private-address origin therefore needs either a LAN HTTPS endpoint or a decision on that existing rule (P-6). Whether DingTalk accepts an `http://` private-IP redirect is not verified (P-7).
4. **Permissions to request** (Permission management):
   - Personal contact information read (`Contact.User.Read`, 通讯录个人信息读权限) → D3.
   - Member information read (`qyapi_get_member`, 成员信息读权限) → D5, D6.
   - Basic enterprise API permission (`qyapi_base`) → D4 (granted by default).
   - **Not needed**: mobile number, email, department or org-wide user lists.
5. **Permission scope**: set the contacts authorization scope to **all employees**, or at least everyone who will be bound. Otherwise D6 returns `50002` (out of scope); Yulor treats that as unknown and never suspends.
6. **Publish** the app version so members can authorize it.
7. In Yulor: enable the switch, then bind the members. Turn **Allow password sign-in** off only after the members are bound.

## 9. Verification performed (branch state, 2026-12-12)

- Server: `cd packages/lmc-server && npx tsc --noEmit` → exit 0; `npx tsc --noEmit -p tsconfig.build.json` → exit 0.
- App: `cd packages/lmc-app && npx tsc --noEmit` → exit 0.
- Server unit + contract: `npx vitest run sources/lmc/access/dingtalk` → 26 passed. The integration spec is skipped unless opted in.
- Server integration on a throwaway MySQL 8.4.11 (loopback, `*_dingtalk_test`): `LMC_DINGTALK_INTEGRATION=1 DATABASE_URL=mysql://root@127.0.0.1:<port>/lmc_dingtalk_test npx vitest run sources/lmc/access/dingtalk` → 32 passed (26 + 6).
- Server full suite with the CI env from `.github/workflows/server.yml` against the same throwaway DB → 62 files passed, 3 skipped; 316 tests passed.
- App: `npx vitest run sources/sync/apiDingtalk.spec.ts sources/text/lmcTranslations.test.ts` → 11 passed.
- App full suite: `npx vitest run` → 327 files passed, 8 failed, 1 skipped; 2,719 tests passed, 16 failed. Those 8 files and 16 tests fail identically on the base commit `b3a7c71`, checked by stashing the branch's changes and rerunning the same files: `AgentGoalBar`, `HomeHeader`, `MultiTextInput.web`, `bodyLineHeight`, `SettingsSelect`, `UsageDialog`, `LmcSettingsDialog`, `dialogAppearance`. One branch-only regression, `AccountMenu.test.ts`, was found this way and fixed: the admin-dialog fallback is now imported lazily.
- Migration: (a) empty DB: `prisma migrate deploy` applies all 11 migrations; (b) previous-release DB: 10 migrations applied, rows seeded (3 accounts, a login, an audit), then upgraded. `CHECKSUM TABLE Account, LmcLogin, LmcAccessAudit` were identical before and after, and `prisma migrate diff --from-url … --to-schema-datamodel …` reported no drift.
- Negative controls. Each was mutated, run, observed to fail, then reverted:
  - NC1: drop `consumedAt: null` in `consumeState` → IT replay fails.
  - NC2: skip the suspension in sync → unit and IT offboarding fail.
  - NC3: remove the password gate → IT password switch fails.
  - NC4: ignore the nonce → unit cross-browser state fails.

## 10. Tasks

| T-ID | R-IDs | Result | Status |
|---|---|---|---|
| T-01 | R-19 | Endpoint verification (§2) | done |
| T-02 | R-15 | Prisma models + additive migration, verified on empty and populated DBs | done |
| T-03 | R-01..03 | Config store, sealed secret, env presets, admin config API | done |
| T-04 | R-04..09, R-18 | OAuth start/callback, state+nonce, corp check, login issuance | done |
| T-05 | R-07, R-10 | Self-bind via OAuth, admin bind by userId, unbind | done |
| T-06 | R-13 | Server-enforced password gate | done |
| T-07 | R-14 | Membership check (sync + at login), suspension, restore, bulk brake, scheduler | done |
| T-08 | R-11, R-12, R-17 | Login page, bind prompt, personal settings, admin panel, member management, 11 locales | done (no real-browser pass) |
| T-09 | all | Tests and negative controls | done |

## 11. Pending decisions (implemented the most conservative option; Owner to confirm)

- **P-1 Who counts as "admin"**: only role `admin` keeps password sign-in and is exempt from offboarding suspension. `co_admin` is treated like a member. The alternative is to include `co_admin`.
- **P-2 Login when DingTalk is unsure**: if D6 is ambiguous at sign-in, the login is **refused** (`status_unknown`) and nothing changes. The alternative is to allow it, since OAuth already proved the user is in the organisation.
- **P-3 Restore semantics**: restore keeps the binding, so a still-absent person is suspended again at the next check (the UI says so). The alternatives are to unbind on restore, or to exempt the account from checks.
- **P-4 Bulk brake threshold**: currently `max(3, 20%)` per run. The number needs a decision.
- **P-5 60121 ambiguity**: DingTalk also returns 60121 for "pending / not yet accepted". Bound accounts were verified active at binding time, so this is treated as gone. Confirm.
- **P-6 HTTP LAN origin**: the existing centre-wide rule refuses a non-loopback `http:` public origin. This branch does not touch that rule.
- **P-7 DingTalk accepting http/private-IP redirects**: not verified; needs a check while creating the app.
- **P-8 Self-unbind**: allowed only while password sign-in is allowed, otherwise admin only. This prevents members from escaping DingTalk-only sign-in.
- **P-9 Multi-account requirement**: the feature is unavailable in single-account mode, because admin and member roles do not exist there.
- **P-10 Admin binding input**: the admin enters the member's DingTalk `userId` (staff ID in the org). There is no contact search, which would need broader permissions.
- **P-11 Session lifetime**: DingTalk sign-in issues the same 30-day web session as password sign-in. Leavers are cut off within one check interval (default 30 min), not instantly.
- **P-12 API host**: China endpoints `api.dingtalk.com` / `oapi.dingtalk.com` are hard-coded. The international mirror uses `api.dingtalk.io`; making the host configurable is deferred.
- **P-13 Membership check frequency × size**: one D6 call per bound member per run, sequentially. This is fine for hundreds of members; batching is deferred.

## 12. Not covered yet

- Real DingTalk integration (no app or credentials exist; every DingTalk call is simulated behind an injected `fetch`).
- Real-browser acceptance of the login page, bind prompt, settings and member management at wide and narrow widths, light and dark.
- Real-browser confirmation that the `SameSite=Strict` session cookie set on the callback hop is used by the next page.
- Deployment, version bump, changelog (out of scope by instruction).
