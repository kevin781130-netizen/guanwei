# D1-05A — Worker HTTP integration (partial)

Base: 866f7a733cb3bc8c3229834a19e1b1c377edd7ec

Implemented request-scoped D1 binding, native Worker fetch entrypoint, CORS allowlist, bounded request body, public-only token policy, scrypt registration/login (no weakened KDF), isolated guest sessions, profile/sample/record APIs, owner-scoped divine CRUD, Oracle plan/run/history/resume/recovery/interpretation and three NPC roles, game Oracle alias, rate limiting bindings and scheduled guest cleanup. Existing Node routes, Electron and original deployment branch are unchanged.

Safety: no development guest bypass, no anonymous cloud placeholder authorization, no trust in client-provided username for protected calls, no real provider requests unless GUANWEI_ENABLE_AI=true and a provider is configured. New registration uses scrypt; legacy local djb2 credentials are verified on the first successful cloud login and immediately upgraded to scrypt in the same atomic token rotation. Rate limits are Cloudflare location-scoped and approximate, not global financial budgets. No live AI keys or real user data are included. Template config uses a placeholder database UUID and proposed rate-limit namespace IDs; workers.dev and preview URLs are disabled. This is not deployment-ready.

Added the public game manifest, legacy deterministic tarot endpoints including a pull-based SSE stream, and hour-infer. The stream is deterministic text from the existing tarot engine, not simulated model output. **Remaining D1-05B:** single-art AI /interpret and /interpret/stream (currently explicit 503/501), shared validation cleanup, frontend SSE terminal handling and real cancellation tests. Do not enable production routes until the missing endpoints are implemented and verified. Worker currently uses shared legacy provider configuration via process.env and nodejs_compat; actual compatibility, free-tier CPU (10 ms HTTP), D1 50-query invocation limit, row-size constraints and auth/Oracle workloads must be measured. No paid-plan escalation without permission. D1-03/04 tests remain outstanding. No test execution, no Wrangler build, no remote migration or deployment in this knife.

References: https://developers.cloudflare.com/workers/platform/limits/ ; https://developers.cloudflare.com/d1/platform/limits/ ; https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ ; https://developers.cloudflare.com/workers/configuration/environment-variables/

Added four HTTP contract tests in tests/d1-worker-http.test.ts. They are NOT RUN; the test binding is a real SQLite database behind a D1-shaped double, not genuine D1 or Workers. Run in D1-06 after dependency and runtime preflight.


D1-05B source changes are committed but **not executed or runtime-verified** in this environment. The four D1-05A HTTP tests and the new AI parser/Worker stream tests have not been run. No Wrangler build, D1 migration, Worker deployment, real provider call, or live-user-data test was performed. AI stays disabled in the example config. The next acceptance gate must use the project toolchain and a non-production D1 database before enabling AI or deploying.
