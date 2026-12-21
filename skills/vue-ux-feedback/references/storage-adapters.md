# Storage Adapters & Analysis Queries

Keep telemetry storage decoupled from the application and backend ingest endpoint behind a small adapter module (e.g., `lib/ux-telemetry/store.ts`):

```ts
export interface UxSummaryOptions {
  from: Date;
  to: Date;
  limit?: number; // default 20
}

export interface UxTelemetryStore {
  saveEvents(events: UxEvent[]): Promise<void>;
  getFrictionHotspots(opts: UxSummaryOptions): Promise<unknown[]>;
  getRouteMetrics(opts: UxSummaryOptions): Promise<unknown[]>;
  getSampleFrictionSessions(opts: UxSummaryOptions & { route?: string }): Promise<unknown[]>;
}
```

Implement the adapter using **the database already present in the project**.

---

## Ingest Endpoint Hosting (Full-Stack vs. SPA)

- **Full-stack frameworks:** Next.js (`app/api/ux-telemetry/route.ts` or `pages/api/ux-telemetry.ts`) and Nuxt 3 (`server/api/ux-telemetry.post.ts`) host `/api/ux-telemetry` directly inside the same repo.
- **SPA frameworks:** React and Vue 3 SPAs add `POST /api/ux-telemetry` to their existing backend API (Express, Fastify, Hono, NestJS, FastAPI, Go, Rails, or a serverless function). Configure CORS to allow the frontend origin and allow `connect-src` in Content-Security-Policy for the telemetry endpoint.

---

## MongoDB Adapter (First-Class Reference)

Works with either the official `mongodb` Node driver or `mongoose`.

### Collection & Indexes (`ux_events`)

Create these indexes once (in a migration/setup script or lazily on server startup):

```ts
// 1. Auto-expire raw events after 60 days (adjust to match retention policy)
await db.collection("ux_events").createIndex(
  { timestamp: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 60 }
);

// 2. Fast friction & route aggregations
await db.collection("ux_events").createIndex({ type: 1, route: 1, timestamp: -1 });

// 3. Reconstruct individual session timelines
await db.collection("ux_events").createIndex({ sessionId: 1, timestamp: 1 });
```

Persist `timestamp` as a native BSON `Date` (not a string) so TTL expiration and range queries work efficiently. Use `insertMany(docs, { ordered: false })` inside `saveEvents`.

### Mode 2 Aggregation Pipelines (Read-Only)

Always pass a bounded `from`/`to` date range and a `$limit`. Never run `.find({}).toArray()` over the full collection.

#### 1. Top Friction Hotspots (Ranked by Unique Affected Sessions)

```js
db.ux_events.aggregate([
  {
    $match: {
      timestamp: { $gte: from, $lte: to },
      type: { $in: ["rage_click", "dead_click", "form_error", "form_abandon", "js_error", "api_error", "perf_slow"] }
    }
  },
  {
    $group: {
      _id: {
        route: "$route",
        type: "$type",
        target: { $ifNull: ["$target.trackId", { $ifNull: ["$target.selector", "$meta.fieldName"] }] },
        deviceClass: "$viewport.deviceClass"
      },
      eventCount: { $sum: 1 },
      sessions: { $addToSet: "$sessionId" },
      sampleMeta: { $first: "$meta" }
    }
  },
  {
    $project: {
      _id: 0,
      route: "$_id.route",
      type: "$_id.type",
      target: "$_id.target",
      deviceClass: "$_id.deviceClass",
      eventCount: 1,
      uniqueSessions: { $size: "$sessions" },
      sampleMeta: 1
    }
  },
  { $sort: { uniqueSessions: -1, eventCount: -1 } },
  { $limit: 25 }
]);
```

#### 2. Route Traffic & Dwell Time

```js
db.ux_events.aggregate([
  {
    $match: {
      timestamp: { $gte: from, $lte: to },
      type: "page_view"
    }
  },
  {
    $group: {
      _id: "$route",
      views: { $sum: 1 },
      sessions: { $addToSet: "$sessionId" },
      avgDurationMs: { $avg: "$durationMs" }
    }
  },
  {
    $project: {
      _id: 0,
      route: "$_id",
      views: 1,
      uniqueSessions: { $size: "$sessions" },
      avgDurationMs: { $round: ["$avgDurationMs", 0] }
    }
  },
  { $sort: { uniqueSessions: -1 } },
  { $limit: 25 }
]);
```

#### 3. Sample Anonymized Friction Session Timelines

First find up to 8 `sessionId`s that hit a hotspot route/type, then fetch their chronological steps (bounded to 40 events per session):

```js
const frictionSessionIds = await db.ux_events.distinct("sessionId", {
  timestamp: { $gte: from, $lte: to },
  route: targetRoute,
  type: { $in: ["rage_click", "dead_click", "form_error", "form_abandon", "js_error", "api_error", "perf_slow"] }
});

const timelines = await db.ux_events.aggregate([
  { $match: { sessionId: { $in: frictionSessionIds.slice(0, 8) }, timestamp: { $gte: from, $lte: to } } },
  { $sort: { sessionId: 1, timestamp: 1 } },
  {
    $group: {
      _id: "$sessionId",
      steps: {
        $push: {
          t: "$timestamp",
          type: "$type",
          route: "$route",
          target: { $ifNull: ["$target.trackId", "$target.selector"] },
          durationMs: "$durationMs",
          meta: "$meta"
        }
      }
    }
  },
  { $project: { _id: 0, sessionId: "$_id", steps: { $slice: ["$steps", 40] } } }
]).toArray();
```

#### 4. Back-Navigation Loops

```js
db.ux_events.aggregate([
  {
    $match: {
      timestamp: { $gte: from, $lte: to },
      type: "page_view",
      prevRoute: { $ne: null }
    }
  },
  {
    $group: {
      _id: { from: "$prevRoute", to: "$route" },
      transitions: { $sum: 1 },
      sessions: { $addToSet: "$sessionId" }
    }
  },
  {
    $project: {
      _id: 0,
      from: "$_id.from",
      to: "$_id.to",
      transitions: 1,
      uniqueSessions: { $size: "$sessions" }
    }
  },
  { $sort: { uniqueSessions: -1, transitions: -1 } },
  { $limit: 25 }
]);
```

---

## Other Databases (Postgres, Prisma, Drizzle, SQLite, Custom)

When the project uses a non-MongoDB store, follow the same contract:
- **Table schema:** `ux_events(event_id PRIMARY KEY, session_id, timestamp, type, route, prev_route, target_track_id, target_selector, device_class, duration_ms, meta_json)`.
- **Indexes:** `(type, route, timestamp DESC)` and `(session_id, timestamp ASC)`.
- **Retention:** Schedule a periodic `DELETE FROM ux_events WHERE timestamp < NOW() - INTERVAL '60 days'` (or partition by month).
- **Analysis queries:** Mirror the 4 MongoDB aggregations above using `GROUP BY route, type, COALESCE(target_track_id, target_selector), device_class` and `COUNT(DISTINCT session_id)` with `LIMIT 25`.

## Local Read-Only Analysis Script (Recommended)

When instrumenting a project in Mode 1, consider adding a small read-only script (e.g., `scripts/ux-report.mjs` or `npm run ux:report -- --days 14`) that connects using the app's configured read-only DB URI (e.g., `MONGODB_URI`) and prints compact JSON/Markdown summaries to stdout. That makes Mode 2 fast, repeatable, and safe across Devin, Codex, Antigravity, and Factory Droid.
