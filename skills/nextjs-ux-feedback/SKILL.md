---
name: nextjs-ux-feedback
description: >-
  Instrument Next.js applications to record privacy-safe user activity and UX
  friction telemetry into the application's own database (database-agnostic,
  with first-class MongoDB support), then query and analyze live usage data to
  diagnose friction and recommend code-backed UI/UX improvements. Use when
  setting up user activity tracking in a Next.js app or analyzing recorded
  telemetry to improve user experience.
compatibility: >-
  Targeted at Claude Code, Devin, Codex, Antigravity, and Factory Droid for
  Next.js (App Router or Pages Router) projects. Database-agnostic (MongoDB,
  Postgres, Prisma, Drizzle, or custom stores).
---

# Next.js UX Feedback Loop

Use this skill in two distinct phases:

- **Mode 1, Instrument.** Write a lightweight, privacy-safe user activity tracker and ingestion endpoint directly into a Next.js app, wired into whatever database the app uses.
- **Mode 2, Analyze and suggest.** Query aggregated behavioral and friction summaries from that database, map hotspots back to the Next.js codebase, and propose prioritized UI/UX improvements for human review before editing UI code.

Choose the mode that matches the user's request. If the app has no telemetry yet, start with Mode 1.

---

## Mode 1: Instrument the Next.js Application

### 1. Inspect the Project First
Before writing code, identify:
1. **Next.js router & language:** App Router (`app/`) vs. Pages Router (`pages/`), TypeScript vs. JavaScript.
2. **Database & data layer:** Check `package.json` and existing DB utilities (e.g., `mongodb`, `mongoose`, `@prisma/client`, `drizzle-orm`, `pg`, `@supabase/supabase-js`). Never introduce a second database if the app already has one.
3. **Existing analytics, middleware, CSP, or cookie/consent banners:** Respect existing consent mechanisms and Content-Security-Policy rules.

### 2. Design the Event Contract
Read [references/event-schema.md](./references/event-schema.md) and define the project's typed event schema and validation rules.

Non-negotiable privacy rules:
- **Never** capture raw input/textarea values, passwords, emails, tokens, query-string secrets, or sensitive DOM text.
- Use an anonymous, rotated `sessionId` (e.g., `sessionStorage`) rather than raw PII.
- Honor a kill-switch env var (`NEXT_PUBLIC_UX_TELEMETRY_ENABLED`) and any consent flag in the app.

### 3. Implement the Client Collector & Ingest Route
Read [references/nextjs-tracker.md](./references/nextjs-tracker.md) and implement:
1. A lightweight client tracker mounted once at the root layout (`app/layout.tsx` or `pages/_app.tsx`) that captures:
   - Route transitions (`page_view`) with `prevRoute` and `durationMs`
   - Semantic interactive clicks (`click`) preferring `data-track` / `data-testid`
   - Friction signals: `rage_click`, `dead_click`, `form_error`, `form_abandon`, `js_error`, `api_error`, and `perf_slow`
   - Batched delivery via `navigator.sendBeacon` / `fetch(..., { keepalive: true })` so UX is never blocked.
2. A Next.js ingest route (`/api/ux-telemetry`) that validates payloads, enforces event count and body size caps, strips unexpected fields, and writes via a thin storage adapter.
3. Add stable `data-track="<feature>.<action>"` attributes to primary user journeys (navigation, forms, CTAs, modals, checkout/settings) so future analytics map cleanly to JSX components.

### 4. Wire the Storage Adapter (Database-Agnostic)
Read [references/storage-adapters.md](./references/storage-adapters.md) and implement the storage adapter matching the project's database:
- Keep ingestion and querying behind a thin module (`lib/ux-telemetry/store.ts`) exposing `saveEvents(events)`, `getFrictionHotspots`, `getRouteMetrics`, and `getSampleFrictionSessions`.
- For **MongoDB** (`mongodb` or `mongoose`), store documents in a dedicated `ux_events` collection with a **TTL index** on `timestamp` (default 30 to 90 days) and compound indexes on `{ type: 1, route: 1, timestamp: -1 }` and `{ sessionId: 1, timestamp: 1 }`.
- For SQL/ORM stacks (Prisma, Drizzle, Postgres, etc.), add an indexed `ux_events` table and a retention/cleanup mechanism.
- Optionally copy the read-only `scripts/ux-report.mjs` script from [references/storage-adapters.md](./references/storage-adapters.md) (`npm run ux:report -- --days 14 --compare-prev`) for fast, repeatable Mode 2 runs.

### 5. Verify Instrumentation
Before finishing Mode 1:
1. Run the project's typecheck / lint / build command to confirm zero regressions.
2. Exercise the ingest route (unit test or local dev check) with a sample batch containing valid events and an invalid/oversized payload.
3. Confirm stored records match the schema, have indexes configured, and contain zero PII or input values.

---

## Mode 2: Analyze Live Telemetry & Suggest UX Improvements

### 1. Query Aggregated Summaries Without Dumping Raw Collections
Read [references/storage-adapters.md](./references/storage-adapters.md) and query the telemetry store using bounded, read-only aggregations (e.g., MongoDB aggregation pipelines or SQL `GROUP BY` queries) over an explicit time window (default: last 7 or 14 days). When `scripts/ux-report.mjs` is present, run `node scripts/ux-report.mjs --days 14 --format markdown` (or add `--compare-prev` after shipping a fix).

Collect these 5 views:
1. **Friction hotspots:** Top `(route, type, target)` pairs ranked by unique `sessionId` count (not just raw event count, so one user doesn't skew priorities).
2. **Route engagement & exits:** Visits, median/p95 dwell time, exit rate, and immediate back-navigation loops (`route -> prevRoute -> route`).
3. **Form friction:** Fields/forms with the highest `form_error` and `form_abandon` rates.
4. **Reliability & speed:** Top `js_error`, `api_error`, and `perf_slow` routes/actions.
5. **Representative timelines:** 5 to 10 anonymized, bounded session timelines from the highest-friction routes to understand *sequence* (what the user tried before giving up).

If sample sizes are very small (e.g., <20 sessions in any single or compared window), explicitly call out low statistical confidence in your report.

### 2. Map Evidence Back to Next.js Code
For each top friction finding:
- Locate the corresponding Next.js route (`app/**/page.tsx` or `pages/**`) and component using `route`, `data-track`, `data-testid`, or selector.
- Inspect layout, state transitions, loading/error feedback, validation messages, mobile viewport behavior (`viewport.deviceClass`), and accessibility.
- Distinguish real UX defects (unclear affordance, missing loading state, broken mobile tap target, confusing error copy, slow server action) from harmless noise.

### 3. Present a Prioritized UX Report First
**Do not silently rewrite UI code before presenting findings** unless the user explicitly asked you to auto-implement fixes.

Output a concise, decision-ready report structured as:

```markdown
## UX Telemetry Report (<date range>, <N> sessions)

> Low statistical confidence: fewer than 20 sessions in one or more windows. Treat rankings as directional only.

### Top Findings & Suggestions

1. **[High] <Short problem title> - `<route>`**
   - **Evidence:** <X> of <Y> sessions (<Z>%) triggered `<event type>` on `<data-track / selector>` (mostly `<mobile|desktop>`).
   - **Delta vs. prior window (optional, with `--compare-prev`):** <e.g., `rage_click` rate 17.9% -> 2.1% (-15.8pp, improved) across 184 vs. 176 sessions.>
   - **Code location:** `<path/to/Component.tsx>`
   - **Likely root cause:** <Concrete diagnosis grounded in the component code.>
   - **Suggested UI/UX change:** <Specific, minimal change to make.>
   - **Metric to verify:** <e.g., reduce rage_click rate on `checkout.submit` from 18% to <3%.>
```

End by asking the user which numbered suggestions they want implemented.

### 4. Implement Approved Changes & Define Verification
Once the user selects items to implement:
- Make focused, minimal UI/UX changes in the Next.js components.
- Ensure interactive elements keep or improve `data-track` attributes so before/after hotspot keys stay comparable.
- Run typecheck/build/tests, then verify after deploy with `node scripts/ux-report.mjs --days 7 --compare-prev --format markdown` against the stated target metric and confirm adjacent actions did not regress.

---

## Guardrails

- **Privacy first:** Never log form values, credentials, auth tokens, emails, phone numbers, or sensitive text.
- **Bounded queries only:** Always filter by `timestamp` range and `$limit` / `LIMIT` results when reading from the database.
- **Read-only during analysis:** Mode 2 database access must only run read/aggregation queries and never mutate or delete production user data.
- **Human-in-the-loop by default:** Present code-backed UX suggestions first and wait for user selection before modifying UI components.
