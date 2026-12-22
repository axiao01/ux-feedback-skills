---
name: vuetify-ux-feedback
description: >-
  Self-contained skill to instrument Vue 3 and Vuetify 3 (or Nuxt 3 with
  vuetify-nuxt-module) applications with privacy-safe user activity and UX
  friction telemetry into the project's own database (database-agnostic, with
  first-class MongoDB support), including Vuetify teleported overlays, v-form
  validation, and Vuetify selectors, then analyze live usage data and suggest
  code-backed UI/UX improvements. Use when working on a Vue 3 + Vuetify 3 app.
compatibility: >-
  Targeted at Claude Code, Devin, Codex, Antigravity, and Factory Droid for
  Vue 3 + Vuetify 3 (Vite SPA or Nuxt 3) projects. Database-agnostic (MongoDB,
  Postgres, Prisma, Drizzle, or custom stores).
---

# Vuetify 3 UX feedback loop

This skill is self-contained for Vue 3 + Vuetify 3 (and Nuxt 3 with `vuetify-nuxt-module`). You do not need to install `vue-ux-feedback` separately. Use it in two distinct phases.

- **Mode 1, Instrument.** Write a lightweight, privacy-safe client plugin and ingestion endpoint tailored to Vuetify 3 DOM patterns, wired into the project's existing database.
- **Mode 2, Analyze and suggest.** Query aggregated behavioral and friction summaries from that database, map hotspots back to Vuetify components, and propose prioritized UI/UX changes for human review before editing UI code.

Choose the mode that matches the user's request. If the app has no telemetry yet, start with Mode 1.

## Mode 1. Instrument the Vue 3 and Vuetify 3 application

### 1. Inspect the project first

Before writing code, identify these items.

1. **Framework and Vuetify version.** Confirm `vue` v3 and `vuetify` v3 in `package.json`, and detect Vite SPA (`vite`, `vue-router`) vs. Nuxt 3 (`nuxt`, `vuetify-nuxt-module`).
2. **Backend API and database.** Check where the SPA posts API data, or inspect Nuxt `server/api/` and database packages (`mongodb`, `mongoose`, `@prisma/client`, `drizzle-orm`, `pg`, or another store). Never introduce a second database if the project already has one.
3. **Existing analytics, CORS, CSP, or consent banners.** Respect existing consent state and Content-Security-Policy rules.

### 2. Design the event contract

Read [references/event-schema.md](./references/event-schema.md) and define the typed event schema and validation rules shared by the client plugin and `/api/ux-telemetry`.

Non-negotiable privacy rules apply.

- Never capture raw input values, passwords, emails, tokens, query-string secrets, or sensitive DOM text.
- Store an anonymous, rotated `sessionId` in `sessionStorage` instead of raw PII.
- Place `data-ux-private` directly on sensitive teleported overlay content (such as a `v-card` inside `v-dialog`), because overlays mount inside `.v-overlay-container` outside the page wrapper.
- Honor the kill-switch env var (`VITE_UX_TELEMETRY_ENABLED` for Vite SPAs or `NUXT_PUBLIC_UX_TELEMETRY_ENABLED` for Nuxt 3) and any consent flag in the app.

### 3. Implement the Vuetify-aware client plugin and ingest route

Read [references/vuetify-tracker.md](./references/vuetify-tracker.md) and implement these pieces.

1. A lightweight client plugin (`app.use(uxTelemetryPlugin, { router })` in `src/main.ts` for Vite SPAs, or `plugins/ux-telemetry.client.ts` for Nuxt 3) that captures:
   - Route transitions (`page_view`) via `router.afterEach` with `prevRoute` and `durationMs`
   - Semantic interactive clicks (`click`) resolving `[data-track]` across Vuetify input attribute fallthrough (`.v-input`)
   - Friction signals including `rage_click`, `dead_click` (using Vuetify interactive class allowlists and ignoring `.v-overlay__scrim`), `form_error` (hooking `v-form` `:rules` validation and `.v-input--error` transitions), `form_abandon`, `js_error`, `api_error`, and `perf_slow`
   - Vue component errors by chaining `app.config.errorHandler` without swallowing any existing handler
   - Batched delivery via `navigator.sendBeacon` and `fetch(..., { keepalive: true })` so rendering is never blocked
2. An ingest endpoint: `server/api/ux-telemetry.post.ts` for Nuxt 3, or `POST /api/ux-telemetry` on the existing backend API for Vue 3 SPAs. Validate payloads, enforce size and batch caps, strip unexpected fields, and write via a thin storage adapter.
3. Stable `data-track="<area>.<action>"` attributes on primary Vuetify elements (`v-btn`, `v-list-item`, `v-form`, `v-text-field`, `v-select`, and interactive children inside `v-dialog` or `v-menu`).

### 4. Wire the storage adapter

Read [references/storage-adapters.md](./references/storage-adapters.md) and implement the storage adapter matching the project's database.

- Keep ingestion and querying behind a thin module (`lib/ux-telemetry/store.ts` or `server/utils/ux-telemetry/store.ts`) exposing `saveEvents(events)` and summary methods.
- For MongoDB (`mongodb` or `mongoose`), store documents in `ux_events` with a TTL index on `timestamp` (default 30 to 90 days) and compound indexes on `{ type: 1, route: 1, timestamp: -1 }` and `{ sessionId: 1, timestamp: 1 }`.
- For SQL stacks (Prisma, Drizzle, Postgres, SQLite), create an indexed `ux_events` table and a retention cleanup job.
- Optionally copy the read-only `scripts/ux-report.mjs` script from [references/storage-adapters.md](./references/storage-adapters.md) (`npm run ux:report -- --days 14 --compare-prev`) for fast, repeatable Mode 2 runs.

### 5. Verify instrumentation

Before finishing Mode 1, complete these checks.

1. Run typecheck (`vue-tsc` or `nuxi typecheck`), lint, and build commands to confirm zero regressions.
2. Send a sample batch containing valid events and an invalid or oversized payload to `POST /api/ux-telemetry` and inspect the responses and stored records.
3. Confirm `v-form` validation errors, teleported `v-dialog` clicks, and `data-ux-private` label omission produce clean, PII-free documents with configured indexes.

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

### 2. Map evidence back to Vuetify components

For each top friction finding:

- Locate the matching route (`src/router/**`, `src/views/**/*.vue`, `pages/**/*.vue`) and Vuetify component (`v-form`, `v-dialog`, `v-data-table`, `v-select`, `v-navigation-drawer`) using `route`, `data-track`, `data-testid`, or selector.
- Inspect `useDisplay()` mobile breakpoints, `density="compact"` touch targets on mobile viewports (`viewport.deviceClass === "mobile"`), `:loading` states on `v-btn`, and `:rules` validation error messages.
- Separate real UX defects (missing `:loading` spinner leading to `rage_click`, cramped compact button on mobile, confusing `:rules` copy, unclickable card styling) from noise.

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
   - **Code location:** `<path/to/Component.vue>`
   - **Likely root cause:** <Concrete diagnosis grounded in the component code.>
   - **Suggested UI/UX change:** <Specific, minimal change to make.>
   - **Metric to verify:** <e.g., reduce rage_click rate on `checkout.submit` from 18% to <3%.>
```

End by asking which numbered suggestions the user wants implemented.

### 4. Implement approved changes and define verification

Once the user selects items:

- Make focused, minimal edits in the `.vue` components.
- Preserve or improve `data-track` attributes so before/after hotspot keys stay comparable.
- Run typecheck, build, and tests, then verify after deploy with `node scripts/ux-report.mjs --days 7 --compare-prev --format markdown` against the stated target metric and confirm adjacent actions did not regress.

## Guardrails

- **Privacy first.** Never log form values, credentials, auth tokens, emails, phone numbers, or sensitive text.
- **Bounded queries only.** Always filter by `timestamp` range and `$limit` or `LIMIT` when reading the database.
- **Read-only during analysis.** Mode 2 database access runs read and aggregation queries only and never mutates or deletes production data.
- **Human-in-the-loop by default.** Present code-backed UX suggestions first and wait for user selection before modifying UI components.
