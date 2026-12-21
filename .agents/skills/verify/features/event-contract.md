# Event schema and privacy contract

The event contract defines the shared TypeScript event types, server-side size and length limits, route normalization rules, and PII redaction rules enforced across all four skills.

## Sub-features

- `contract-ts-syntax` parses every TypeScript block extracted from `shared/event-schema.md` and all four staged `references/event-schema.md` copies.
- `contract-event-types` confirms `storage-adapters.md`, every `SKILL.md`, and every tracker guide align with `UxEventType` and cover all nine core events.
- `contract-limits` extracts body size, batch size, string truncation, metadata, and timestamp clamp caps from `shared/event-schema.md`.
- `contract-sanitization` verifies route normalization, query stripping, string truncation, timestamp clamping, unknown event dropping, email and digit redaction, and `data-ux-private` label omission.
- `contract-helpers` executes the canonical `normalizeRoute`, `redactLabel`, `isAllowedOrigin`, and `createRateLimiter` helpers extracted from `shared/event-schema.md` in `node:vm` (`schema_helpers_sanitize_correctly`, `ingest_origin_and_rate_limit_guards`).

## How to get to it (user POV)

- Read `references/event-schema.md` inside any installed skill during Mode 1 to define the collector and ingest validator.
- Send valid and malformed payloads through the ingest validator and confirm stored records contain zero PII.

## Driving it with verify-skill.mjs

Preconditions:

- Node.js 22 or newer is installed with `module.stripTypeScriptTypes`.
- `node .agents/skills/verify/scripts/verify-skill.mjs launch --run-id verify-schema` exited `0`.
- `node .agents/skills/verify/scripts/verify-skill.mjs doctor --run-id verify-schema` exited `0` with `"ok": true`.

- **Validate schema extraction and boundaries.** Run `node .agents/skills/verify/scripts/verify-skill.mjs drive event-contract --run-id verify-schema`. Exit code is `0`, stdout prints `"ok": true`, and all 13 checks pass.
- **Inspect sanitization proof.** Read `<artifactsDir>/event-contract.json` and `<artifactsDir>/event-contract.log`. The JSON output confirms all `tsBlockCount` blocks parsed cleanly, `declaredTypes` contains `10` members, extracted limits match (`64` KB, `50` events, `80`/`160`/`48` lengths, `8` meta keys, `120` char values, `5` min clamp), PII plus `data-ux-private` rules passed, and the extracted sanitization, origin allowlist, and bounded rate-limiter helpers passed in `node:vm`.
- **Clean up staging.** Run `node .agents/skills/verify/scripts/verify-skill.mjs cleanup --run-id verify-schema`. Stdout reports `"stagingRemoved": true` and lists `event-contract.json` and `event-contract.log` under `survivingArtifacts`.

## Gotchas

- `event-contract` checks `shared/event-schema.md` and every staged skill copy of `references/event-schema.md`. Invalid TypeScript syntax in any single copy fails `event_schema_ts_valid_all_copies`.
- `module.stripTypeScriptTypes` checks syntax only, not cross-file type inference. Full type checking happens in each target app via `tsc`, `vue-tsc`, or `nuxi typecheck`.
