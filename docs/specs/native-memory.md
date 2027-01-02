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

The first release covers T-01 through T-04. Later phases add the Web module and Resource Hub bridge (T-05 and T-06), distillation and shadow comparison (T-07 and T-08), then a separately authorized cutover (T-09).

## T-01 · Storage

Apply `202701020001_native_memory` with Prisma Migrate. The migration sets session-level `innodb_ft_enable_stopword = OFF` immediately before creating the `ngram` index. On MySQL 8.4.11 the schema owner can run the migration with grants limited to that database. Global stopwords stay enabled. The index retains short terms such as `API`, `AI`, `CI` and `main` across connections. Identifiers use binary comparison. The full-text columns share a case-insensitive collation. Do not append the primary key to secondary indexes.

| Table | Identity | Stored data |
| --- | --- | --- |
| `LmcMemorySpace` | Canonical space ID | Ownership, policies, isolation, archival and distillation flags |
| `LmcMemoryUnit` | Memory ID | Text, labels, type, importance, provenance, lifecycle and event interval |
| `LmcMemoryEmbedding` | Memory ID | Space, model, dimensions, quantized bytes, scale, norm and source hash |
| `LmcMemoryWorkingSnapshot` | Space ID | Summary, highlights, count, compiler and timestamps |
| `LmcMemoryDistillRun` | Run ID | Job, status, target, watermark, statistics and times |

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

Paths below are relative to `/v1/lmc/memory/`. Use same-origin Web credentials or a device bearer for ordinary requests. Administration requires a full administrator Web login. Use a Web bearer for large imports and restores. Unknown fields are rejected.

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

`GET export?spaceId=...` returns a `yulor-memory-v1` object with space metadata, units, vectors, working snapshot and space-targeted run history. Restore into an empty authorized space with the same ID. Permissions come from the destination. The payload excludes server settings and credentials. Treat backups as sensitive data. Export and restore share a 32 MiB limit per space, measured in UTF-8 bytes of compact JSON including escaped strings and base64 vectors. Export reads bounded pages in one consistent snapshot and returns HTTP 413 with `memory_backup_too_large` before emitting an oversized backup. Preserve the compact representation when restoring.

## Acceptance gates

- AC-01 to AC-03 cover a real MySQL migration, CJK and English retrieval, role isolation, lineage, hybrid ranking and outage fallback. Run Prisma generate, both TypeScript checks and the server and CLI Vitest suites. The MySQL tests require `LMC_MEMORY_MYSQL_TEST=1` and a fresh migrated disposable schema whose name starts with `memory_p1`.
- AC-04 and AC-05 require an authorized dry run and replay of deployment exports, independent review and CI before rollout. Synthetic fixtures cover the import contract locally.
- AC-06 through AC-08 cover responsive Web interaction, public resource synchronization within two seconds and independent review.
- AC-09 and AC-10 require sanitized incremental distillation and a bilingual shadow comparison on 20 representative queries with a 50 ms p95 retrieval target.
- AC-11 and AC-12 require a final delta import, a seven-day monitored rollout, a rollback drill and separate approval before retiring legacy jobs or services.
