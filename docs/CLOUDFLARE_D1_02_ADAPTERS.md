# D1-02 — Async persistence foundation

Baseline: 88924f2d08a784d4aaa0b1b34760f00dd91c63b6

This change adds a low-level async SQL contract, a local SQLite adapter accepting an injected connection, a D1 adapter accepting a request-scoped binding, and type-only repository interfaces for users, divinations and rituals. No existing runtime call site is switched. No database schema or dependency is changed.

## Semantics and limits

- Static parameterized SQL only; no user-provided SQL.
- Reads/RETURNING use rows mode; writes without RETURNING expose affected-row count.
- Batches return ordered results. SQLite uses a synchronous transaction; D1 delegates to binding.batch(). Do not send transaction-control SQL to D1.
- A zero-row guarded write is NOT a batch failure. Later domain implementations must enforce compare-and-set predicates and atomic invariants across all dependent writes.
- Do not automatically replay uncertain writes after errors. The adapters do not implement retries.
- Domain repository types preserve the existing operation signatures while making their results asynchronous. They are not implementations and are not wired into routes. Local-only legacy JSON initialization is intentionally excluded.
- Actual Cloudflare binding type compatibility, local Worker runtime, domain concurrency and all application regressions still require verification.

## Verification

Command: node --test scripts/test-persistence-adapters.mjs

Isolated Node 22.16.0 / TypeScript 5.8.3 run: 4 passed, 0 failed. Two tests used real in-memory Node SQLite, including rollback; two used a fake D1 binding to verify call/result/error mapping, not actual D1 transactions. The three SQL adapter source files were compiled in strict mode by the test script. Full repository typecheck and domain repository type integration were not run. No Wrangler, cloud D1, Worker deployment, real user data, AI inference or Actions were used.

Next: D1-03 — implement and test the async user and divination stores, including atomic registration/claim, token rotation, compare-and-set JSON changes and guest cleanup. Keep Node and desktop behavior intact; do not publish production routes until all security and runtime gates pass.
