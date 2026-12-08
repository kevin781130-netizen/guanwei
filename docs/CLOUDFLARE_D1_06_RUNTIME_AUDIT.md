# D1-06 — Cloudflare runtime compatibility audit

Base branch: `feat/guanwei-cloudflare-d1-20261208`
Base HEAD: `00b34c43c838bdda37a6ec559a9f16e98ab885f7`
Scope: static source/configuration audit plus a targeted legacy-credential compatibility fix.
Status: `ENGINEERING_AUDIT_COMPLETE_PENDING_LOCAL_AND_CLOUDFLARE_RUNTIME_ACCEPTANCE`

## 1. Verified from repository source

- Worker entry: `server/src/worker/index.ts`; D1 adapter: `server/src/services/persistence/d1.ts`.
- Migration set currently contains only `0001_initial_schema.sql` and `0002_ritual_revision.sql`. Migration 0001 is explicitly for a NEW D1 database; 0002 adds the optimistic-concurrency `revision` column.
- `wrangler.example.toml` is a template, not a deploy config: database UUID and rate-limit namespace IDs are placeholders; `workers_dev=false`, `preview_urls=false`, and `GUANWEI_ENABLE_AI=false`.
- Worker auth imports `node:crypto` (`randomBytes`, `scrypt`, `timingSafeEqual`); the Worker also uses `process.env` for the shared provider configuration.
- The template compatibility date is `2026-12-08` and explicitly enables `nodejs_compat_populate_process_env`. Cloudflare documents Node.js compatibility as enabled by default for dates from 2026-08-04 onward, and documents automatic `process.env` population when the populate flag is enabled.
- The previous Worker login path rejected legacy `djb2` password hashes even though the Node server verifies them and upgrades them on successful login. This knife aligns the Worker behavior: successful legacy login now upgrades the password hash to scrypt in the same compare-and-swap token rotation. A regression test was added; it has NOT been run.
- Existing `tests/d1-worker-http.test.ts` uses a D1-shaped adapter over Node's in-memory SQLite. Its own header explicitly says it is NOT an actual Worker/D1 runtime test.

## 2. Cloudflare Free-plan constraints that remain acceptance gates

| Constraint | Current documented limit | Engineering implication |
|---|---:|---|
| Workers CPU per HTTP request | 10 ms | Must measure real scrypt registration/login and each chart engine; do not assume CPU headroom |
| Workers daily requests | 100,000/day | Add request-volume and abuse monitoring |
| Workers memory | 128 MB/isolate | Measure cold start and concurrent SSE/report memory |
| Worker script size | 64 MiB uncompressed on all plans | Measure the uncompressed Wrangler bundle; the former compressed-size plan distinction was removed on 2026-09-04 |
| D1 database size | 500 MB/database | Retention/cleanup policy required |
| D1 queries per Worker invocation | 50 on Free | D1 `batch()` counts as one query; current adapter uses `batch()` for grouped writes/reads |
| D1 maximum row size | 2,000,000 bytes | Must bound/report-check serialized divination and AI report rows |

Official references:
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/d1/platform/limits/
- https://developers.cloudflare.com/workers/configuration/compatibility-flags/
- https://developers.cloudflare.com/workers/runtime-apis/nodejs/crypto/

## 3. Not verified — do not mark Release Ready

- No Wrangler dry-run/build was executed; the repository currently has no pinned Wrangler dependency or Worker-specific build script.
- No Worker runtime test was executed. No evidence yet for actual `scrypt` CPU usage, nine-art chart CPU usage, startup time, or 64 MiB uncompressed Worker bundle-size compliance.
- No real D1 database was created, migrated, queried, or mutated. Migration order and schema behavior have only been inspected statically.
- No real Cloudflare rate-limit binding, cron trigger, secrets-to-`process.env` propagation, or provider request was exercised.
- No real provider key was used; AI remains disabled in the template.
- No production data, account credentials, paid resources, or deployment were accessed.

## 4. Required next acceptance gate

1. Install/use a pinned Wrangler CLI locally and run a dry-run bundle against this template; record compressed/uncompressed Worker size and startup warnings.
2. Run the Worker in local Wrangler with a disposable local D1 database; apply both migrations in order and run the complete D1 HTTP/auth/ritual/AI regression subset.
3. Measure Cloudflare Worker CPU for scrypt registration, scrypt login, legacy-hash upgrade, and all nine chart calculations. Any repeatable 10 ms overrun blocks Free-plan release.
4. Confirm each persisted row remains below the 2 MB D1 row limit with realistic largest chart inputs and report output.
5. Only after local gates pass, obtain explicit approval before creating or using a remote non-production D1 database or deploying a preview Worker.

## 5. Git and safety

- This knife changes only Worker auth, its targeted regression test, and acceptance documentation.
- No MAIN change, no deploy-branch change, no GitHub Actions run, no remote D1 migration, and no deployment.
- Test execution status: NOT RUN.
