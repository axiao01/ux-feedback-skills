---
name: react-ux-feedback
description: >-
  Instrument React applications (Vite, Create React App, or Rspack with React
  Router or TanStack Router) to record privacy-safe user activity and UX
  friction telemetry into the project's existing backend database (database-agnostic,
  with first-class MongoDB support), then analyze live usage data and suggest
  code-backed UI/UX improvements. Use when setting up telemetry in a React SPA
  or analyzing recorded telemetry to improve user experience.
compatibility: >-
  Targeted at Claude Code, Devin, Codex, Antigravity, and Factory Droid for
  React SPA projects with an external backend API. Database-agnostic (MongoDB,
  Postgres, Prisma, Drizzle, or custom stores).
---

# React UX feedback loop

Use this skill in two distinct phases.

- **Mode 1, Instrument.** Add a lightweight, privacy-safe client collector inside the React app and wire `POST /api/ux-telemetry` into the project's existing backend API and database.
- **Mode 2, Analyze and suggest.** Query aggregated behavioral and friction summaries from that database, map hotspots back to React components, and propose prioritized UI/UX changes for human review before editing UI code.

Choose the mode that matches the user's request. If the app has no telemetry yet, start with Mode 1.

## Mode 1. Instrument the React application

### 1. Inspect the project first

Before writing code, identify these items.

1. **Bundler and language.** Check `package.json` for `vite`, `react-scripts`, or `@rspack/core`, and check TypeScript vs. JavaScript.
2. **Router.** Check for `react-router-dom` or `react-router`, `@tanstack/react-router`, or plain History API routing.
3. **Backend API and database.** Check where the SPA sends API requests and which database it uses (`mongodb`, `mongoose`, `@prisma/client`, `drizzle-orm`, `pg`, or another store). Never introduce a second database if the project already has one.
4. **Existing analytics, CORS, CSP, or consent banners.** Respect existing consent state and Content-Security-Policy `connect-src` rules.

### 2. Design the event contract

Read [references/event-schema.md](./references/event-schema.md) and define the typed event schema and validation rules shared between the React collector and the backend ingest endpoint.

Non-negotiable privacy rules apply.

- Never capture raw input values, passwords, emails, tokens, query-string secrets, or sensitive DOM text.
- Store an anonymous, rotated `sessionId` in `sessionStorage` instead of raw PII.
- Honor the kill-switch env var (`VITE_UX_TELEMETRY_ENABLED` for Vite or `REACT_APP_UX_TELEMETRY_ENABLED` for Create React App) and any consent flag in the app.

### 3. Implement the client collector and backend ingest route

Read [references/react-tracker.md](./references/react-tracker.md) and implement these pieces.

1. A lightweight `<UxTelemetryProvider>` mounted once inside the router root (`src/App.tsx` or `src/main.tsx`) that captures:
   - Route transitions (`page_view`) with `prevRoute` and `durationMs`
   - Semantic interactive clicks (`click`) preferring `data-track` and `data-testid`
   - Friction signals including `rage_click`, `dead_click`, `form_error`, `form_abandon`, `js_error`, `api_error`, and `perf_slow`
   - Batched delivery via `navigator.sendBeacon` and `fetch(..., { keepalive: true })` so rendering is never blocked
2. An optional `ErrorBoundary` hook that reports `js_error` with the component name and sanitized message (never props or state PII).
3. A `POST /api/ux-telemetry` endpoint in the project's existing backend API that validates payloads, enforces size and batch caps, strips unexpected fields, configures CORS for the React origin, and writes via a thin storage adapter.
4. Stable `data-track="<area>.<action>"` attributes on primary user journeys (navigation, forms, CTAs, modals, checkout, settings) so Mode 2 maps cleanly back to JSX components.

### 4. Wire the storage adapter

Read [references/storage-adapters.md](./references/storage-adapters.md) and implement the storage adapter inside the backend service matching the project's database.

- Keep ingestion and querying behind a thin module (`lib/ux-telemetry/store.ts`) exposing `saveEvents(events)` and summary methods.
- For MongoDB (`mongodb` or `mongoose`), store documents in `ux_events` with a TTL index on `timestamp` (default 30 to 90 days) and compound indexes on `{ type: 1, route: 1, timestamp: -1 }` and `{ sessionId: 1, timestamp: 1 }`.
- For SQL stacks (Prisma, Drizzle, Postgres, SQLite), create an indexed `ux_events` table and a retention cleanup job.
- Optionally copy the read-only `scripts/ux-report.mjs` script from [references/storage-adapters.md](./references/storage-adapters.md) (`npm run ux:report -- --days 14 --compare-prev`) for fast, repeatable Mode 2 runs.

### 5. Verify instrumentation

Before finishing Mode 1, complete these checks.

1. Run typecheck, lint, and build commands in the React app and the backend service.
2. Send a sample batch containing valid events and an invalid or oversized payload to `POST /api/ux-telemetry` and inspect the HTTP responses and stored records.
3. Confirm stored documents match the schema, indexes exist, and zero PII or input values appear.

## Mode 2. Analyze live telemetry and suggest UX improvements

### 1. Query aggregated summaries

Read [references/storage-adapters.md](./references/storage-adapters.md) and query the telemetry store using bounded, read-only aggregations over an explicit time window (default last 7 or 14 days). When `scripts/ux-report.mjs` is present, run `node scripts/ux-report.mjs --days 14 --format markdown` (or add `--compare-prev` after shipping a fix). Never dump raw collections.

Collect these five views.

1. **Friction hotspots.** Top `(route, type, target)` pairs ranked by unique `sessionId` count instead of raw event count.
2. **Route engagement and exits.** Visits, median or p95 dwell time, exit rate, and immediate back-navigation loops (`route -> prevRoute -> route`).
3. **Form friction.** Forms and fields with the highest `form_error` and `form_abandon` rates.
4. **Reliability and speed.** Top `js_error`, `api_error`, and `perf_slow` routes and actions.
5. **Representative timelines.** 5 to 10 anonymized, bounded session timelines from the highest-friction routes to see the event sequence.

If sample sizes are small (for example `<20 sessions` in any single or compared window), explicitly call out low statistical confidence in the report.

### 2. Map evidence back to React code

For each top friction finding:

- Locate the matching route module (`src/pages/**`, `src/routes/**`) and component (`src/components/**/*.tsx`) using `route`, `data-track`, `data-testid`, or selector.
- Inspect state transitions, loading and error feedback, validation messages, mobile viewport behavior (`viewport.deviceClass`), and accessibility.
- Separate real UX defects (unclear affordance, missing loading state, small mobile tap target, confusing error copy, slow API request) from noise.

### 3. Present a prioritized UX report first

Do not silently rewrite UI code before presenting findings unless the user explicitly asked to auto-implement fixes.

Output a concise report using this template.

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

End by asking which numbered suggestions the user wants implemented.

### 4. Implement approved changes and define verification

Once the user selects items:

- Make focused, minimal edits in the React components.
- Preserve or improve `data-track` attributes so before/after hotspot keys stay comparable.
- Run typecheck, build, and tests, then verify after deploy with `node scripts/ux-report.mjs --days 7 --compare-prev --format markdown` against the stated target metric and confirm adjacent actions did not regress.

## Guardrails

- **Privacy first.** Never log form values, credentials, auth tokens, emails, phone numbers, or sensitive text.
- **Bounded queries only.** Always filter by `timestamp` range and `$limit` or `LIMIT` when reading the database.
- **Read-only during analysis.** Mode 2 database access runs read and aggregation queries only and never mutates or deletes production data.
- **Human-in-the-loop by default.** Present code-backed UX suggestions first and wait for user selection before modifying UI components.
