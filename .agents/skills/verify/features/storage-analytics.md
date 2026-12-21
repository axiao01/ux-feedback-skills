# Storage adapter and Mode 2 analytics

Mode 2 queries `ux_events` through bounded, read-only MongoDB aggregations or ANSI SQL queries to rank friction hotspots by unique affected sessions, summarize route traffic and dwell time, extract bounded anonymized session timelines, and present a standardized report template before editing UI code.

## Sub-features

- `storage-ts-contracts` parses all TypeScript blocks extracted from `shared/storage-adapters.md`, including the Drizzle `pgTable` schema.
- `storage-mongo-indexes` executes the extracted `createIndex` block and verifies the TTL, compound friction, and session timeline indexes on `ux_events`.
- `storage-hotspots` executes the extracted Top Friction Hotspots pipeline and proves `uniqueSessions` ranking beats raw `eventCount` while excluding out-of-window rows.
- `storage-route-metrics` executes the extracted Route Traffic pipeline and verifies `views`, `uniqueSessions`, and integer `avgDurationMs`.
- `storage-timelines` executes the extracted Sample Timelines snippet and proves `perf_slow` parity with Pipeline 1 plus the `8`-session cap, `40`-step slice cap, and chronological order.
- `storage-loops` executes the extracted Back-Navigation Loops pipeline and verifies `/cart -> /checkout` (`10` sessions), `/checkout -> /cart` (`4` sessions), and `/legacy` exclusion.
- `storage-sql-parity` executes the extracted SQL DDL, all four ANSI SQL Mode 2 queries, and the retention `DELETE` query against an in-memory `node:sqlite` (`DatabaseSync`) database, verifying index creation, `perf_slow` parity with MongoDB Pipeline 1, result parity, `8`-session / `40`-step bounds, zero Mode 2 mutations, and deletion of only out-of-window `/legacy` rows.
- `storage-readonly-and-templates` confirms zero dataset mutations and verifies Mode 2 report template fields (`Delta vs. prior window`, `--compare-prev`, `ux-report.mjs`) plus `<20 sessions` guidance across all four `SKILL.md` files.
- `storage-ux-report-cli` validates both MongoDB and SQL `scripts/ux-report.mjs` ES module templates via `node --check`, confirms required CLI flags, `COMPARE_HOTSPOT_LIMIT`, `REPEATABLE READ READ ONLY` snapshot isolation on SQL, and read-only env vars with zero write statements, and executes `buildComparisonWindows`, `computeHotspotDeltas`, and `formatDeltaLine` in `node:vm` across all delta statuses (including `possibly_new` and `possibly_resolved` under cap truncation), per-row `lowSample` guards, zero-session safety, and `<20 sessions` low-confidence boundaries.

## How to get to it (user POV)

- Implement `lib/ux-telemetry/store.ts` and indexes or DDL from `references/storage-adapters.md` during Mode 1.
- Run the four read-only MongoDB pipelines or SQL queries in Mode 2 and present the prioritized UX report before changing UI code.

## Driving it with verify-skill.mjs

Preconditions:

- Node.js 22 or newer is installed with `node:sqlite` (`DatabaseSync`).
- `node .agents/skills/verify/scripts/verify-skill.mjs launch --run-id verify-storage` exited `0` and seeded 10 `/checkout` friction sessions (`sess-long` with 46 events), 1 noisy `/pricing` session with 15 rage clicks, and 30-day-old `/legacy` events.
- `node .agents/skills/verify/scripts/verify-skill.mjs doctor --run-id verify-storage` exited `0` with `"ok": true`.

- **Execute extracted index, pipeline, SQL, and delta CLI code.** Run `node .agents/skills/verify/scripts/verify-skill.mjs drive storage-analytics --run-id verify-storage`. Exit code is `0`, stdout prints `"ok": true`, and all 24 checks pass.
- **Inspect aggregation, SQL, and delta CLI proof.** Read `<artifactsDir>/storage-analytics.json` and `<artifactsDir>/storage-analytics.log`. The JSON output confirms MongoDB and SQL `/checkout` `rage_click` (`10` unique sessions, `10` events) outranks `/pricing` (`1` unique session, `15` events), `returnedTimelines: 8`, `longSessionStepCount: 40`, `chronological: true`, zero Mode 2 mutations, retention deletion of exactly the `2` `/legacy` rows, both `ux-report.mjs` templates pass `node --check`, disjoint 14-day comparison windows reject invalid `--days`, and `computeHotspotDeltas` computes all five statuses accurately.
- **Clean up staging.** Run `node .agents/skills/verify/scripts/verify-skill.mjs cleanup --run-id verify-storage`. Stdout reports `"stagingRemoved": true` and lists `storage-analytics.json` and `storage-analytics.log` under `survivingArtifacts`.

## Gotchas

- The in-memory MongoDB evaluator executes the exact JS pipelines extracted from `staged/shared/storage-adapters.md`. Adding a new MongoDB aggregation operator requires adding support for it in `verify-skill.mjs`.
- SQL blocks are matched by section heading (`Table & Indexes`, `Retention Cleanup`, `Top Friction Hotspots`, `Route Traffic`, `Sample Anonymized Friction Session Timelines`, and `Back-Navigation Loops`) rather than block position.
- SQL execution runs via `node:sqlite` (`DatabaseSync`). PostgreSQL-specific dialect details (`TIMESTAMPTZ`, `NOW() - INTERVAL '60 days'`, Prisma migrations, Drizzle runtime queries) and live MongoDB TTL expiry or index build options remain unverified against a live database server.
