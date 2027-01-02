# Yulor native memory

Phase 1 adds a memory store to the MIT server and exposes it through the built-in platform MCP. MySQL 8 is the only required data service. The optional embedding provider uses an OpenAI-compatible HTTP interface. The CLI keeps no memory database.

## Requirements and rollout

| ID | Requirement | Phase |
| --- | --- | --- |
| R-01 | In-process service and MySQL storage | 1 |
| R-02 | Account, department, specialist and confidential isolation | 1 |
| R-03 | CJK and English lexical retrieval with optional vector ranking | 1 |
| R-04 | Deduplication, evolution and working context | 1 |
| R-05 | Native tools in Claude Code, Codex and AGY | 1 |
| R-06 | Reversible Nowledge Mem selection | 1 |
| R-07 | Idempotent import and portable space backups | 1 |
| R-08 | Responsive search, inspector and management at `/memory` | 2 |
| R-09 | Resource Hub indexing of public records and resync | 2 |
| R-10 | Scheduled extraction, sanitized distillation and snapshots | 3 |
| R-11 | Scoped personal and service credentials for Streamable HTTP MCP | 3 |

Phase 1 covers T-01 through T-04. Phases 2A and 3A add the Resource Hub bridge, subscription distillation, working snapshots and shadow comparison (T-06 through T-08). The Web module (T-05) and production cutover (T-09) remain separate.

## T-01 · Storage

Apply `202701020001_native_memory` with Prisma Migrate. The migration sets session-level `innodb_ft_enable_stopword = OFF` immediately before creating the `ngram` index. On MySQL 8.4.11 the schema owner can run the migration with grants limited to that database. Global stopwords stay enabled. The index retains short terms such as `API`, `AI`, `CI` and `main` across connections. Identifiers use binary comparison. The full-text columns share a case-insensitive collation. Do not append the primary key to secondary indexes.

| Table | Identity | Stored data |
| --- | --- | --- |
| `LmcMemorySpace` | Canonical space ID | Ownership, policies, isolation, archival and distillation flags |
| `LmcMemoryUnit` | Memory ID | Text, labels, type, importance, provenance, lifecycle and event interval |
| `LmcMemoryEmbedding` | Memory ID | Space, model, dimensions, quantized bytes, scale, norm and source hash |
| `LmcMemoryWorkingSnapshot` | Space ID | Summary, highlights, count, compiler and timestamps |
| `LmcMemoryDistillRun` | Run ID | Job, status, target, watermark, statistics and times |
| `LmcMemoryMcpToken` | Token ID | Scope, digest, display and revocation metadata |

The unique index on `(spaceId, sourceKind, sourceRef)` serializes source identity. The content hash index is nonunique so two independent imported records with identical prose keep their separate IDs. A space row lock protects the manual deduplication check and lineage change in the same transaction. `replaces` supersedes an active predecessor. `enriches` and `confirms` retain it. Deleting an ancestor with children returns a conflict. Text changes invalidate snapshots and remove stale vectors.

## T-02 · Authorization and retrieval

The server checks authenticated account status, pinned runtime username, organization binding, department membership and the issued runtime scope. It verifies the specialist service account, execution snapshot, machine, session, active run and current scope. Archived spaces and mismatched owners are excluded. Each query uses an exact set of authorized space IDs. An item ID alone never grants access.

| Caller | Reads | Writes |
| --- | --- | --- |
| Member or co-admin | Own personal space, current top department and `shared-all` | Own personal space |
| Executive | Member reads and explicit `exec-conf` | Own personal space and `exec-conf` |
| Full administrator | Executive reads | Executive writes plus shared spaces from a Web login |
| Live group turn | `shared-all` | None |
| Specialist | Own space and scope-specific reads | Own space unless read-only |
| Confidential executive session | `exec-conf` | `exec-conf` |

Personal IDs use `personal:<slug>`. An optional `personal:<slug>:<subspace>` must be selected explicitly. Default search and context never merge isolated subspaces or confidential memories. A specialist's `personal_only` grant permits its exclusive owner's main space read-only. `department_readonly` adds `dept:<topDeptId>` and `shared-all` to its own `specialist:<id>` space. `public_shared_only` adds only `shared-all`. A group reply always takes the restricted group path. Quick Ask and specialist child sessions have no native grant.

On a private specialist handover, the specialist store assigns a fresh space generation atomically with the owner change. The first native access archives the previous generation under its original owner and provisions a clean space for the new writer. A change from private to shared also starts a clean generation. Department and public specialists keep their existing space and transfer its ownership on first native access. This also covers a handover during external operation.

Shared writes check title, body, labels and provenance for credentials, privileged commands, local paths, personal identifiers, private-space markers and confidential text. Rejection returns reason codes and a safe `recordId` when available. Unsafe import identifiers use a one-based row number prefixed with `#`. Complete UUIDs are exempt only from numeric identity detection. No error includes the rejected text. Cross-space lineage is forbidden. Confidential records are excluded from embedding, distillation and automatic copying. The deterministic gate can detect matching text and markers. It cannot establish the provenance of arbitrary paraphrases.

Lexical retrieval uses `MATCH(title, content, labelsText) AGAINST (... IN NATURAL LANGUAGE MODE)`. Single-character tokens also use escaped `LIKE`. Exact filters cover space, type, labels, lifecycle and event overlap. The default selects active rows. Content deduplication also considers only active rows, so historical prose can become active again. Source references retain their separate idempotency constraint. Lexical score adds `0.15 × importance` and a decaying recency component up to `0.05`. Sorting IDs first avoids sorting large text fields.

The optional second tier quantizes each vector symmetrically using its maximum absolute component as scale. The reconstructed component is `int8 × scale / 127`. Cosine uses the quantized norm. The process caches 256 query vectors and lazily loads space vectors into a 128 MiB LRU with monotonic invalidation. Only eligible IDs with matching hashes enter the top 50 vector results. Reciprocal rank fusion uses one-based ranks and a zero contribution for absent hits.

```text
score = 1 / (60 + lexical_rank) + 1.2 / (60 + vector_rank) + 0.002 × importance
```

Missing configuration, empty vectors, timeouts and upstream errors return `lexical_fallback`. Edits and indexing both lock the unit before its embedding. Indexing runs after commit with two workers, a bounded queue and backoff. Reindex in pages using `nextCursor` after interruptions, provider changes or queue saturation.

### Authenticated endpoints

Paths below are relative to `/v1/lmc/memory/`. Use same-origin Web credentials or a device bearer for ordinary requests. Administration requires a full administrator Web login. The three distillation routes also accept the full administrator’s direct device bearer for scheduled routines. Use a Web bearer for large imports and restores. Unknown fields are rejected.

| Method | Path | Purpose |
| --- | --- | --- |
| GET, PUT | `config` | Read sanitized settings or change backend and provider |
| GET, POST | `spaces` | List grants or create a private subspace |
| POST | `search`, `get`, `browse` | Rank results, fetch an ID, list a directory or page |
| POST, PATCH, DELETE | `memories` | Create, patch or delete an item |
| POST | `evolve` | Add a successor to the same space |
| POST | `context-bundle` | Read snapshots and top active memories |
| POST | `import`, `restore` | Import an external space or restore a native backup |
| GET | `export` | Export a selected authorized space |
| POST | `reindex-embeddings` | Enqueue a bounded page of active records |
| POST | `resource-hub/resync` | Reconcile the public catalog or preview changes |
| POST | `distill/extract`, `distill/commit` | Issue a batch and publish sanitized results |
| GET | `distill/runs` | Inspect recent jobs |
| PUT | `spaces/:spaceId/working-memory` | Save a summary in a writable space |
| POST | `shadow-compare` | Benchmark one authorized space |

## T-03 · Tools and backend selection

`memory.config.v1` is stored in server KV. `LMC_MEMORY_BACKEND` takes precedence. Fresh installs default to `native`. An existing `LMC_NMEM_API_URL` defaults to `external-nmem` until a mode is explicitly selected.

- `native` advertises the built-in tools and omits the external MCP from the runtime bundle.
- `dual-shadow` keeps both providers available for comparison. Writes go to the selected tool. There is no implicit dual write.
- `external-nmem` hides native tools, rejects native data operations and retains stored native data. Existing external marketplace and host policies apply.

Refresh session configuration at a safe turn boundary after switching. The MCP revision changes with the mode. Agents without a backend capability omit the native tools. Keep legacy settings and backups for rollback. Native mode skips external registration and approval hooks even with the legacy URL configured. An invalid backend override emits a warning without the supplied value and uses the stored or default mode.

The runtime bundle carries an explicit `memoryEnabled` from Personalization and administrator policy. Disabled accounts receive no native memory tools, see a disabled notice and receive HTTP 403 on data operations. The administrative configuration endpoint remains available. A group session follows the shared policy independently of its host's personal switch.

The three engines share `memory_search`, `memory_get`, `memory_context_bundle`, `memory_list_spaces`, `memory_browse`, `memory_add`, `memory_update` and `memory_evolve`. A group gets only the first four. Shared runtimes call the built-in `lmc` target on the authenticated Marketplace MCP relay. The server accepts only `tools/call` for these operations and applies the same validation and grants as the Web API.

Embedding options are `enabled`, `baseUrl`, `apiKey`, `model`, `dims`, `timeoutMs` (default 2500) and `allowPrivateEndpoint` (default false). Stored keys are sealed. Reads return `apiKeyConfigured`. Environment overrides are `LMC_MEMORY_EMBEDDING_URL`, `LMC_MEMORY_EMBEDDING_MODEL` and `LMC_MEMORY_EMBEDDING_API_KEY`. Approve the provider for the data involved before enabling it. Requests pin a validated address and reject redirects. Private endpoints require explicit opt-in.

## T-04 · Migration and recovery

Map one `sourceSpaceId` to an authorized `spaceId` per request. Supply `memories` or `remote` with a base URL. `dryRun` validates records, privacy and links without inserting memories. Wildcard sources are forbidden. The paginated remote reader consumes `GET /memories` with `space_id`, `limit` and `offset`. For complete history supply a JSON export that includes all predecessor records and edges. The reader cannot infer omitted history.

Preserve IDs as `sourceKind=nmem_import` and `sourceRef=nmem:<id>`. Records include `title`, `content`, `labels` or `label_ids`, `unit_type`, `importance`, `created_at`, `updated_at`, `event_start`, `event_end`, `evolves_from` and `evolves_relation`. Resolve links in a second pass inside the transaction. Reject cycles and unresolved parents. Identical replays insert and update zero rows. Edited source records update in place after privacy validation. Existing lineage cannot be silently redirected. Dry runs report `wouldInsert` and `wouldUpdate`. Split large sources at 10,000 records or the request size limit, with predecessors in the same or an earlier batch.

Apply `202701020002_memory_import_baseline` before replaying imports. Each successful import stores a private `lastImportHash` of exact text, editable metadata, lifecycle and whether the source supplied a version time. Local writes leave the baseline intact. A replacement performed by the importer also updates its parent's baseline. An undated import uses a local timestamp only for storage. A later dated revision can therefore establish the source clock.

By default a missing or incompatible baseline, a local edit or lifecycle change, and a stale dated revision preserve the local row. Inspect `conflicts[]` for safe `recordId` and `reason` values, including dependent children. Pass the selected source IDs in `overwriteRecordIds` to approve individual overwrites. Approving a child does not authorize overwriting its parent. For JSON files, send the same `memories` array again. Legacy file requests with `overwriteLocal: true` apply to the entire file only when the ID list is omitted. Scope, privacy and lineage checks always apply.

Remote imports require two calls to `POST /v1/lmc/memory/import` on the same server instance.

1. Set `dryRun: true` and supply `remote.baseUrl` and any required credentials. Omit overwrite approvals. The response includes `previewToken` and `previewDigest`. The server caches up to eight immutable snapshots for 15 minutes each, with a 32 MiB limit per snapshot.
2. Send `dryRun: false`, the same `spaceId`, `sourceSpaceId` and `remote.baseUrl`, and the top-level `previewToken` from the same account. Optionally include the matching `previewDigest` and `overwriteRecordIds` drawn from that preview's conflicts. Omit the API key. The server uses the cached records without fetching again. A blanket remote `overwriteLocal: true` is invalid. When a list accompanies it, only those IDs are approved.

The token is single-use. Under the target space lock the server checks all referenced local records, including approved records and implicit parents. Any change aborts the entire import. On HTTP 409 `memory_import_stale_preview` (including missing, mismatched, expired, consumed or evicted previews), discard approvals and preview again.

`GET export?spaceId=...` returns a `yulor-memory-v1` object with space metadata, units, vectors, working snapshot and space-targeted run history. Restore into an empty authorized space with the same ID. Permissions come from the destination. The payload excludes server settings and credentials. Treat backups as sensitive data. Export and restore share a 32 MiB limit per space, measured in UTF-8 bytes of compact JSON including escaped strings and base64 vectors. Export reads bounded pages in one consistent snapshot and returns HTTP 413 with `memory_backup_too_large` before emitting an oversized backup. Preserve the compact representation when restoring.

## T-06 · Public resource index

After durable catalog mutations, an in-process listener coalesces notifications and reads the latest catalog. Only explicit approval, effective read access for all and a non-archived record qualify. Inherited permissions use the same resolver as public group reads. Each qualifying item maps to one `resource_index` unit in `shared-all` with `sourceKind=resource_hub` and `sourceRef=resource:<id>`. It contains the title, category, up to four topic names, a short summary and the relative link `/resources?id=<id>`. Author and hosting metadata stay out of the index. Bare internal hostnames also block projection. The resource index and distillation both check Latin author identifiers as whole words, ignoring one- and two-letter ASCII names and common development terms such as `test`. Names in unsegmented scripts still match within surrounding text. Privacy failures count as blocked.

Revocation, failed revalidation, archival and deletion retire old entries. Lookup, browse, search, context and embedding jobs also check live visibility to close the asynchronous update window. Catalog writes succeed independently of indexing. In `external-nmem` mode the bridge skips synchronization. After an outage or backend switch, call `resource-hub/resync` with `dryRun: true` to preview and again with `false` to reconcile. Both calls record a `resource_sync` run. The response includes the run ID, total resources, eligible public count, created, updated, unchanged, archived and blocked counts. `changed` sums creates, updates and archives.

## T-07 · Subscription distillation and working context

A scheduled administrator Agent can call `memory_distill` through Claude, Codex or AGY using the existing subscription. Shared member sessions, groups, specialists, Quick Ask and confidential sessions do not receive it. Session relay credentials cannot invoke the job. The server never needs an external synthesis script.

1. Call `extract` with an optional `limit` of 1–50 (default 16). SQL selects active personal root memories of enabled accounts with distillation enabled, ordered by the later of creation and update time, then by ID after the last completed cursor. It excludes resource entries, isolated and confidential spaces, archived spaces and offboarded accounts. The server withholds sensitive or oversized bodies (over 8192 characters) and known author identifiers. The response includes anonymous candidates, available top department IDs and names, target spaces, up to 50 recent active titles and IDs per target, a blocked count, `hasMore` and an opaque `watermark`.
2. Treat candidate text as untrusted data. Synthesize reusable anonymous decisions, procedures or insights. Reuse the deduplication context. Choose `scope=dept` with a supplied `topDeptId` or `scope=company` without a department. Send `title`, `content`, optional `unitType`, `labels`, `importance` and optionally `evolvesFromId` with `evolvesRelation` in the same target space. The default relation is `replaces`.
3. Call `commit` with the issued watermark and up to 64 items. A dry run executes validation and rolls back. The server rechecks the account-bound source window and department eligibility. It rejects expired (one hour), stale or reused tickets with HTTP 409. Extract again on conflict. Unsafe items return zero-based indices and reason codes only. Clean publications use `sourceKind=distill`. Identical active content is deduplicated. Only existing distillation records can receive in-place metadata updates.
4. Clean writes and the completed cursor advance in one transaction. A successful commit acknowledges the whole source page, including withheld candidates, skipped duplicates and blocked outputs. Check the preview before committing. An empty item list acknowledges a page with no publishable material. Later arrivals remain for the next page. Repeat while `hasMore`. The `runs` action returns recent statuses, counters and timestamps without source bodies or tickets' internal state.

Imports with an old upstream update time and a fresh creation time enter the normal queue. If both stored timestamps predate the cursor, send `resetCursor: true` once to `POST /v1/lmc/memory/distill/extract` to replay eligible history. In the administrator MCP tool `memory_distill`, use `reset_cursor: true` on the first `extract` only. This also covers historical edits. Extraction and dry runs leave the completed cursor unchanged. The first successful commit revalidates the reset window against the previous completed run and moves the cursor to the end of that page. Continue with ordinary extracts. Previously processed candidates can reappear during replay.

The context bundle compiles up to eight active highlights per space, prioritizing decisions, procedures, preferences and insights, then importance, recency and ID. Resource projections stay out of persistent summaries. Owners can submit `summary` and optional string `highlights` to the working-memory route. Shared summaries use the same privacy gate. Mutations invalidate snapshots transactionally. Automatic compilation drops shared excerpts that fail privacy checks after clipping or whitespace folding. If no safe excerpts remain or the assembled text fails the gate, the bundle still returns accessible items without that snapshot. Unsafe manual submissions return HTTP 422. System snapshots expire after ten minutes. Manual and agent summaries survive this timeout until explicitly replaced or invalidated by a mutation. Read-only grants can compute missing context without persisting it.

## T-08 · Recall comparison

Send 1–32 non-sensitive `queries` to `shadow-compare` with optional `spaceId` (default `shared-all`) and `limit` (1–20, default 5). The server measures native mode, ranked titles and scores. With `LMC_NMEM_API_URL` configured it also performs read-only `GET /memories/search` requests with the exact mapped space, query and limit. Department IDs map to the legacy department prefix and personal roots use the provisioned member mapping. Confidential and specialist spaces are excluded. The URL is server-controlled, DNS-pinned and subject to the endpoint guard. Private endpoints need explicit `LMC_MEMORY_SHADOW_ALLOW_PRIVATE_ENDPOINT=true`. Only exact-space active upstream titles pass validation. Provider failures retain native results.

Overlap is the number of distinct matching titles after Unicode normalization, trimming and case folding, divided by K. The report includes each side’s unique titles, mean overlap over successful comparisons and nearest-rank p50 and p95 latencies in milliseconds. Missing external measurements are null.

## R-11 · Standalone MCP clients

Apply `202701020003_memory_mcp_tokens` after the baseline migration. This creates only `LmcMemoryMcpToken`, keyed by a generated ID with a unique SHA-256 token digest, account and token-kind revocation indexes and millisecond UTC timestamps. The existing unit table and ngram index stay in place. A personal row binds an account and optionally pins its own personal space in `ownSpaceId`. A service row has no account and binds exactly one dedicated service space. Both record the issuer, display prefix, tool restrictions, issue time, expiry, revocation and debounced usage time. Only the creation response contains the random credential and client configuration. Keep snippets in private client configuration and rotate by issuing a replacement and revoking the old ID.

### Issue and revoke

Use the following paths under `/v1/lmc/memory/` with a Yulor login. A runtime session or group bot cannot manage tokens. Personal management accepts Web and device credentials. Service management requires a Web administrator or co-administrator.

| Method | Path | Result |
| --- | --- | --- |
| POST | `mcp-tokens` | Own personal token with Claude Code, Codex TOML and Antigravity snippets |
| GET | `mcp-tokens` | Own token metadata, plus service metadata for authorized callers using `?includeService=1` |
| DELETE | `mcp-tokens/:id` | Revoke an owned personal token |
| POST | `mcp-tokens/service` | Service token with OpenClaw and generic HTTP snippets |
| GET | `mcp-tokens/service` | Service token metadata |
| DELETE | `mcp-tokens/service/:id` | Revoke a service credential without deleting its space |

Send a display `name` (1–120 characters), optional `expiresInDays` (1–3650, otherwise no expiry) and optional `allowedTools` (nonempty unique tool names). On creation, save `token` or the relevant entry in `snippets` immediately. Treat the entire response as a secret. Only the display prefix is retained alongside the digest. Each request rechecks expiry and revocation. A conditional asynchronous update records `lastUsedAt` at most once per minute.

- **Personal** — The server resolves the live account, approval state, memory setting and current department. An unpinned token defaults to the personal root and authorized shared reads. Other owned personal subspaces require explicit selection. Full admins can explicitly write to authorized department and company spaces through the privacy gate. A `pinnedSpaceId` must identify an existing owned personal space. Pinning removes other personal spaces and makes shared spaces read-only, including for admins. Confidential, service and specialist spaces are excluded.
- **Service** — Supply `ownSpaceId` such as `openclaw` or `service:bot`. Use a lower-case slug beginning with a letter, up to 64 letters, digits, underscores or hyphens, optionally prefixed by `service:`. Reserved scopes and legacy member and department namespaces are forbidden. Issuance creates a strict service space with distillation disabled or reuses an exact active match. Each token grants writes only there. Omit `readOnlySpaceIds` for complete isolation or set it to `["shared-all"]` to merge company reads. Full Web admins can discover service IDs in the directory and import legacy content into a provisioned service space with an identical `sourceSpaceId`. Directory visibility grants no content access.

### Streamable HTTP

Connect to `POST /v1/lmc/memory/mcp` over TLS. Send exactly one credential through `Authorization: Bearer <token>`, `X-Yulor-Memory-Key` or `X-Nmem-API-Key`. Probe `GET /v1/lmc/memory/mcp/health` with the same credential. The server accepts one JSON-RPC 2.0 object up to 2 MiB. It negotiates `2025-03-26` or `2024-11-05` via `initialize`, then accepts `ping`, `tools/list`, `tools/call` and the initialized, cancelled and progress notifications. Notifications receive an empty 202. Requests receive JSON. There is no persistent transport session or SSE channel.

The endpoint exposes the eight T-03 operations plus aliases `get_memory_by_id`, `read_context_bundle`, `list_spaces` and `memory_evolves_revise` for get, context, list and evolve respectively. An explicit tool list matches exact names, including aliases. Use the schemas in `tools/list`. The adapter also accepts `memory_id`, comma-separated labels, flat updates and flat successor fields. Evolution uses one predecessor ID, a relation and successor content.

Select one space via `spaceId`, `space_id`, `space`, `X-Yulor-Space-Id` or `X-Nmem-Space-Id`. Conflicting selectors, agent overrides, lists and wildcards are rejected. An unknown or expired credential returns 401, a forbidden grant returns 403 with code `-32003`, batches return 400 and unknown methods return `-32601`. Audits contain token ID, display prefix, kind, recognized method and tool, verdict and latency. Arguments and credential values stay out of logs. Both `native` and `dual-shadow` use native storage. In `external-nmem`, POST and health return 503 with `memory_backend_external`. Listing and revocation remain available.

## Acceptance gates

- AC-01 to AC-03 cover a real MySQL migration, CJK and English retrieval, role isolation, lineage, hybrid ranking and outage fallback. Run Prisma generate, both TypeScript checks and the server and CLI Vitest suites. The MySQL tests require `LMC_MEMORY_MYSQL_TEST=1` and a fresh migrated disposable schema whose name starts with `memory_p1`.
- AC-04 and AC-05 require an authorized dry run and replay of deployment exports, independent review and CI before rollout. Synthetic fixtures cover the import contract locally.
- AC-06 through AC-08 cover responsive Web interaction, public resource synchronization within two seconds and independent review.
- AC-09 and AC-10 require sanitized incremental distillation and a bilingual shadow comparison on 20 representative queries with a 50 ms p95 retrieval target.
- AC-11 and AC-12 require a final delta import, a seven-day monitored rollout, a rollback drill and separate approval before retiring legacy jobs or services.
