# D1-03 — User and divination repository implementations

This changes only the isolated async persistence layer. Existing Node routes, desktop stores and schema are unchanged. The new repositories accept either SQL adapter from D1-02. No production binding or HTTP route is enabled.

Security-sensitive contract decisions:
- Placeholder upgrades require the observed claim token and a still-unclaimed account. Login token rotation compares the observed hash and token and can upgrade the hash atomically. The later HTTP adapter must check expiry, password, token and namespace before invoking these methods. Cloud repository rejects dev_guest and prevents demo accounts from upgrading into members.
- JSON profile merges and sample appends/removals compare the prior raw JSON, retry only a proven zero-row conflict up to five times, and do not retry ambiguous database failures. Whole-record sync intentionally preserves replace semantics.
- All divination reads, report mutations and deletes require the authenticated owner. Creation checks that the owner exists within the INSERT. AI failure logs and updates use an atomic batch; no provider raw output is stored by the cloud implementation. The later route layer must supply a stable sanitized failure code and never pass secret-bearing provider errors.
- Guest cleanup uses a literal prefix and an atomic bounded cohort of 100 accounts, deletes linked failure logs and records, and relies on schema cascade for ritual stages. The scheduler must repeat bounded cleanup as needed. Existing historical rows without a divination ID are outside this cleanup scope.
- The contract signatures for credential and divination ownership operations are intentionally stricter than legacy synchronous stores. Future HTTP wiring must adapt call sites explicitly. A repository is not authorization middleware; the Worker must authenticate every protected request, check token expiry and reject forged owners. Existing Node behavior is not changed.
- D1 row-size and request CPU/query quotas remain acceptance concerns; no live D1 or Worker has been used. The cloud path does not support local legacy JSON import.

Verification: added five real SQLite contract tests in scripts/test-d1-03-repositories.mjs. They cover duplicate registration, stale credentials, compare-and-set writes, guest cleanup, owner isolation, and atomic failure rollback. Test execution is not yet verified in the repository at this commit. Run with Node 22+ and TypeScript 5.8: node --test scripts/test-d1-03-repositories.mjs. Actual D1 runtime, full app typecheck, old suite and HTTP integration remain NOT VERIFIED. No Actions, production migration, deployment, or AI inference performed.

Next: D1-04 Oracle Temple transactional state machine; preserve claims, idempotency and recovery. D1-05 later performs HTTP integration and authentication adaptation.
