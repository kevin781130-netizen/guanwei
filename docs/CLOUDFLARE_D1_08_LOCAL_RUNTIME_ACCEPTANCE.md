# D1-08 — Local Worker runtime acceptance kit

Base branch: `feat/guanwei-cloudflare-d1-20261208`
Base HEAD: `bb3bcae97428f7fbb8703b4f02681e0d77d02d1d`
Status: `ACCEPTANCE_KIT_COMMITTED_PENDING_WINDOWS_11_EXECUTION`

## 1. Corrections to the prior audit

The D1-06 audit incorrectly stated that the Workers Free plan has a 3 MB script limit. Cloudflare removed the old compressed-size plan distinction on 2026-09-04. The current limit is **64 MiB uncompressed for both Free and Paid**. Wrangler reports `Total Upload` as uncompressed size when using `wrangler deploy --dry-run --outdir`. The D1-06 report has been corrected.

Other current Free-plan gates relevant to this project:
- Workers: 10 ms CPU per HTTP request, 128 MB memory, 100,000 requests/day.
- D1: 500 MB per database, 5 GB total account storage, 10 databases/account, 50 D1 queries per Worker invocation, 2 MB maximum row size.
- D1 pricing limits: 5 million rows read/day and 100,000 rows written/day.
- A `db.batch()` counts as one D1 query against the per-invocation query limit; each statement in the batch still has its own SQL/row limits.

## 2. Pinned local toolchain

- Wrangler: `4.171.1` (pinned in the runbook command; not added to package.json or lockfiles).
- Node: repository engine requires `>=22.13.0`.
- Wrangler's published platform support: Windows 11, macOS 13.5+, and Linux distributions supporting glibc 2.35. Run this acceptance on Windows 11 or a supported Linux host; do not use an unsupported OS.
- Local bindings only: D1 and Rate Limiting use Wrangler/Miniflare local simulations. No `--remote`, no account login, no Cloudflare credentials.

## 3. Files added

- `wrangler.local.acceptance.example.toml`: local-only Worker config. Uses a synthetic D1 ID, local preview database ID, local rate-limit bindings, AI disabled, no cron trigger, and an explicit 10 ms CPU cap.
- `scripts/d1-worker-http-smoke.mjs`: HTTP acceptance against a running local Worker. Tests health/CORS, member registration/login/token rotation, guest isolation, all nine chart engines, Oracle plan/run/history, AI-disabled behavior, and deterministic Tarot SSE.
- The smoke script writes a synthetic member token to a temporary state file. After stopping and restarting Wrangler with the SAME `--persist-to` directory, run it with `GUANWEI_SMOKE_RESUME=1` to verify D1 persistence. It never prints the token.

## 4. Run on Windows 11 — no Actions, no remote database, no deployment

Run from the repository root on the intended branch. First verify the branch and clean worktree. Stop if the baseline differs or user changes are present.

```powershell
git status --short --branch
git branch --show-current
git rev-parse HEAD
node -v
npm -v
```

Expected branch: `feat/guanwei-cloudflare-d1-20261208`.
Expected baseline before this knife: `bb3bcae97428f7fbb8703b4f02681e0d77d02d1d`.
Node must satisfy the repository engine (`>=22.13.0`).

Install project dependencies from the committed lockfile and run static checks:

```powershell
npm ci
npm run check
node scripts/d1-schema-probe.mjs
npm exec --yes --package=wrangler@4.171.1 -- wrangler --version
```

The Wrangler version output must be `4.171.1`. This ephemeral npm-exec install does not modify package.json or package-lock.

Create a fresh local-only D1 persistence directory and dry-run bundle:

```powershell
$Persist = Join-Path $PWD ".tmp\d1-runtime-state"
$Bundle = Join-Path $PWD ".tmp\d1-worker-bundle"
Remove-Item $Persist -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $Bundle -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $Persist | Out-Null
npm exec --yes --package=wrangler@4.171.1 -- wrangler deploy --dry-run --outdir $Bundle --config wrangler.local.acceptance.example.toml
```

Record Wrangler's `Total Upload` (uncompressed) and gzip values. The uncompressed bundle must be below 64 MiB. `--dry-run` is mandatory; do not run a real deploy.

Apply and list migrations against the local database only:

```powershell
npm exec --yes --package=wrangler@4.171.1 -- wrangler d1 migrations apply guanwei-d1-local-acceptance --local --config wrangler.local.acceptance.example.toml --persist-to $Persist
npm exec --yes --package=wrangler@4.171.1 -- wrangler d1 migrations list guanwei-d1-local-acceptance --local --config wrangler.local.acceptance.example.toml --persist-to $Persist
```

Both `0001_initial_schema.sql` and `0002_ritual_revision.sql` must show as applied. Do not omit `--local`.

Start the Worker in Terminal A:

```powershell
npm exec --yes --package=wrangler@4.171.1 -- wrangler dev --local --ip 127.0.0.1 --port 8791 --config wrangler.local.acceptance.example.toml --persist-to $Persist
```

In Terminal B, from the same repository and with the same state-file environment:

```powershell
$env:GUANWEI_SMOKE_STATE_FILE = Join-Path $PWD ".tmp\d1-worker-smoke-state.json"
Remove-Item $env:GUANWEI_SMOKE_STATE_FILE -Force -ErrorAction SilentlyContinue
node scripts/d1-worker-http-smoke.mjs
```

All required smoke checks must pass. If registration/login or a chart returns Worker error 1102, record it as a 10 ms CPU-cap failure; do not lower scrypt cost or remove the 10 ms cap.

Persistence check:
1. Stop Wrangler in Terminal A with Ctrl+C.
2. Start the exact same `wrangler dev` command again with the SAME `$Persist` path.
3. In Terminal B run:

```powershell
$env:GUANWEI_SMOKE_RESUME = "1"
node scripts/d1-worker-http-smoke.mjs
Remove-Item Env:GUANWEI_SMOKE_RESUME
```

The persisted member profile must return HTTP 200. Then remove only the temporary `.tmp\d1-runtime-state`, `.tmp\d1-worker-bundle`, and `.tmp\d1-worker-smoke-state.json` paths after preserving the logs/report.

## 5. Focused regression suite

After local Worker acceptance, run:

```powershell
npm exec -- vitest run tests/d1-ritual-repository.test.ts tests/d1-worker-http.test.ts tests/ai-report.test.ts tests/chart-calc.test.ts tests/ritual-provider-budget.test.ts tests/demo-guest-production.test.ts
```

Record pass/fail/skipped totals and full failing test names. These Node/Vitest tests complement, but do not replace, the real local `workerd` smoke tests.

## 6. Explicit non-goals

- No GitHub Actions.
- No Cloudflare login or credentials.
- No remote D1 database creation, migration, read, or write.
- No `wrangler dev --remote`.
- No `wrangler deploy` without `--dry-run`.
- No production AI provider key or live AI inference.
- No source code changes during this acceptance run unless a concrete failing test proves a defect. If a defect appears, stop and report it separately before making a fix.
- Local workerd CPU behavior is an acceptance signal, not a substitute for hosted Cloudflare CPU measurements. Hosted CPU and real Free-plan acceptance remain NOT VERIFIED until separately authorized and measured.

## 7. Official references

- Workers plan limits: https://developers.cloudflare.com/workers/platform/limits/
- Worker bundle size change (2026-09-04): https://developers.cloudflare.com/changelog/post/2026-09-04-increased-worker-size-limit/
- Wrangler installation and supported OS: https://developers.cloudflare.com/workers/wrangler/install-and-update/
- Local Worker development: https://developers.cloudflare.com/workers/local-development/
- Local D1 development: https://developers.cloudflare.com/d1/best-practices/local-development/
- D1 platform limits: https://developers.cloudflare.com/d1/platform/limits/
- D1 pricing and daily row limits: https://developers.cloudflare.com/d1/platform/pricing/
- Local Rate Limiting binding support: https://developers.cloudflare.com/workers/local-development/bindings-per-env/
