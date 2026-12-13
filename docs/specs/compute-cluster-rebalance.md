# Compute Cluster Dynamic Balance & Millisecond Session Rebalance (v2.9.0 / Agent 1.2.264)

## 1. Goals & Invariants

1. **Admin-controlled node participation**: Every host machine has an explicit scheduling mode: `pinned` (default, unchanged) or `cluster` (participates in dynamic compute cluster balancing).
2. **Simplified member authorization**: Administrators can grant a member **Cluster Access** (`clusterAccess: { enabled, engines }`) plus model/effort policy without binding individual machines one by one. Adding a new host and marking it `cluster` immediately expands capacity and portable SSH coverage for all cluster-enabled members. Existing pinned-machine grants remain 100% compatible.
3. **Multi-factor dynamic balance**: Both new cluster sessions and idle existing cluster sessions rebalance across healthy cluster hosts based on subscription pool quota headroom (`seven_day` + `five_hour`), subscription pool & machine concurrency, and host memory — preventing uneven quota burn across hosts.
4. **3D Fault Isolation & Failover (`machine × engine × subscriptionPool`)**:
   - Host heartbeat drop or start failure trips only `machine:<machineId>`.
   - Single-CLI crash/unavailable trips only `engine:<machineId>:<engine>`.
   - Subscription auth 401 / quota exhaustion / rate-limit trips only `pool:<engine>:<poolId>` (never taking down healthy sibling engines on the same host).
5. **Millisecond-level turn-end incremental sync + monotonic `leaseEpoch` fencing**:
   - On turn completion (idle boundary), cluster-managed sessions asynchronously push **only incremental bytes/steps** encrypted with the session's own 32-byte `dataEncryptionKey` to the server vault (`DATA_DIR/cluster-sync/<sessionId>/`).
   - Monotonic `leaseEpoch` prevents split-brain writes from stale runners (409 `stale_lease`).
   - On failover or quota rebalance, the target host pulls the encrypted vault manifest/chunks over LAN in milliseconds, restores the native CLI thread locally, and resumes seamlessly under the **exact same Yulor session ID** (gracefully falling back to transcript resume if native thread is unavailable).
6. **Zero DB schema migration**: All new server state lives in atomic `0600` JSON stores (`lmc-cluster.json`, `lmc-member-policies.json`, `lmc-onboarding.json`) and encrypted chunk files under `DATA_DIR/cluster-sync/`.
7. **Agent `1.2.264` bonus fix**: `claudeTrust.ts` normalizes backslashes to forward slashes on `win32` so Windows `~/.claude.json` `projects` keys match Claude Code 2.1.346+.

---

## 2. Data Model & Stores

### 2.1 `DATA_DIR/lmc-cluster.json` (`packages/lmc-server/sources/lmc/access/clusterStore.ts`)

```ts
export const MACHINE_CLUSTER_MODES = ['pinned', 'cluster'] as const;
export type MachineClusterMode = (typeof MACHINE_CLUSTER_MODES)[number];

export interface ClusterMachineConfig {
    mode: MachineClusterMode;
    updatedAt: string;
    updatedBy?: string;
}

export interface ClusterSettings {
    /** Rebalance idle cluster sessions when best peer beats current host by >= delta and current is pressured. */
    rebalanceIdleSessions: boolean;
    /** Quota % below which a host is considered quota-pressured (default 20). */
    lowQuotaFloorPct: number;
    /** Peer quota % required before triggering proactive quota rebalance (default 45). */
    rebalancePeerMinQuotaPct: number;
    /** Minimum score advantage required to move a healthy idle session (default 18). */
    rebalanceScoreDelta: number;
}
```

- Strict Zod validation, atomic `0600` temp-file + `renameSync`, corruption-safe `readStateForMutation` (refuses overwrite with HTTP 500 `cluster_store_corrupt` if JSON is unreadable).
- Default mode for every machine is `'pinned'`.
- Cluster machines automatically qualify as portable SSH hosts (`isPortableSshHostRole` / `portable: true` in `listAccessiblePortableHosts`).

### 2.2 Member Policy Extension (`packages/lmc-server/sources/lmc/access/memberPolicies.ts`)

Add optional `clusterAccess` to `MemberGovernancePolicySchema`, `MemberGovernancePolicyPatchSchema`, and `EffectiveMemberPolicy`:

```ts
export const MemberClusterAccessSchema = z.object({
    enabled: z.boolean(),
    engines: z.array(z.enum(['claude', 'codex', 'agy'])).max(3),
}).strict();
```

- Normalized: deduplicated engines; when `enabled === false`, effective `engines` is `[]` (or preserved cleanly in stored form while `effectivePolicy.clusterAccess` exposes `{ enabled: false, engines: [] }`).
- Fail-closed default when omitted: `{ enabled: false, engines: [] }`.
- Also supported in `OnboardingPresetSchema` (`policy.clusterAccess`) and `ApproveMemberBodySchema` so admins can onboard/approve members directly into the dynamic cluster!

### 2.3 Authorization Semantics (`deviceRuns.ts`)

In `requireMachineExecution(tx, actorId, machineId, engine)`:
1. Existing owner check and explicit `lmcResourcePolicy` grant check remain unchanged.
2. **Cluster fallback authorization**: if actor has no explicit grant on `machineId`, check:
   - `actor.enabled === true`
   - `clusterStore.getMachineMode(machineId) === 'cluster'`
   - `machine.dataEncryptionKey != null` and `machine.accountId !== actorId`
   - Machine's owner account is an enabled `admin` (`account.role === 'admin' && account.enabled === true`)
   - Actor is either an enabled `admin` OR `resolveEffectiveMemberPolicy(actorId, actor.role).clusterAccess.enabled === true`
   - If `engine` is specified (and actor is not `admin`), `clusterAccess.engines.includes(engine)` MUST hold; otherwise throw `403 engine_forbidden`.
3. `GET /v1/lmc/shared-machines`:
   - Merges explicit pinned grants AND accessible `cluster` machines (for cluster-enabled members).
   - Adds optional fields per machine entry:
     - `clusterMode: 'pinned' | 'cluster'`
     - `accessSource: 'grant' | 'cluster' | 'both'`
   - Also adds top-level optional `cluster` summary:
     ```ts
     cluster?: {
         enabled: boolean;
         allowedEngines: SharedMachineEngine[];
         onlineNodeCount: number;
         totalNodeCount: number;
         availableEngines: SharedMachineEngine[];
         modelCatalogs?: Partial<Record<SharedMachineEngine, unknown>>;
     }
     ```

---

## 3. 3D Circuit Breaker & Dynamic Scoring (`clusterScheduler.ts`)

### 3.1 Breaker Dimensions & Cooldowns

```ts
export type ClusterBreakerScope = 'machine' | 'engine' | 'pool';
export type ClusterHealthSignalKind =
    | 'host_unreachable'
    | 'start_failed'
    | 'concurrency_limit'
    | 'cli_unavailable'
    | 'auth_failed'
    | 'quota_exhausted'
    | 'rate_limited'
    | 'recovered';
```

Keys:
- `machine:<machineId>` — tripped by `host_unreachable` (60s), `start_failed` (45s), `concurrency_limit` (30s).
- `engine:<machineId>:<engine>` — tripped by `cli_unavailable` (120s).
- `pool:<engine>:<poolId>` — tripped by `rate_limited` (90s), `quota_exhausted` (600s), `auth_failed` (900s).
- `recovered` clears the matching scope immediately.
- Expired breakers auto-clear (half-open on next probe).

### 3.2 Pure Scoring Function `selectClusterHost(input)`

Hard filters (candidate excluded if any fails):
1. `mode === 'cluster'`
2. `active === true` (heartbeat fresh `< 90s`)
3. `cliAvailability[engine] === true`
4. No active breaker on `machine:<id>`, `engine:<id>:<engine>`, or (if `poolId` present) `pool:<engine>:<poolId>`
5. Concurrency headroom: if `maxMachineTotal > 0 && activeMachineTotal >= maxMachineTotal` -> exclude; if `maxSharedAccount > 0 && activeAccountOnMachine >= maxSharedAccount` -> exclude.
6. Explicit `modelMode` compatibility (if requested and non-`default` and machine has non-empty catalog for `engine`): prefer matching machines (only exclude if at least one matching candidate exists).
7. Hard memory floor: exclude `< 512 MiB` available RAM when another candidate has `>= 512 MiB`.

Composite score (0–100, deterministic tie-break by lowest `poolActive`, lowest `machineActive`, then lexical `machineId`):
- **Quota score (weight 0.45)**:
  - `quotaScore = 0.65 * sevenDayRemainingPct + 0.35 * fiveHourRemainingPct` (or whichever window is present; defaults to `50` when unknown).
- **Concurrency balance score (weight 0.30)**:
  - `loadScore = 100 / (1 + poolActiveSessions * 0.5 + poolBusyRequests * 0.4 + machineActiveSessions * 0.35)`
- **Memory score (weight 0.15)**:
  - `memScore = totalBytes > 0 ? clamp((availableBytes / totalBytes) * 100, 0, 100) : 50`
- **Stability / Affinity bonus (weight 0.10, +12 max for existing idle session)**:
  - Applied ONLY to `currentMachineId` when healthy and NOT quota-pressured (`currentQuota >= lowQuotaFloorPct` or no peer has `>= rebalancePeerMinQuotaPct`).

Rebalance trigger (`shouldRebalanceClusterSession`):
- Always rebalance if `currentMachineId` fails ANY hard filter (offline, breaker tripped, CLI missing, concurrency full).
- Otherwise rebalance if `rebalanceIdleSessions === true` AND:
  - (`currentQuota < lowQuotaFloorPct && bestPeerQuota >= rebalancePeerMinQuotaPct`) OR
  - (`bestPeer.score - current.score >= rebalanceScoreDelta`).

---

## 4. Millisecond Turn-End Incremental Sync & `leaseEpoch`

### 4.1 Server Vault (`packages/lmc-server/sources/lmc/access/clusterSessionSync.ts`)

Directory: `join(DATA_DIR, 'cluster-sync', safeSessionId)`.
All payload bytes are **client-encrypted AES-256-GCM** using the session's own 32-byte `dataEncryptionKey` (the server never sees plaintext CLI history).

Manifest `meta.json`:
```ts
export interface ClusterSyncChunkMeta {
    seq: number;
    kind: 'full' | 'append' | 'agy-steps';
    byteOffset: number;
    byteLength: number;
    compressedBytes: number;
    ivBase64: string;
    authTagBase64: string;
    sha256: string;
    createdAt: number;
}

export interface ClusterSessionVaultMeta {
    schemaVersion: 1;
    sessionId: string;
    accountId: string;
    engine: 'claude' | 'codex' | 'agy';
    leaseEpoch: number;
    ownerMachineId: string;
    nativeSessionId: string;
    codexRelPath?: string;
    headSeq: number;
    headByteOffset: number;
    lastStepIdx?: number;
    updatedAt: number;
    chunks: ClusterSyncChunkMeta[];
}
```

Security & Resource Caps:
- `SAFE_SESSION_ID = /^[\w-]{1,191}$/`, strict path containment check (`isPathInsideDir`).
- Single push cap: `4 MiB` base64-decoded ciphertext (`8 MiB` for `full` snapshot).
- Per-session vault cap: `64 MiB`; max `32` incremental chunks before asking client for compacted `full` snapshot (`needsCompaction: true`).
- `leaseEpoch` fencing: `push` with `leaseEpoch < vault.leaseEpoch` returns `409 { code: 'stale_lease', currentLeaseEpoch }`.
- `advanceLease(sessionId, newMachineId)` atomically increments `leaseEpoch` before dispatching target host so old host writes are fenced immediately.

### 4.2 HTTP API Contract (`packages/lmc-server/sources/lmc/access/clusterRoutes.ts`)

All routes enforce `Origin` check, `Cache-Control: no-store`, strict Zod schemas, and fail-closed server-side auth:

| Method & Path | Auth | Purpose |
|---|---|---|
| `GET /v1/lmc/cluster/overview` | `web`, `device` | Admin/co-admin: full node list (`clusterMode`, load, quota, breakers, settings). Member: sanitized cluster summary (`enabled`, `allowedEngines`, `onlineNodeCount`, `availableEngines`, `modelCatalogs`). |
| `PUT /v1/lmc/machines/:id/cluster-mode` | `web`, `device` (admin or machine owner) | Body `{ mode: 'pinned' \| 'cluster' }`. Updates mode, audits `machine.cluster_mode.update`, notifies accounts. |
| `PATCH /v1/lmc/cluster/settings` | `web` (admin only) | Updates `ClusterSettings` (`rebalanceIdleSessions`, thresholds). |
| `POST /v1/lmc/cluster/breakers/reset` | `web` (admin only) | Body `{ key?: string }` (omitted resets all). Clears tripped circuit breakers. |
| `POST /v1/lmc/cluster/health-signal` | `device`, `session` | Reports 3D fault/recovery signal. Strictly verifies caller owns `machineId` (for `device`) or matches `runtimeScope.machineId` (for `session`). |
| `POST /v1/lmc/cluster/runs` | `web`, `session` | Dynamically selects best healthy cluster host for `{ requestId, engine, title?, project?, modelMode?, effortLevel?, permissionMode?, fastMode?, hubSessionId?, preferredMachineId? }`, syncs portable SSH, creates session (`clusterManaged: true`, `clusterLeaseEpoch: 1`), dispatches with up to 2 automatic failover retries across remaining healthy nodes. Returns `{ sessionId, state, machineId, machineName, leaseEpoch }`. |
| `POST /v1/lmc/runtime/:id/rebalance` | `web` (session owner with `send` or admin) | Rebalances an idle cluster-eligible session to the optimal healthy node (or explicit `targetMachineId` for admin), stops idle runner if needed, advances `leaseEpoch`, updates `lmcDeviceRun` + session metadata, dispatches on target host. Returns `{ type: 'success', sessionId, machineId, previousMachineId, leaseEpoch, reason }`. |
| `POST /v1/lmc/cluster/sync/:sessionId/push` | `session`, `device` | Pushes encrypted incremental turn chunk (`leaseEpoch`, `engine`, `nativeSessionId`, `codexRelPath?`, `kind`, `byteOffset`, `byteLength`, `lastStepIdx?`, `ivBase64`, `authTagBase64`, `sha256`, `ciphertextBase64`). Enforces session ownership & `leaseEpoch`. |
| `GET /v1/lmc/cluster/sync/:sessionId/pull` | `device`, `session` | Query `?sinceSeq=N`. Returns vault manifest + requested encrypted chunks (base64) for authorized host owner / session. |

### 4.3 Existing `/v1/lmc/runtime/:id/resume` Integration

When `/v1/lmc/runtime/:id/resume` is called on a shared `lmcDeviceRun`:
- Check if session is cluster-eligible (`metadata.clusterManaged === true` OR (`clusterStore.getMachineMode(run.machineId) === 'cluster'` AND member has `clusterAccess` for `run.engine`)).
- Evaluate `shouldRebalanceClusterSession`:
  - If current host is offline / breaker-tripped / concurrency-full OR significantly quota-imbalanced vs another healthy cluster node:
    - Seamlessly rebind `lmcDeviceRun` + `session.metadata` (`machineId`, `host`, `clusterLeaseEpoch`, `clusterRebalancedFrom`, `clusterRebalancedAt`, `clusterRebalanceReason`, remapped `path`), advance `leaseEpoch`, sync portable SSH, and dispatch to the new optimal node (with fallback retry if dispatch fails)!
  - Otherwise keep existing same-host resume path (zero churn).

### 4.4 `lmc-wire` `SharedRuntimeSchema` Extension

Optional additive fields (100% backward compatible):
```ts
clusterManaged: z.boolean().optional(),
clusterLeaseEpoch: z.number().int().nonnegative().optional(),
clusterSync: z.object({
    hasVault: z.boolean(),
    headSeq: z.number().int().nonnegative(),
    nativeSessionId: z.string().regex(SAFE_NATIVE_ID).optional(),
    codexRelPath: z.string().max(256).optional(),
}).optional(),
```

### 4.5 CLI Turn-End Incremental Sync & Materialization (`packages/lmc-cli`)

1. **`src/daemon/clusterTurnDeltaSync.ts`**:
   - For shared/cluster sessions (`run.clusterManaged === true` or `run.clusterLeaseEpoch > 0`):
     - `pushTurnDelta(...)`:
       - **Claude / Codex**: tracks `lastByteOffset` + first-256B head hash. Reads ONLY `[lastByteOffset .. fileSize]` (append chunk, usually 2–30 KiB), compresses (`gzipSync`), encrypts with session 32-byte key (`aes-256-gcm`), POSTs to `/v1/lmc/cluster/sync/:sessionId/push`. Falls back to `kind: 'full'` if file truncated/rotated or first sync.
       - **Antigravity**: queries `node:sqlite` (`DatabaseSync` readOnly) for rows with `idx > lastStepIdx` (or `VACUUM INTO` gzipped `kind: 'full'` snapshot on first sync / schema fallback), encrypts with session key, POSTs incremental delta.
       - Coalesced, non-blocking fire-and-forget at every turn end (`thinking: true -> false`), with best-effort final flush on graceful shutdown. On HTTP `409 stale_lease`, stops syncing immediately (fenced!).
     - `pullAndRestoreClusterSync(...)`:
       - Called in `sharedRuntimeHandler` right before spawning a resumed cluster session when `run.clusterSync?.hasVault` is true and local native thread is missing or stale.
       - Pulls encrypted chunks from `GET /v1/lmc/cluster/sync/:sessionId/pull`, verifies `sha256` + AES-256-GCM authTag with `run.key`, reconstructs the native file atomically inside the isolated member home directory (never outside member root; rejects `..` / symlinks!).
       - Graceful degradation: any restore error logs a warning and lets the session boot via Yulor transcript fallback without failing startup.
   - `reportClusterHealthSignal(...)`: non-blocking helper wired to auth/quota/rate-limit error paths to trip the 3D pool breaker on the server immediately.
2. **`src/claude/native/claudeTrust.ts` (Windows fix)**:
   - On `win32` (or injectable `platform` param for testing), normalize `\` to `/` in resolved trust paths so `~/.claude.json` `projects["C:/Users/..."]` matches Claude Code 2.1.346+ on Windows.

---

## 5. Frontend UX Contract (`packages/lmc-app`)

1. **API client (`sources/sync/apiCluster.ts`)**: typed wrappers for `GET /v1/lmc/cluster/overview`, `PUT /v1/lmc/machines/:id/cluster-mode`, `PATCH /v1/lmc/cluster/settings`, `POST /v1/lmc/cluster/breakers/reset`, `POST /v1/lmc/cluster/runs`, `POST /v1/lmc/runtime/:id/rebalance`. Also extend `apiAccounts.ts` types (`MemberClusterAccess`, `EffectiveMemberPolicy.clusterAccess`, `SharedMachineSummary.clusterMode` & `accessSource`, `fetchSharedMachines` returning optional `cluster`).
2. **Admin Settings → Devices (`DevicesUpgradePane.tsx`)**:
   - Collapsible header shows compact badge (`动态集群` / `Cluster` with accent tone when in cluster mode, alongside existing role/egress badges).
   - Inside each expanded device panel (for admin/owner): clean 2-option `SettingsSegmentedControl` **`固定机器` / `动态集群`** (`pinned` / `cluster`) with crisp 1-line explanation.
   - Compact **Compute Cluster Overview Card** at top of Devices pane (visible to admins/co-admins when >=1 machine exists): shows cluster node count (online/total), active pool load, and any tripped 3D breakers with a 1-click **"重置熔断"** button (using `accent.onBrand` / WCAG-safe tokens, zero emojis).
3. **Admin Members & Onboarding (`MemberGovernanceEditor.tsx` & `MembersDialog.tsx` & `PendingApprovalPanel.tsx`)**:
   - Add **"动态算力集群接入"** toggle + CLI engine chips (`Claude` / `Codex` / `Antigravity`) right above the individual pinned machine list (and in the Default Onboarding Preset & DingTalk Pending Approval panel!).
   - When Cluster Access is enabled, show a crisp summary hint ("成员新建会话将自动在所有集群节点间按额度与并发均衡调度，无需逐台勾机器；下方仅需为特殊固定机器单独授权").
   - Existing per-machine pinned grants stay cleanly collapsible/editable below.
4. **Member New Session Picker (`app/(app)/new/index.tsx`)**:
   - When the signed-in user has `clusterAccess.enabled` (or admin has `>= 1` cluster machine):
     - Insert a synthetic top picker option **`__cluster_auto__`** labeled **"动态算力集群 · 自动均衡"** (`Compute Cluster · Auto`) with live subtitle showing online node count & allowed CLIs.
     - For regular members with cluster access enabled and no owned machines, default `selectedMachineId` to `'__cluster_auto__'` automatically!
     - When `'__cluster_auto__'` is selected, available agents come from `cluster.availableEngines ∩ cluster.allowedEngines` and model catalogs come from `cluster.modelCatalogs`; sending calls `createClusterSession(...)` (`POST /v1/lmc/cluster/runs`), which returns the assigned `sessionId` and opens it seamlessly!
     - Admins can still pick either `'__cluster_auto__'` OR any specific pinned/cluster machine manually.
5. **Session Host / Rebalance Indicator (`SessionView.tsx` or `ChatHeaderView` subtle subtitle / status chip)**:
   - When `session.metadata?.clusterManaged` is true, display the active node name cleanly and, if `clusterRebalancedAt` is recent, show a quiet non-intrusive status hint (no popup spam, no emojis).
6. **11-Locale Copy (`sources/utils/lmc/v290Copy.ts`)**:
   - Full 11 locales (`zh-Hans`, `zh-Hant`/`zh-TW`, `zh-HK`, `zh-MO`, `zh-SG`, `en`, `ja`, `de`, `es`, `fr`, `ru`), zero CJK in Latin/ru/ja-non-kanji mismatches, zero emojis, `onBrand` WCAG contrast everywhere.
