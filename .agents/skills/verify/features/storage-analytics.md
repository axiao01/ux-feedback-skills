# Storage adapter and Mode 2 analytics

Mode 2 queries `ux_events` through bounded, read-only aggregations to rank friction hotspots by unique affected sessions, summarize route traffic and dwell time, extract bounded anonymized session timelines, and present a standardized report template before editing UI code.

## Sub-features

- `storage-ts-contracts` parses all TypeScript blocks extracted from `shared/storage-adapters.md`.
- `storage-mongo-indexes` executes the extracted `createIndex` block and verifies the TTL, compound friction, and session timeline indexes on `ux_events`.
- `storage-hotspots` executes the extracted Top Friction Hotspots pipeline and proves `uniqueSessions` ranking beats raw `eventCount` while excluding out-of-window rows.
- `storage-route-metrics` executes the extracted Route Traffic pipeline and verifies `views`, `uniqueSessions`, and integer `avgDurationMs`.
- `storage-timelines` executes the extracted Sample Timelines snippet and proves `perf_slow` parity with Pipeline 1 plus the `8`-session cap, `40`-step slice cap, and chronological order.
- `storage-loops` executes the extracted Back-Navigation Loops pipeline and verifies `/cart -> /checkout` (`10` sessions), `/checkout -> /cart` (`4` sessions), and `/legacy` exclusion.
- `storage-readonly-and-templates` confirms zero dataset mutations and verifies Mode 2 report template fields plus `<20 sessions` guidance across all four `SKILL.md` files.

## How to get to it (user POV)

- Implement `lib/ux-telemetry/store.ts` and indexes from `references/storage-adapters.md` during Mode 1.
- Run the four read-only MongoDB pipelines (or SQL equivalents) in Mode 2 and present the prioritized UX report before changing UI code.

## Driving it with verify-skill.mjs

Preconditions:

- Node.js 22 or newer is installed.
- `node .agents/skills/verify/scripts/verify-skill.mjs launch --run-id verify-storage` exited `0` and seeded 10 `/checkout` friction sessions (`sess-long` with 46 events), 1 noisy `/pricing` session with 15 rage clicks, and 30-day-old `/legacy` events.
- `node .agents/skills/verify/scripts/verify-skill.mjs doctor --run-id verify-storage` exited `0` with `"ok": true`.

- **Execute extracted index and pipeline code.** Run `node .agents/skills/verify/scripts/verify-skill.mjs drive storage-analytics --run-id verify-storage`. Exit code is `0`, stdout prints `"ok": true`, and all 10 checks pass.
- **Inspect aggregation proof.** Read `<artifactsDir>/storage-analytics.json` and `<artifactsDir>/storage-analytics.log`. The JSON output confirms `/checkout` `rage_click` (`uniqueSessions: 10, eventCount: 10`) outranks `/pricing` (`uniqueSessions: 1, eventCount: 15`), `returnedTimelines: 8`, `longSessionStepCount: 40`, `chronological: true`, and zero dataset mutations.
- **Clean up staging.** Run `node .agents/skills/verify/scripts/verify-skill.mjs cleanup --run-id verify-storage`. Stdout reports `"stagingRemoved": true` and lists `storage-analytics.json` and `storage-analytics.log` under `survivingArtifacts`.

## Gotchas

- The in-memory MongoDB evaluator executes the exact JS pipelines extracted from `staged/shared/storage-adapters.md`. Adding a new MongoDB aggregation operator requires adding support for it in `verify-skill.mjs`.
- Live MongoDB TTL expiry, index build options, and SQL dialect syntax remain unverified until executed against a real database instance.
