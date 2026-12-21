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

## SQL & ORM Adapters (Postgres, Prisma, Drizzle, SQLite)

Use the same `UxTelemetryStore` contract with a dedicated `ux_events` table. Store `timestamp` in UTC (`TIMESTAMPTZ` in PostgreSQL, or ISO-8601 UTC `TEXT` strings with millisecond precision and trailing `Z` in SQLite, such as `new Date(...).toISOString()`). SQLite compares `TEXT` timestamps lexicographically, so mixed formats break range filters. Map `event.meta?.fieldName ?? null` into `field_name` so `COALESCE(target_track_id, target_selector, field_name)` stays portable ANSI SQL.

### Table & Indexes (`ux_events`)

Run this DDL once in a migration or setup script (PostgreSQL deployments may use `JSONB` instead of `TEXT` for `meta_json`):

```sql
CREATE TABLE IF NOT EXISTS ux_events (
  event_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  timestamp TIMESTAMPTZ NOT NULL,
  type TEXT NOT NULL,
  route TEXT NOT NULL,
  prev_route TEXT,
  target_track_id TEXT,
  target_selector TEXT,
  field_name TEXT,
  device_class TEXT NOT NULL,
  duration_ms INTEGER,
  meta_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_ux_events_type_route_ts
  ON ux_events (type, route, timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_ux_events_session_ts
  ON ux_events (session_id, timestamp ASC);
```

### Prisma Schema Snippet

```prisma
model UxEvent {
  eventId        String   @id @map("event_id")
  sessionId      String   @map("session_id")
  timestamp      DateTime
  type           String
  route          String
  prevRoute      String?  @map("prev_route")
  targetTrackId  String?  @map("target_track_id")
  targetSelector String?  @map("target_selector")
  fieldName      String?  @map("field_name")
  deviceClass    String   @map("device_class")
  durationMs     Int?     @map("duration_ms")
  metaJson       String?  @map("meta_json")

  @@index([type, route, timestamp(sort: Desc)], map: "idx_ux_events_type_route_ts")
  @@index([sessionId, timestamp(sort: Asc)], map: "idx_ux_events_session_ts")
  @@map("ux_events")
}
```

### Drizzle Schema Snippet (`pgTable`)

```ts
import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const uxEvents = pgTable(
  "ux_events",
  {
    eventId: text("event_id").primaryKey(),
    sessionId: text("session_id").notNull(),
    timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
    type: text("type").notNull(),
    route: text("route").notNull(),
    prevRoute: text("prev_route"),
    targetTrackId: text("target_track_id"),
    targetSelector: text("target_selector"),
    fieldName: text("field_name"),
    deviceClass: text("device_class").notNull(),
    durationMs: integer("duration_ms"),
    metaJson: text("meta_json"),
  },
  (table) => [
    index("idx_ux_events_type_route_ts").on(
      table.type,
      table.route,
      table.timestamp.desc(),
    ),
    index("idx_ux_events_session_ts").on(table.sessionId, table.timestamp.asc()),
  ],
);
```

### Retention Cleanup

Schedule a periodic job (or monthly table partitioning) to delete rows older than 60 days. Pass a UTC timestamp value computed in app code (for example `new Date(Date.now() - 60 * 86_400_000).toISOString()`) as `:cutoff_ts`:

```sql
DELETE FROM ux_events
WHERE timestamp < :cutoff_ts;
```

In PostgreSQL, callers running inline SQL can use `DELETE FROM ux_events WHERE timestamp < NOW() - INTERVAL '60 days';` directly.

### Mode 2 SQL Queries (Read-Only)

These queries use portable ANSI SQL for PostgreSQL 12+ and SQLite 3.25+. Adapt parameter placeholders to your driver (`$1, $2` for `pg`, tagged template parameters for Prisma `$queryRaw` or Drizzle `sql`, and `:name` for SQLite / `node:sqlite`).

#### 1. Top Friction Hotspots (Ranked by Unique Affected Sessions)

```sql
SELECT
  route,
  type,
  COALESCE(target_track_id, target_selector, field_name) AS target,
  device_class,
  COUNT(*) AS event_count,
  COUNT(DISTINCT session_id) AS unique_sessions
FROM ux_events
WHERE timestamp >= :from_ts
  AND timestamp <= :to_ts
  AND type IN ('rage_click', 'dead_click', 'form_error', 'form_abandon', 'js_error', 'api_error', 'perf_slow')
GROUP BY route, type, COALESCE(target_track_id, target_selector, field_name), device_class
ORDER BY unique_sessions DESC, event_count DESC
LIMIT 25;
```

#### 2. Route Traffic & Dwell Time

```sql
SELECT
  route,
  COUNT(*) AS views,
  COUNT(DISTINCT session_id) AS unique_sessions,
  CAST(ROUND(AVG(duration_ms)) AS INTEGER) AS avg_duration_ms
FROM ux_events
WHERE timestamp >= :from_ts
  AND timestamp <= :to_ts
  AND type = 'page_view'
GROUP BY route
ORDER BY unique_sessions DESC, views DESC
LIMIT 25;
```

#### 3. Sample Anonymized Friction Session Timelines

Select up to 8 most recently affected sessions for `:target_route`, then return the first 40 chronological steps in the window per session (matching MongoDB Pipeline 3's `$slice: 40` cap):

```sql
WITH friction_sessions AS (
  SELECT
    session_id,
    MAX(timestamp) AS last_friction_at
  FROM ux_events
  WHERE timestamp >= :from_ts
    AND timestamp <= :to_ts
    AND route = :target_route
    AND type IN ('rage_click', 'dead_click', 'form_error', 'form_abandon', 'js_error', 'api_error', 'perf_slow')
  GROUP BY session_id
  ORDER BY last_friction_at DESC
  LIMIT 8
),
ranked_steps AS (
  SELECT
    e.session_id,
    e.timestamp AS t,
    e.type,
    e.route,
    COALESCE(e.target_track_id, e.target_selector, e.field_name) AS target,
    e.duration_ms,
    e.meta_json,
    ROW_NUMBER() OVER (PARTITION BY e.session_id ORDER BY e.timestamp ASC) AS step_num
  FROM ux_events e
  INNER JOIN friction_sessions fs ON fs.session_id = e.session_id
  WHERE e.timestamp >= :from_ts
    AND e.timestamp <= :to_ts
)
SELECT
  session_id,
  t,
  type,
  route,
  target,
  duration_ms,
  meta_json
FROM ranked_steps
WHERE step_num <= 40
ORDER BY session_id ASC, t ASC;
```

#### 4. Back-Navigation Loops

Comparing opposite route pairs (such as `/cart -> /checkout` and `/checkout -> /cart`) highlights immediate back-navigation loops, matching MongoDB Pipeline 4.

```sql
SELECT
  prev_route AS from_route,
  route AS to_route,
  COUNT(*) AS transitions,
  COUNT(DISTINCT session_id) AS unique_sessions
FROM ux_events
WHERE timestamp >= :from_ts
  AND timestamp <= :to_ts
  AND type = 'page_view'
  AND prev_route IS NOT NULL
GROUP BY prev_route, route
ORDER BY unique_sessions DESC, transitions DESC
LIMIT 25;
```

## Local Read-Only Analysis Script (Recommended)

When instrumenting a project in Mode 1, consider adding a small read-only script (e.g., `scripts/ux-report.mjs` or `npm run ux:report -- --days 14`) that connects using the app's configured read-only DB URI (e.g., `MONGODB_URI`) and prints compact JSON/Markdown summaries to stdout. That makes Mode 2 fast, repeatable, and safe across Devin, Codex, Antigravity, and Factory Droid.
