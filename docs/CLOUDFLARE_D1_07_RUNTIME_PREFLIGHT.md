# D1-07 — Runtime acceptance preflight (partial)

Date: 2026-12-09 Asia/Taipei
Base: 2ba1385ac829a6c488aaf3ef007ce55b8ecc7b1e
Status: BLOCKED_WRANGLER_TOOLCHAIN_OFFLINE

## Executed evidence
- Node v22.16.0; npm 10.9.2; SQLite 3.49.1.
- GitHub branch read through authenticated repository access.
- Direct git ls-remote: failed, could not resolve github.com.
- npm view wrangler version: failed EAI_AGAIN registry.npmjs.org.
- No Wrangler or workerd executable; no cached Wrangler/Vitest packages found.
- Both SQL migrations were reconstructed in an isolated directory from the retrieved source and verified byte-for-byte via git hash-object against the GitHub blob IDs:
  - 0001_initial_schema.sql: 0a99a36c9c019d8e2e8f61524839ae11e50bde90
  - 0002_ritual_revision.sql: 71637e1b3c122fa883ecfcb6ada15984fd13a9ac
- Executed scripts/d1-schema-probe.mjs (tested blob 8a71a7c9bcac44dabbc5ac56db86c4671a2544cd) against in-memory Node SQLite with synthetic fixtures only. 10 PASS, 0 FAIL. No application DB accessed.

| Check | Result |
|---|---|
| Migration 0001 | PASS |
| Migration 0002 | PASS |
| Six expected application tables | PASS |
| Revision default | PASS |
| Insert user and ritual | PASS |
| Unique owner/request constraint | PASS |
| Ritual owner foreign key | PASS |
| Stage priority constraint and cascade deletion | PASS |
| PRAGMA integrity_check | PASS |
| PRAGMA foreign_key_check | PASS |

## KDF measurements
Ten sequential asynchronous Node scrypt calls, default parameters, 16-byte salt, 64-byte derived key, synthetic password. All repeated derived keys matched.
Wall ms: 88.91, 65.15, 71.52, 75.49, 40.58, 36.79, 36.31, 37.12, 36.30, 34.02.
Process CPU ms (user + system): 90.84, 65.08, 71.34, 75.42, 40.49, 36.63, 36.26, 37.13, 36.26, 33.97.
These values are NOT Workers CPU time, NOT actual Worker registration/login, and NOT proof of Free plan compatibility or incompatibility. They flag the KDF as a high-priority runtime risk. Do not weaken the KDF to fit a quota.

## Remaining gate — NOT RUN
- Node dependency installation, frontend/server typecheck, Worker dry-run bundle, Wrangler local workerd execution, D1 local migration ledger, real binding tests, HTTP integration tests, all nine charts, Oracle, SSE and cancellation.
- Hosted Worker CPU, deployed bundle size, hosted D1, rate-limit/cron behavior, real AI provider and dual-entry browser acceptance.
- The existing D1-06 and D1-05 tests remain unexecuted here.
- No production resources, credentials, remote D1 migration, deployment or paid compute were used.

## Reproduce and resume in an internet-enabled development environment
1. Verify a clean worktree and the intended remote branch. Run node scripts/d1-schema-probe.mjs. Use npm ci from the lockfile and record Node version; install server dependencies according to the server lockfile/toolchain as required. Select an exact Wrangler CLI version and record it; avoid unpinned latest in acceptance evidence.
2. Run npm run check, server typecheck and the focused tests: tests/d1-ritual-repository.test.ts, tests/d1-worker-http.test.ts, tests/ai-report.test.ts, tests/chart-calc.test.ts, tests/ritual-provider-budget.test.ts, tests/demo-guest-production.test.ts. Fix actual failures without weakening acceptance.
3. Use a disposable local config derived from wrangler.example.toml: synthetic DB ID/name, loopback-only dev, AI disabled, no remote bindings, no real account data. Use a fresh temporary persistence directory, not the default production or existing local database. Run Wrangler deploy --dry-run (never a real deploy); record bundle size.
4. Run Wrangler d1 migrations apply DB --local using the same --config and --persist-to as Wrangler dev --local. Test both migrations, restart persistence, member registration/login/legacy upgrade, independent guest sessions, all nine arts, Oracle, and request cancellation. Use controlled fixtures for provider-contract tests and never label them live AI.
5. Hosted Free plan CPU measurements require a separate explicitly authorized non-production preview; local wall-clock numbers are not sufficient. Real AI needs separate authorization and a real provider. Keep AI disabled until that gate passes.

Official references:
https://developers.cloudflare.com/workers/local-development/
https://developers.cloudflare.com/d1/best-practices/local-development/
https://developers.cloudflare.com/workers/platform/limits/
https://developers.cloudflare.com/d1/platform/limits/
