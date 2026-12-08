# Cloudflare D1 Compatibility Audit — 2026-12-08

## Status

- Repository: `kevin781130-netizen/guanwei`
- Branch: `feat/guanwei-cloudflare-d1-20261208`
- Audited baseline: `0e93905686d77fdae4fa02718aaa8daf7d49a38d`
- D1 database created manually in Cloudflare Dashboard: `guanwei-production`
- D1 migration artifact added: `migrations/0001_initial_schema.sql`
- This knife is an architecture/schema audit only. It has **not** applied the migration to the remote D1 database, imported user data, deployed a Worker, or changed the existing Node/SQLite runtime.

## Executive decision

Do not replace `node:sqlite` with D1 inside the current `getDb()` function.

The current application is a Node.js + Express service whose persistence contract is synchronous. Cloudflare D1 is accessed through a Worker environment binding and asynchronous prepared statements. D1 also rejects interactive SQL transaction-control statements. The correct path is a Worker-specific runtime and an asynchronous persistence boundary, while keeping the current SQLite adapter for desktop/local Node operation.

## 1. Current SQLite schema inventory

The current canonical schema is defined inline in `server/src/services/db.ts`; there is no existing numbered SQL migration directory.

| Table | Purpose | Key constraints / indexes |
|---|---|---|
| `users` | Account, password hash, profile JSON, samples, synced records, token and expiry | `username` PK; `idx_users_token(token)` |
| `divinations` | Divination snapshots, inputs, display payload and AI report | `id` PK; `idx_div_user_time(username, created_at DESC)`; `idx_div_user_profile(username, profile_id, created_at DESC)` |
| `ai_fail_logs` | AI quality/failure audit records | integer autoincrement PK |
| `ritual_runs` | Oracle Temple run, idempotency key, AI/adaptive state and claim tokens | `id` PK; unique `(username, request_id)`; FK to `users`; `idx_ritual_owner(username, created_at DESC)` |
| `ritual_stages` | Per-stage input/result/status and execution claim | PK `(ritual_id, priority)`; unique `(ritual_id, art_id)`; FK to `ritual_runs` with `ON DELETE CASCADE`; priority/status CHECK constraints |
| `meta` | One-time import/migration markers | `k` PK |

The D1 initial migration is a schema snapshot of these six tables and their indexes. It intentionally does not copy SQLite runtime PRAGMAs or filesystem migration behavior.

## 2. Persistence call-site inventory

| Area | Current implementation | D1 impact |
|---|---|---|
| `server/src/services/db.ts` | Global lazy `DatabaseSync`, `prepare().get/all/run`, `BEGIN IMMEDIATE`, `COMMIT`, `ROLLBACK`, WAL and PRAGMA setup | Must become a request-scoped async database dependency. A Worker must receive `env.DB`; a process-global DB handle is not the D1 model. |
| `usersStore.ts` | Synchronous reads/writes; read-modify-write profile/sample/record operations; JSON file import | All persistence functions and callers need async propagation. Profile/sample updates need atomic SQL or optimistic compare-and-set to avoid lost updates. |
| `divineStore.ts` | Synchronous insert/read/report update/history/delete; `markAiFailed` performs two writes | Convert to async D1 statements; make failure log + divination status change one atomic batch. |
| `ritualStore.ts` | Synchronous multi-table reads and state transitions wrapped in `withTx` | Highest-risk conversion. Claim, completion, adaptive decision, recovery and idempotency semantics must be preserved with guarded updates and D1 batches. |
| `auth.ts` and route handlers | Authentication resolves users synchronously; route code directly calls store functions | Async persistence requires `await` through auth middleware and all affected Express/Worker handlers. |
| `server/src/index.ts` | Startup schema creation/import/guest cleanup, in-memory rate limiter, periodic cleanup, `app.listen`, SIGTERM/SIGINT and WAL close | Worker needs a `fetch(request, env, ctx)` entrypoint. Replace startup/interval work with migrations and a scheduled cleanup trigger; use platform rate limiting rather than isolate-local Maps. |

The audited store surface includes 13 exported user-store persistence operations, 6 divination-store operations and 15 ritual-store operations. This is not a one-file driver swap.

## 3. D1 incompatibilities and required redesign

### P0 — Synchronous database contract

The Node adapter returns immediate values from `StatementSync.get/all/run`. D1 uses `env.DB.prepare(sql).bind(...values)` followed by asynchronous `first/all/run`, or `env.DB.batch([...])`. The current store signatures and route call sites cannot remain synchronous.

**Required:** introduce an async repository/store contract and inject the selected adapter per request. Keep a SQLite adapter for Node/Desktop; add a D1 adapter for Workers. Do not share a global D1 binding.

### P0 — Interactive transaction assumptions

The current `withTx(fn)` executes arbitrary synchronous JavaScript between `BEGIN IMMEDIATE` and `COMMIT`. D1 rejects `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT` and related transaction-control statements through Worker bindings. D1 `batch()` runs a known list of prepared statements atomically, in order.

**Required:** replace each transaction callback with an explicit operation:
- Known multi-write unit: one `DB.batch([...])`.
- Single-row state transition: guarded `UPDATE ... WHERE ... RETURNING`.
- Read/compute/write workflow: read required state, compute in application code, then submit guarded writes; every dependent write must independently verify the expected claim/state because a zero-row UPDATE does not itself roll back a D1 batch.
- Never hold a database transaction across an AI/network call.

### P0 — Oracle Temple concurrency and recovery

The existing design deliberately uses claim tokens, conditional state changes, unique idempotency keys and recovery revisions to prevent duplicate chart draws or duplicate AI billing. Critical paths include:
- `createRitual`: parent run + all stage rows + duplicate `(username, request_id)` handling.
- `claimNextStage`: only one caller may move the next pending stage to running.
- `finishStage` / adaptive settlement: stage result and adaptive reserve decision must not expose an invalid intermediate completed state.
- `claimRitualInterpretation` / `claimAdaptiveReasoning`: only one claimant may start an AI operation.
- `completeRitualInterpretation`, `completeAdaptiveReasoning`, `recoverRitual`: stale claim tokens/revisions must be rejected.
  
**Required:** write D1 concurrency tests before enabling the Worker API. A port that merely replaces SQL calls but weakens these guards is rejected.

### P1 — JSON read-modify-write

`mergeProfile`, `addSample`, `removeSample` and `setRecords` currently read a row, modify JSON in JavaScript and write it inside `BEGIN IMMEDIATE`. D1 requires an atomic SQL JSON update or a versioned compare-and-set/retry contract. A plain SELECT followed by UPDATE can lose concurrent changes.

### P1 — Multi-statement divination failure handling

`markAiFailed` inserts into `ai_fail_logs` and then updates `divinations`. D1 implementation must use an atomic batch so a partial failure cannot leave the audit log and record status inconsistent.

### P1 — Guest cleanup and data import

Expired guest cleanup currently selects usernames and loops over three DELETE statements per user. Replace with bounded set-based deletes in one batch and run from a Cloudflare Cron Trigger (or another explicit scheduled task), not `setInterval`.

The existing `ensureInit()` imports `db.json` through `fs.readFileSync`. This is a Node/local migration path only. Cloudflare Workers' `node:fs` virtual filesystem is request-local and ephemeral; it is not durable storage. Production import must be a separately controlled one-time export/import process with row counts, checksums and a rollback snapshot. Never bundle real user DB files into the Worker.

## 4. Runtime boundary

The existing `server/src/index.ts` creates an Express app and starts a listening server with `app.listen()`. It also reads local files, checks a writable data directory, creates SQLite at startup and closes the DB on process signals.

The Cloudflare deployment needs a Worker entrypoint that receives `Request`, `env` (including D1 binding) and `ctx`, and returns a `Response`. Keep the existing Express/Node entrypoint for desktop and self-hosted deployments. Share calculation/domain logic and the async repository contract; do not make the desktop runtime depend on Cloudflare bindings.

Other runtime changes:
- Replace process-local IP rate-limit Maps with Cloudflare Rate Limiting or another shared/platform control.
- Replace periodic guest cleanup with a scheduled Worker task.
- Rework SSE endpoints using Web Streams and request cancellation; verify disconnect behavior.
- Keep static GitHub Pages hosting independent of the API Worker; set the frontend API base URL to the deployed Worker URL.
- Keep `scripts/guanwei-db.mjs` as a local SQLite backup/restore utility. It uses `node:sqlite`, `sqlite_master`, filesystem copies and `VACUUM INTO`; it is not a D1 backup tool.

## 5. Migration artifact

Added: `migrations/0001_initial_schema.sql`.

- Captures the final current SQLite schema, including the profile and Oracle Temple columns that were previously added by inline `ALTER TABLE` statements.
- Creates all six tables, indexes, unique constraints, foreign keys and CHECK constraints.
- Does not execute PRAGMAs such as WAL, busy timeout or checkpoint; those are local SQLite runtime concerns.
- Has **not** been applied to `guanwei-production`. The remote database remains untouched by this commit.

Future schema changes must be numbered SQL migrations and applied with Wrangler's D1 migration workflow. Do not continue adding D1 production schema changes as startup-time `CREATE TABLE` / `ALTER TABLE` calls.

## 6. Recommended implementation order

1. **D1-02 — Async repository contract:** define typed interfaces and per-request dependency injection; preserve a Node SQLite adapter.
2. **D1-03 — D1 store implementation:** port users/divinations first; add adapter contract tests against SQLite and local D1.
3. **D1-04 — Oracle Temple state machine:** port ritual operations with conditional updates/batches; add race, replay, stale-token and recovery tests.
4. **D1-05 — Worker HTTP runtime:** add Worker entrypoint, route/middleware adapter, CORS, rate limiting, SSE and secrets.
5. **D1-06 — Local D1 acceptance:** apply migrations to a local D1 database and run API + concurrency tests.
6. **D1-07 — Controlled data migration:** export/import only after explicit approval; verify row counts and checksums without logging private user fields.
7. **D1-08 — Remote D1 + Pages integration:** apply migration to the created production D1 database, deploy Worker, configure frontend API base and run browser E2E.

## 7. Acceptance gates

- Existing Node/Desktop SQLite tests remain green and the SQLite schema is unchanged.
- The same repository contract test suite passes against SQLite and local D1.
- Concurrent duplicate registration and duplicate ritual request produce exactly one logical record.
- Concurrent stage/AI claims produce exactly one winner.
- A stale claim token or recovery revision cannot write a late result.
- Stage completion + adaptive settlement is atomic from the API's observable perspective.
- Guest cleanup removes only expired demo guests and their owned data.
- SSE cancellation, CORS, auth isolation, demo guest isolation and API error contracts pass in a real Worker runtime.
- No production data import, migration or deployment occurs until local D1 and browser acceptance pass.

## 8. Official Cloudflare references

- Node.js compatibility and non-functional stubs (explicitly lists `node:sqlite` as a stub): https://developers.cloudflare.com/workers/runtime-apis/nodejs/
- D1 transaction behavior and SQL statement compatibility: https://developers.cloudflare.com/d1/sql-api/sql-statements/
- D1 Worker Binding API, `batch()`, guarded updates and sessions: https://developers.cloudflare.com/d1/worker-api/d1-database/
- D1 migrations: https://developers.cloudflare.com/d1/reference/migrations/
- Workers `node:fs` virtual filesystem and request-local temporary files: https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/
