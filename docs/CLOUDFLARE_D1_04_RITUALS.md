# D1-04 — Async Oracle Temple persistence

Base: 457733c821b36a2528fbe4da020b2b5d45ee101d

Added the async RitualRepository implementation and cloud migration 0002 (per-run revision). Existing Node/Electron SQLite paths are untouched. The async repository uses the same calculation, planning and adaptive rules as the legacy store. It does not invoke a real LLM or implement the HTTP/NPC transport.

Concurrency design: read parent + children together with an atomic batch; each child mutation checks the observed run revision and owner; the parent revision advances last in the same atomic batch. A stale snapshot cannot mutate children or parent. All writers of this database must use this protocol; never mix the legacy store with the cloud DB. Atomic batches do not span model or chart execution. Creation uses the existing unique owner/request key and conditional stage inserts. No uncertain chart or AI call is automatically replayed. Recovery checks the digest of the current claim and fences subsequent completion. Rule-based final-stage settlement and candidate insertion are included in the same batch. AI adaptation consumes only the frozen reserve.

Added four SQLite-backed contract tests for concurrent creation, stage claims, cancellation, late completion, AI retry and rollback. Tests are **NOT RUN** in this environment: the full Git repository and dependency installation are not available (network DNS unavailable). Actual D1 binding, revision migration, adaptive reserve branches, race behavior under Workers, full typecheck and legacy regression are **NOT VERIFIED**. Additional adaptive-specific tests and real D1 contract tests are mandatory before deployment. No schema migration applied to remote D1; no Actions, production writes, Worker deployment or AI calls.

Next D1-05: Worker entrypoint, authenticated HTTP route wiring, NPC and SSE, distributed rate limits, secrets and cron. The new repositories are not yet wired into existing HTTP routes. Do not publish the API or import real records until D1-06 acceptance.
