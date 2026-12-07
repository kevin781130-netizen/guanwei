# Guanwei Game Integration Gateway — v1

## Scope

The game gateway is a versioned HTTP facade over the existing ORACLE TEMPLE router. It does not fork the chart engine, create a second ritual store, or change the ritual state machine.

- Manifest: `GET /api/game/v1/manifest`
- Oracle routes: the same handlers and contracts as `/api/oracle/*`, mounted under `/api/game/v1/oracle/*`.
- Persistence: existing SQLite ritual records.
- Authentication: the player's existing Guanwei session token in `X-Guanwei-Token`.
- Provider credentials: server-side only. Never put Gemini/Qwen/DeepSeek/OpenAI keys in a game build, browser bundle, or NPC configuration.

## Player flow

1. Authenticate the player with the existing Guanwei account flow and keep that player's session token.
2. Optionally call `POST /api/game/v1/oracle/plan` to preview the planned schools without calculating or saving a reading.
3. Start one ritual with a unique `requestId`. Reuse that same ID for transport retries of the same user action; use a new ID only for a deliberate new ritual.
4. Read the saved ritual at `GET /api/game/v1/oracle/runs/:id`.
5. Once all stages are completed, request AI synthesis with `POST /api/game/v1/oracle/runs/:id/interpret`. A failed synthesis requires explicit `{"retry":true}`; chart stages are not redrawn.
6. Map the manifest's NPC roles to the game presentation layer.

## Example

```ts
const headers = {
  'Content-Type': 'application/json',
  'X-Guanwei-Token': playerSessionToken,
};

const started = await fetch('/api/game/v1/oracle/run', {
  method: 'POST',
  headers,
  body: JSON.stringify({
    question: '這次冒險應該注意什麼？',
    profileId: 'main',
    maxStages: 3,
    requestId: crypto.randomUUID(),
  }),
});

const { ritual } = await started.json();
// Keep ritual.id. HTTP 200 alone does not mean the ritual is complete.
```

For synthesis:

```ts
await fetch('/api/game/v1/oracle/runs/' + ritual.id + '/interpret', {
  method: 'POST',
  headers,
  body: JSON.stringify({}),
});
```

## NPC binding

| NPC role ID | Data source | Game responsibility |
| --- | --- | --- |
| `ritual-guide` | `ritual.plan` | Explain ritual stages and guide player choices |
| `school-interpreter` | `ritual.stages[].stage.artId` + `resultRaw` | Render each school as its own character/voice |
| `synthesis-oracle` | `ritual.aiInterpretation.report` | Present agreements, differences, advice and conclusion |

The manifest defines stable role IDs, not fixed character art, voice, dialogue or lore. Those remain game assets.

## Security and deployment

- Every player-specific route requires that player's valid Guanwei token. A client-supplied username or profile is never an identity authority.
- Reads are owner-scoped; another player's token receives the same not-found behavior.
- Browser games must use HTTPS and send only the current player's session token. For a game backend/BFF, forward the authenticated player's token over a trusted server connection; do not use a shared provider key as player identity.
- Configure `GUANWEI_ALLOWED_ORIGINS` with the exact game origin(s). Do not use wildcard CORS.
- The gateway inherits Oracle AI and generic per-IP rate limits. Rate limiting is process-local in this release.
- Do not expose raw birth profiles, internal ritual inputs, claim tokens, provider responses or server secrets to NPC clients.
- This gateway is not a separate machine-to-machine API-key product. A dedicated game-server credential, tenant mapping, and per-game player identity federation require a separate security design.

## Verification status

The route alias and manifest are implemented with integration tests. Tests have not been executed on this candidate commit; no deployment or release readiness is implied.
