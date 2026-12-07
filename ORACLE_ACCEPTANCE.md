# ORACLE TEMPLE — release gate

Audit baseline: `cc860e373ce3e805d1d5c6d50e6cba10d7057ba6` (2026-12-07). Static inspection only.
No release, merge to main, external model invocation or deployment is authorized by this audit.

## Evidence and blockers

| Priority | Finding | Required acceptance |
| --- | --- | --- |
| P0 | Existing CI only ran on main/PR; this development branch had zero runs at audit time. | Both TypeScript checks, full Vitest, package/boundary guards, build and DB smoke must pass on the exact candidate SHA. This change enables the existing CI on this branch only, not deployment. |
| P1 | Traditional Chinese question routing missed characters and Taiwanese variants. | Keyword normalization and regressions added; not a full language converter. Verify semantic routing and original text retention. |
| P1 — fixed in source, pending CI | Six-line three-coin casting now uses eight equally probable outcomes mapped to 1:3:3:1; previously four buckets were equally likely. | Exhaustive bucket, seeded distribution, moving-line, and hexagram/Najia regression tests added. Vitest and broader reference checks not yet verified. Existing persisted readings remain unchanged; old seed outputs may differ under the corrected method. |
| P1 — partly fixed, pending runtime validation | New rituals freeze UTC+08:00 event inputs and natal reference instant; solar-term comparisons include seconds; true-solar civil arithmetic is timezone-independent. Legacy single-school wall-clock inputs retain local interpretation; boundary calculations change for corrected cases. | Cross-TZ and boundary tests added. Birth profiles still lack independent timezone; Ziwei corrected lunar date, historical regional DST, precise astronomical EoT and full nine-school comparison remain unverified. |
| P1 | Ritual reports and adaptive decisions send questions/derived chart data to configured LLM. | Review explicit consent, disclosure, retention and deletion/export policies before public rollout. |
| P1 — fixed for Oracle in source, pending runtime validation | Oracle nonstreaming calls use an abort deadline covering headers and body, bounded response/input bytes, requested output caps for Gemini and OpenAI-compatible providers, one routing call / three synthesis calls, and process-local concurrency limit. | Verify actual provider behavior and timeout cleanup. The limits are per claim (manual retry starts a new budget), input byte limits are not token counts, provider billing/cancellation is not guaranteed. Legacy single-school stream and retry paths remain unchanged. |
| P1 | Recovery cancels a claim, not the already-sent HTTP call; no automated proof of worker death. | Test actual crash/restart, late result, concurrent recovery, migration and request idempotency on a real SQLite DB. |
| P1 | Citation verifier checks fields and structure, not factual correctness of free-text interpretations. | Real model tests with malformed output, unsupported assertions and safety boundaries; do not claim predictive accuracy. |
| P2 | Tarot presentation is symbolic; no full card artwork or individual favorites. | Real-browser desktop/mobile checks and optional polish only after engineering gate. |

## Architecture

- Reuse existing chartCalc dispatcher, existing SQLite and LLM Provider. No new runtime or parallel calculation engine.
- Existing independent memory executor remains a testable pure orchestration helper; persistent API uses the same stage calculator, not a second chart implementation.
- The earlier solarDate and liuyao frozen date propagation fixes are present in chart.ts. Native nine-school numerical/calendar correctness remains unverified until test evidence is produced.
- Ownership, claim fencing, idempotency and report citation checks are implemented; no claim of PASS based on source inspection.

## Release checklist

- [ ] CI for exact candidate SHA passes, including regression suite.
- [ ] Real browser: login/profile selection, Traditional Chinese input, new ritual, result reveal, historical read, interrupted request, recovery.
- [ ] Nine-school reference comparison and time-zone boundaries.
- [ ] Test real configured LLM: valid report, invalid citation repair, capped requests, outage, cancellation.
- [ ] Review storage privacy, network timeout and actual restart handling.
- [ ] User approves release after remaining blockers resolved.

Status: NOT_RELEASE_READY. No test results inferred from the presence of test code.

## Oracle model budget (per claim)

| Phase | Maximum calls | Requested output tokens | Wall-clock budget |
| --- | ---: | ---: | ---: |
| Adaptive routing | 1 | 2,048 | 45 s |
| Report and repairs | 3 | 24,576 (8,192 each) | 180 s |

Each call is limited to 60 seconds (or remaining phase budget), 320 KiB serialized messages and 512 KiB response body; four concurrent requests per server process. Lower positive `LLM_MAX_TOKENS` is respected. Custom providers require an explicit `LLM_CUSTOM_ENDPOINT`. No automatic network retry, no implicit fallback after a failed request, no replay of chart inputs. These are requested limits, not guaranteed billed-token limits. Deployment/proxy timeout and cross-process rate limits remain to be verified.
