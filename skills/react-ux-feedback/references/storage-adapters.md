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

When instrumenting a project in Mode 1, consider adding a self-contained read-only script at `scripts/ux-report.mjs` (wired to `"ux:report": "node scripts/ux-report.mjs"` in `package.json`). It connects using a read-only DB URI, enforces bounded date windows and row limits, and prints compact Markdown or JSON to stdout. That makes Mode 2 analysis and post-fix before-vs-after verification fast, repeatable, and safe across Claude Code, Devin, Codex, Antigravity, and Factory Droid.

### CLI Flags & Output Contract

| Flag | Default | Validation and behavior |
| --- | --- | --- |
| `--days <n>` | `14` | Integer from `1` to `90`. Defines the current window `[now - days, now]`. |
| `--compare-prev` | `false` | Queries the immediately preceding disjoint window of equal length and prints hotspot deltas. |
| `--format <markdown\|json>` | `markdown` | Selects human-readable Markdown or machine-readable JSON on stdout. |
| `--route <path>` | (none) | Optional exact route filter applied to hotspot, route, loop, and `totalSessions` queries. Scoping `totalSessions` intentionally triggers the `<20 sessions` low-confidence warning when that route has small traffic. |

Exit non-zero (with a concise error on stderr) if the required DB URI env var is unset or any CLI flag is invalid. When either the current or comparison window contains fewer than 20 unique sessions, emit a low-confidence warning banner in Markdown and `"lowConfidence": true` in JSON.

### Comparison Window & Delta Contract

Use disjoint inclusive windows so MongoDB (`$gte` / `$lte`) and SQL (`>=` / `<=`) never double-count boundary events. Share this contract across adapters and verification tests:

```ts
export interface UxWindowRange {
  days: number;
  from: Date;
  to: Date;
  prevFrom: Date;
  prevTo: Date;
}

export interface UxHotspotRow {
  route: string;
  type: string;
  target: string | null;
  deviceClass: string;
  eventCount: number;
  uniqueSessions: number;
}

export type UxDeltaStatus =
  | "new"
  | "resolved"
  | "possibly_new"
  | "possibly_resolved"
  | "improved"
  | "regressed"
  | "unchanged";

export interface UxHotspotDelta {
  route: string;
  type: string;
  target: string | null;
  deviceClass: string;
  currentSessions: number;
  prevSessions: number;
  currentEventCount: number;
  prevEventCount: number;
  currentRatePct: number;
  prevRatePct: number;
  deltaPctPoints: number;
  lowSample: boolean;
  status: UxDeltaStatus;
}

export interface UxDeltaOptions {
  /** Query limit used for current and previous hotspot lists. Marks missing rows as possibly_new/possibly_resolved when a list hits this cap. */
  hotspotLimit?: number;
  /** Minimum max(currentSessions, prevSessions) required before classifying improved/regressed (default 5). */
  minRowSessions?: number;
}

export interface UxComparisonSummary {
  currentTotalSessions: number;
  prevTotalSessions: number;
  lowConfidence: boolean;
  possiblyTruncated: boolean;
  hotspotLimit: number | null;
  deltas: UxHotspotDelta[];
}

export function buildComparisonWindows(days: number, now: Date = new Date()): UxWindowRange {
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    throw new RangeError(`--days must be an integer between 1 and 90 (received ${days})`);
  }
  const spanMs = days * 86_400_000;
  const to = new Date(now.getTime());
  const from = new Date(to.getTime() - spanMs);
  const prevFrom = new Date(from.getTime() - spanMs);
  const prevTo = new Date(from.getTime() - 1);
  return { days, from, to, prevFrom, prevTo };
}

export function computeHotspotDeltas(
  current: UxHotspotRow[],
  previous: UxHotspotRow[],
  currentTotalSessions: number,
  prevTotalSessions: number,
  options: UxDeltaOptions = {},
): UxComparisonSummary {
  const hotspotLimit = options.hotspotLimit ?? null;
  const minRowSessions = options.minRowSessions ?? 5;
  const currentTruncated = hotspotLimit !== null && current.length >= hotspotLimit;
  const prevTruncated = hotspotLimit !== null && previous.length >= hotspotLimit;
  const round1 = (n: number): number => Math.round(n * 10) / 10;
  const ratePct = (sessions: number, total: number): number =>
    total <= 0 ? 0 : round1((sessions / total) * 100);
  const keyOf = (row: UxHotspotRow): string =>
    `${row.route}|${row.type}|${row.target ?? "(none)"}|${row.deviceClass}`;

  const curMap = new Map<string, UxHotspotRow>();
  for (const row of current) curMap.set(keyOf(row), row);

  const prevMap = new Map<string, UxHotspotRow>();
  for (const row of previous) prevMap.set(keyOf(row), row);

  const keys = new Set<string>([...curMap.keys(), ...prevMap.keys()]);
  const deltas: UxHotspotDelta[] = [];

  for (const key of keys) {
    const cur = curMap.get(key);
    const prev = prevMap.get(key);
    const sample = cur ?? prev!;
    const currentSessions = cur?.uniqueSessions ?? 0;
    const prevSessions = prev?.uniqueSessions ?? 0;
    const currentEventCount = cur?.eventCount ?? 0;
    const prevEventCount = prev?.eventCount ?? 0;
    const currentRatePct = ratePct(currentSessions, currentTotalSessions);
    const prevRatePct = ratePct(prevSessions, prevTotalSessions);
    const deltaPctPoints = round1(currentRatePct - prevRatePct);
    const lowSample = Math.max(currentSessions, prevSessions) < minRowSessions;

    let status: UxDeltaStatus;
    if (prevSessions === 0 && currentSessions > 0) {
      status = prevTruncated ? "possibly_new" : "new";
    } else if (currentSessions === 0 && prevSessions > 0) {
      status = currentTruncated ? "possibly_resolved" : "resolved";
    } else if (lowSample) {
      status = "unchanged";
    } else if (deltaPctPoints < -0.5) {
      status = "improved";
    } else if (deltaPctPoints > 0.5) {
      status = "regressed";
    } else {
      status = "unchanged";
    }

    deltas.push({
      route: sample.route,
      type: sample.type,
      target: sample.target ?? null,
      deviceClass: sample.deviceClass,
      currentSessions,
      prevSessions,
      currentEventCount,
      prevEventCount,
      currentRatePct,
      prevRatePct,
      deltaPctPoints,
      lowSample,
      status,
    });
  }

  deltas.sort((a, b) => {
    const maxDiff =
      Math.max(b.currentSessions, b.prevSessions) -
      Math.max(a.currentSessions, a.prevSessions);
    if (maxDiff !== 0) return maxDiff;
    return Math.abs(b.deltaPctPoints) - Math.abs(a.deltaPctPoints);
  });

  return {
    currentTotalSessions,
    prevTotalSessions,
    lowConfidence: currentTotalSessions < 20 || prevTotalSessions < 20,
    possiblyTruncated: currentTruncated || prevTruncated,
    hotspotLimit,
    deltas,
  };
}

export function formatDeltaLine(d: UxHotspotDelta): string {
  const target = d.target ?? "(none)";
  const sign = d.deltaPctPoints > 0 ? "+" : "";
  const sampleNote = d.lowSample ? ", low sample" : "";
  return `\`${d.type}\` on \`${target}\` (\`${d.route}\`, \`${d.deviceClass}\`): ${d.prevRatePct.toFixed(1)}% -> ${d.currentRatePct.toFixed(1)}% (${sign}${d.deltaPctPoints.toFixed(1)}pp, ${d.status}${sampleNote})`;
}
```

### MongoDB Read-Only Report Script (`scripts/ux-report.mjs`)

Copy this self-contained ES module into `scripts/ux-report.mjs` for projects using the official `mongodb` Node driver. Prefer a read-only database user in `MONGODB_READONLY_URI`.

```mjs
#!/usr/bin/env node
import { MongoClient } from "mongodb";

const DISPLAY_HOTSPOT_LIMIT = 25;
const COMPARE_HOTSPOT_LIMIT = 200;

const FRICTION_TYPES = [
  "rage_click",
  "dead_click",
  "form_error",
  "form_abandon",
  "js_error",
  "api_error",
  "perf_slow",
];

function parseArgs(argv) {
  const opts = { days: 14, comparePrev: false, format: "markdown", route: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--compare-prev") {
      opts.comparePrev = true;
    } else if (arg === "--days") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) {
        throw new Error(`Invalid --days value: ${raw ?? "(missing)"}`);
      }
      opts.days = Number(raw);
    } else if (arg === "--format") {
      const raw = argv[++i];
      if (raw !== "markdown" && raw !== "json") {
        throw new Error(`Invalid --format value: ${raw ?? "(missing)"}. Use markdown or json.`);
      }
      opts.format = raw;
    } else if (arg === "--route") {
      const raw = argv[++i];
      if (!raw || raw.startsWith("--")) {
        throw new Error("Missing value for --route.");
      }
      opts.route = raw;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  return opts;
}

function buildComparisonWindows(days, now = new Date()) {
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    throw new RangeError(`--days must be an integer between 1 and 90 (received ${days})`);
  }
  const spanMs = days * 86_400_000;
  const to = new Date(now.getTime());
  const from = new Date(to.getTime() - spanMs);
  const prevFrom = new Date(from.getTime() - spanMs);
  const prevTo = new Date(from.getTime() - 1);
  return { days, from, to, prevFrom, prevTo };
}

function computeHotspotDeltas(current, previous, currentTotalSessions, prevTotalSessions, options = {}) {
  const hotspotLimit = options.hotspotLimit ?? null;
  const minRowSessions = options.minRowSessions ?? 5;
  const currentTruncated = hotspotLimit !== null && current.length >= hotspotLimit;
  const prevTruncated = hotspotLimit !== null && previous.length >= hotspotLimit;
  const round1 = (n) => Math.round(n * 10) / 10;
  const ratePct = (sessions, total) => (total <= 0 ? 0 : round1((sessions / total) * 100));
  const keyOf = (row) => `${row.route}|${row.type}|${row.target ?? "(none)"}|${row.deviceClass}`;

  const curMap = new Map(current.map((row) => [keyOf(row), row]));
  const prevMap = new Map(previous.map((row) => [keyOf(row), row]));
  const keys = new Set([...curMap.keys(), ...prevMap.keys()]);
  const deltas = [];

  for (const key of keys) {
    const cur = curMap.get(key);
    const prev = prevMap.get(key);
    const sample = cur ?? prev;
    const currentSessions = cur?.uniqueSessions ?? 0;
    const prevSessions = prev?.uniqueSessions ?? 0;
    const currentEventCount = cur?.eventCount ?? 0;
    const prevEventCount = prev?.eventCount ?? 0;
    const currentRatePct = ratePct(currentSessions, currentTotalSessions);
    const prevRatePct = ratePct(prevSessions, prevTotalSessions);
    const deltaPctPoints = round1(currentRatePct - prevRatePct);
    const lowSample = Math.max(currentSessions, prevSessions) < minRowSessions;

    let status;
    if (prevSessions === 0 && currentSessions > 0) status = prevTruncated ? "possibly_new" : "new";
    else if (currentSessions === 0 && prevSessions > 0) status = currentTruncated ? "possibly_resolved" : "resolved";
    else if (lowSample) status = "unchanged";
    else if (deltaPctPoints < -0.5) status = "improved";
    else if (deltaPctPoints > 0.5) status = "regressed";
    else status = "unchanged";

    deltas.push({
      route: sample.route,
      type: sample.type,
      target: sample.target ?? null,
      deviceClass: sample.deviceClass,
      currentSessions,
      prevSessions,
      currentEventCount,
      prevEventCount,
      currentRatePct,
      prevRatePct,
      deltaPctPoints,
      lowSample,
      status,
    });
  }

  deltas.sort((a, b) => {
    const maxDiff =
      Math.max(b.currentSessions, b.prevSessions) -
      Math.max(a.currentSessions, a.prevSessions);
    if (maxDiff !== 0) return maxDiff;
    return Math.abs(b.deltaPctPoints) - Math.abs(a.deltaPctPoints);
  });

  return {
    currentTotalSessions,
    prevTotalSessions,
    lowConfidence: currentTotalSessions < 20 || prevTotalSessions < 20,
    possiblyTruncated: currentTruncated || prevTruncated,
    hotspotLimit,
    deltas,
  };
}

function formatDeltaLine(d) {
  const target = d.target ?? "(none)";
  const sign = d.deltaPctPoints > 0 ? "+" : "";
  const sampleNote = d.lowSample ? ", low sample" : "";
  return `\`${d.type}\` on \`${target}\` (\`${d.route}\`, \`${d.deviceClass}\`): ${d.prevRatePct.toFixed(1)}% -> ${d.currentRatePct.toFixed(1)}% (${sign}${d.deltaPctPoints.toFixed(1)}pp, ${d.status}${sampleNote})`;
}

async function queryWindow(col, from, to, route, hotspotLimit) {
  const baseMatch = { timestamp: { $gte: from, $lte: to } };
  if (route) baseMatch.route = route;

  const [sessionCountRows, hotspots, routes, loops] = await Promise.all([
    col
      .aggregate([
        { $match: baseMatch },
        { $group: { _id: "$sessionId" } },
        { $count: "totalSessions" },
      ])
      .toArray(),
    col
      .aggregate([
        { $match: { ...baseMatch, type: { $in: FRICTION_TYPES } } },
        {
          $group: {
            _id: {
              route: "$route",
              type: "$type",
              target: { $ifNull: ["$target.trackId", { $ifNull: ["$target.selector", "$meta.fieldName"] }] },
              deviceClass: "$viewport.deviceClass",
            },
            eventCount: { $sum: 1 },
            sessions: { $addToSet: "$sessionId" },
          },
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
          },
        },
        { $sort: { uniqueSessions: -1, eventCount: -1 } },
        { $limit: hotspotLimit },
      ])
      .toArray(),
    col
      .aggregate([
        { $match: { ...baseMatch, type: "page_view" } },
        {
          $group: {
            _id: "$route",
            views: { $sum: 1 },
            sessions: { $addToSet: "$sessionId" },
            avgDurationMs: { $avg: "$durationMs" },
          },
        },
        {
          $project: {
            _id: 0,
            route: "$_id",
            views: 1,
            uniqueSessions: { $size: "$sessions" },
            avgDurationMs: { $round: ["$avgDurationMs", 0] },
          },
        },
        { $sort: { uniqueSessions: -1, views: -1 } },
        { $limit: 25 },
      ])
      .toArray(),
    col
      .aggregate([
        { $match: { ...baseMatch, type: "page_view", prevRoute: { $ne: null } } },
        {
          $group: {
            _id: { from: "$prevRoute", to: "$route" },
            transitions: { $sum: 1 },
            sessions: { $addToSet: "$sessionId" },
          },
        },
        {
          $project: {
            _id: 0,
            from: "$_id.from",
            to: "$_id.to",
            transitions: 1,
            uniqueSessions: { $size: "$sessions" },
          },
        },
        { $sort: { uniqueSessions: -1, transitions: -1 } },
        { $limit: 25 },
      ])
      .toArray(),
  ]);

  return {
    totalSessions: sessionCountRows[0]?.totalSessions ?? 0,
    hotspots,
    routes,
    loops,
  };
}

function renderMarkdown(report) {
  const lines = [];
  const label = report.comparePrev
    ? `last ${report.days} days (${report.current.totalSessions} vs. ${report.previous.totalSessions} sessions)`
    : `last ${report.days} days (${report.current.totalSessions} sessions)`;
  lines.push(`## UX Telemetry Report (${label})`);
  if (report.route) lines.push(`Route filter: \`${report.route}\``);
  if (report.lowConfidence) {
    lines.push("");
    lines.push("> Low statistical confidence: fewer than 20 sessions in one or more windows. Treat rankings as directional only.");
  }

  lines.push("");
  lines.push("### Top Friction Hotspots");
  if (report.current.hotspots.length === 0) {
    lines.push("- None in this window.");
  } else {
    for (const h of report.current.hotspots.slice(0, DISPLAY_HOTSPOT_LIMIT)) {
      const target = h.target ?? "(none)";
      const rate = report.current.totalSessions > 0
        ? ((h.uniqueSessions / report.current.totalSessions) * 100).toFixed(1)
        : "0.0";
      lines.push(
        `- \`${h.type}\` on \`${target}\` (\`${h.route}\`, \`${h.deviceClass}\`): ${h.uniqueSessions}/${report.current.totalSessions} sessions (${rate}%, ${h.eventCount} events)`,
      );
    }
  }

  if (report.comparison) {
    lines.push("");
    lines.push("### Delta vs. Prior Window");
    if (report.comparison.possiblyTruncated) {
      lines.push(
        `> Note: one or both windows hit the ${report.comparison.hotspotLimit}-hotspot query cap. Items marked possibly_new or possibly_resolved may have crossed the rank cutoff.`,
      );
    }
    if (report.comparison.deltas.length === 0) {
      lines.push("- No hotspots in either window.");
    } else {
      for (const d of report.comparison.deltas.slice(0, DISPLAY_HOTSPOT_LIMIT)) {
        lines.push(`- ${formatDeltaLine(d)}`);
      }
    }
  }

  lines.push("");
  lines.push("### Route Traffic");
  for (const r of report.current.routes) {
    lines.push(`- \`${r.route}\`: ${r.uniqueSessions} sessions, ${r.views} views, avg ${r.avgDurationMs ?? 0}ms`);
  }

  lines.push("");
  lines.push("### Back-Navigation Loops");
  for (const l of report.current.loops) {
    lines.push(`- \`${l.from}\` -> \`${l.to}\`: ${l.uniqueSessions} sessions (${l.transitions} transitions)`);
  }
  return `${lines.join("\n")}\n`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const windows = buildComparisonWindows(opts.days);
  const uri = process.env.MONGODB_READONLY_URI || process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("Missing MONGODB_READONLY_URI (or MONGODB_URI).");
  }

  const hotspotLimit = opts.comparePrev ? COMPARE_HOTSPOT_LIMIT : DISPLAY_HOTSPOT_LIMIT;
  const client = new MongoClient(uri, { readPreference: "secondaryPreferred" });
  try {
    await client.connect();
    const col = client.db().collection("ux_events");
    const current = await queryWindow(col, windows.from, windows.to, opts.route, hotspotLimit);
    const previous = opts.comparePrev
      ? await queryWindow(col, windows.prevFrom, windows.prevTo, opts.route, hotspotLimit)
      : null;
    const comparison = previous
      ? computeHotspotDeltas(
          current.hotspots,
          previous.hotspots,
          current.totalSessions,
          previous.totalSessions,
          { hotspotLimit },
        )
      : null;
    const lowConfidence = comparison
      ? comparison.lowConfidence
      : current.totalSessions < 20;

    const report = {
      days: opts.days,
      route: opts.route,
      comparePrev: opts.comparePrev,
      lowConfidence,
      windows: {
        from: windows.from.toISOString(),
        to: windows.to.toISOString(),
        prevFrom: opts.comparePrev ? windows.prevFrom.toISOString() : null,
        prevTo: opts.comparePrev ? windows.prevTo.toISOString() : null,
      },
      current,
      previous,
      comparison,
    };

    if (opts.format === "json") {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(renderMarkdown(report));
    }
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
```

### SQL Read-Only Report Script (`scripts/ux-report.mjs`)

Copy this self-contained ES module into `scripts/ux-report.mjs` for PostgreSQL projects using `pg`. Every query runs inside a `BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY` transaction that rolls back on exit so all queries read one frozen MVCC snapshot and PostgreSQL enforces read-only execution. Prefer a read-only role in `DATABASE_READONLY_URL`.

```mjs
#!/usr/bin/env node
import pg from "pg";

const { Pool } = pg;
const DISPLAY_HOTSPOT_LIMIT = 25;
const COMPARE_HOTSPOT_LIMIT = 200;

function parseArgs(argv) {
  const opts = { days: 14, comparePrev: false, format: "markdown", route: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--compare-prev") {
      opts.comparePrev = true;
    } else if (arg === "--days") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) {
        throw new Error(`Invalid --days value: ${raw ?? "(missing)"}`);
      }
      opts.days = Number(raw);
    } else if (arg === "--format") {
      const raw = argv[++i];
      if (raw !== "markdown" && raw !== "json") {
        throw new Error(`Invalid --format value: ${raw ?? "(missing)"}. Use markdown or json.`);
      }
      opts.format = raw;
    } else if (arg === "--route") {
      const raw = argv[++i];
      if (!raw || raw.startsWith("--")) {
        throw new Error("Missing value for --route.");
      }
      opts.route = raw;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  return opts;
}

function buildComparisonWindows(days, now = new Date()) {
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    throw new RangeError(`--days must be an integer between 1 and 90 (received ${days})`);
  }
  const spanMs = days * 86_400_000;
  const to = new Date(now.getTime());
  const from = new Date(to.getTime() - spanMs);
  const prevFrom = new Date(from.getTime() - spanMs);
  const prevTo = new Date(from.getTime() - 1);
  return { days, from, to, prevFrom, prevTo };
}

function computeHotspotDeltas(current, previous, currentTotalSessions, prevTotalSessions, options = {}) {
  const hotspotLimit = options.hotspotLimit ?? null;
  const minRowSessions = options.minRowSessions ?? 5;
  const currentTruncated = hotspotLimit !== null && current.length >= hotspotLimit;
  const prevTruncated = hotspotLimit !== null && previous.length >= hotspotLimit;
  const round1 = (n) => Math.round(n * 10) / 10;
  const ratePct = (sessions, total) => (total <= 0 ? 0 : round1((sessions / total) * 100));
  const keyOf = (row) => `${row.route}|${row.type}|${row.target ?? "(none)"}|${row.deviceClass}`;

  const curMap = new Map(current.map((row) => [keyOf(row), row]));
  const prevMap = new Map(previous.map((row) => [keyOf(row), row]));
  const keys = new Set([...curMap.keys(), ...prevMap.keys()]);
  const deltas = [];

  for (const key of keys) {
    const cur = curMap.get(key);
    const prev = prevMap.get(key);
    const sample = cur ?? prev;
    const currentSessions = cur?.uniqueSessions ?? 0;
    const prevSessions = prev?.uniqueSessions ?? 0;
    const currentEventCount = cur?.eventCount ?? 0;
    const prevEventCount = prev?.eventCount ?? 0;
    const currentRatePct = ratePct(currentSessions, currentTotalSessions);
    const prevRatePct = ratePct(prevSessions, prevTotalSessions);
    const deltaPctPoints = round1(currentRatePct - prevRatePct);
    const lowSample = Math.max(currentSessions, prevSessions) < minRowSessions;

    let status;
    if (prevSessions === 0 && currentSessions > 0) status = prevTruncated ? "possibly_new" : "new";
    else if (currentSessions === 0 && prevSessions > 0) status = currentTruncated ? "possibly_resolved" : "resolved";
    else if (lowSample) status = "unchanged";
    else if (deltaPctPoints < -0.5) status = "improved";
    else if (deltaPctPoints > 0.5) status = "regressed";
    else status = "unchanged";

    deltas.push({
      route: sample.route,
      type: sample.type,
      target: sample.target ?? null,
      deviceClass: sample.deviceClass,
      currentSessions,
      prevSessions,
      currentEventCount,
      prevEventCount,
      currentRatePct,
      prevRatePct,
      deltaPctPoints,
      lowSample,
      status,
    });
  }

  deltas.sort((a, b) => {
    const maxDiff =
      Math.max(b.currentSessions, b.prevSessions) -
      Math.max(a.currentSessions, a.prevSessions);
    if (maxDiff !== 0) return maxDiff;
    return Math.abs(b.deltaPctPoints) - Math.abs(a.deltaPctPoints);
  });

  return {
    currentTotalSessions,
    prevTotalSessions,
    lowConfidence: currentTotalSessions < 20 || prevTotalSessions < 20,
    possiblyTruncated: currentTruncated || prevTruncated,
    hotspotLimit,
    deltas,
  };
}

function formatDeltaLine(d) {
  const target = d.target ?? "(none)";
  const sign = d.deltaPctPoints > 0 ? "+" : "";
  const sampleNote = d.lowSample ? ", low sample" : "";
  return `\`${d.type}\` on \`${target}\` (\`${d.route}\`, \`${d.deviceClass}\`): ${d.prevRatePct.toFixed(1)}% -> ${d.currentRatePct.toFixed(1)}% (${sign}${d.deltaPctPoints.toFixed(1)}pp, ${d.status}${sampleNote})`;
}

async function queryWindow(client, from, to, route, hotspotLimit) {
  const params = route ? [from.toISOString(), to.toISOString(), route] : [from.toISOString(), to.toISOString()];
  const routeClause = route ? "AND route = $3" : "";
  const hotspotParams = [...params, hotspotLimit];
  const limitPlaceholder = `$${hotspotParams.length}`;

  const totalRes = await client.query(
    `SELECT COUNT(DISTINCT session_id) AS total_sessions
     FROM ux_events
     WHERE timestamp >= $1 AND timestamp <= $2 ${routeClause};`,
    params,
  );
  const hotspotRes = await client.query(
    `SELECT
       route,
       type,
       COALESCE(target_track_id, target_selector, field_name) AS target,
       device_class,
       COUNT(*) AS event_count,
       COUNT(DISTINCT session_id) AS unique_sessions
     FROM ux_events
     WHERE timestamp >= $1
       AND timestamp <= $2
       ${routeClause}
       AND type IN ('rage_click', 'dead_click', 'form_error', 'form_abandon', 'js_error', 'api_error', 'perf_slow')
     GROUP BY route, type, COALESCE(target_track_id, target_selector, field_name), device_class
     ORDER BY unique_sessions DESC, event_count DESC
     LIMIT ${limitPlaceholder};`,
    hotspotParams,
  );
  const routeRes = await client.query(
    `SELECT
       route,
       COUNT(*) AS views,
       COUNT(DISTINCT session_id) AS unique_sessions,
       CAST(ROUND(AVG(duration_ms)) AS INTEGER) AS avg_duration_ms
     FROM ux_events
     WHERE timestamp >= $1
       AND timestamp <= $2
       ${routeClause}
       AND type = 'page_view'
     GROUP BY route
     ORDER BY unique_sessions DESC, views DESC
     LIMIT 25;`,
    params,
  );
  const loopRes = await client.query(
    `SELECT
       prev_route AS from_route,
       route AS to_route,
       COUNT(*) AS transitions,
       COUNT(DISTINCT session_id) AS unique_sessions
     FROM ux_events
     WHERE timestamp >= $1
       AND timestamp <= $2
       ${routeClause}
       AND type = 'page_view'
       AND prev_route IS NOT NULL
     GROUP BY prev_route, route
     ORDER BY unique_sessions DESC, transitions DESC
     LIMIT 25;`,
    params,
  );

  return {
    totalSessions: Number(totalRes.rows[0]?.total_sessions ?? 0),
    hotspots: hotspotRes.rows.map((r) => ({
      route: r.route,
      type: r.type,
      target: r.target ?? null,
      deviceClass: r.device_class,
      eventCount: Number(r.event_count),
      uniqueSessions: Number(r.unique_sessions),
    })),
    routes: routeRes.rows.map((r) => ({
      route: r.route,
      views: Number(r.views),
      uniqueSessions: Number(r.unique_sessions),
      avgDurationMs: r.avg_duration_ms === null ? null : Number(r.avg_duration_ms),
    })),
    loops: loopRes.rows.map((r) => ({
      from: r.from_route,
      to: r.to_route,
      transitions: Number(r.transitions),
      uniqueSessions: Number(r.unique_sessions),
    })),
  };
}

function renderMarkdown(report) {
  const lines = [];
  const label = report.comparePrev
    ? `last ${report.days} days (${report.current.totalSessions} vs. ${report.previous.totalSessions} sessions)`
    : `last ${report.days} days (${report.current.totalSessions} sessions)`;
  lines.push(`## UX Telemetry Report (${label})`);
  if (report.route) lines.push(`Route filter: \`${report.route}\``);
  if (report.lowConfidence) {
    lines.push("");
    lines.push("> Low statistical confidence: fewer than 20 sessions in one or more windows. Treat rankings as directional only.");
  }

  lines.push("");
  lines.push("### Top Friction Hotspots");
  if (report.current.hotspots.length === 0) {
    lines.push("- None in this window.");
  } else {
    for (const h of report.current.hotspots.slice(0, DISPLAY_HOTSPOT_LIMIT)) {
      const target = h.target ?? "(none)";
      const rate = report.current.totalSessions > 0
        ? ((h.uniqueSessions / report.current.totalSessions) * 100).toFixed(1)
        : "0.0";
      lines.push(
        `- \`${h.type}\` on \`${target}\` (\`${h.route}\`, \`${h.deviceClass}\`): ${h.uniqueSessions}/${report.current.totalSessions} sessions (${rate}%, ${h.eventCount} events)`,
      );
    }
  }

  if (report.comparison) {
    lines.push("");
    lines.push("### Delta vs. Prior Window");
    if (report.comparison.possiblyTruncated) {
      lines.push(
        `> Note: one or both windows hit the ${report.comparison.hotspotLimit}-hotspot query cap. Items marked possibly_new or possibly_resolved may have crossed the rank cutoff.`,
      );
    }
    if (report.comparison.deltas.length === 0) {
      lines.push("- No hotspots in either window.");
    } else {
      for (const d of report.comparison.deltas.slice(0, DISPLAY_HOTSPOT_LIMIT)) {
        lines.push(`- ${formatDeltaLine(d)}`);
      }
    }
  }

  lines.push("");
  lines.push("### Route Traffic");
  for (const r of report.current.routes) {
    lines.push(`- \`${r.route}\`: ${r.uniqueSessions} sessions, ${r.views} views, avg ${r.avgDurationMs ?? 0}ms`);
  }

  lines.push("");
  lines.push("### Back-Navigation Loops");
  for (const l of report.current.loops) {
    lines.push(`- \`${l.from}\` -> \`${l.to}\`: ${l.uniqueSessions} sessions (${l.transitions} transitions)`);
  }
  return `${lines.join("\n")}\n`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const windows = buildComparisonWindows(opts.days);
  const connectionString = process.env.DATABASE_READONLY_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Missing DATABASE_READONLY_URL (or DATABASE_URL).");
  }

  const hotspotLimit = opts.comparePrev ? COMPARE_HOTSPOT_LIMIT : DISPLAY_HOTSPOT_LIMIT;
  const pool = new Pool({ connectionString });
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const current = await queryWindow(client, windows.from, windows.to, opts.route, hotspotLimit);
    const previous = opts.comparePrev
      ? await queryWindow(client, windows.prevFrom, windows.prevTo, opts.route, hotspotLimit)
      : null;
    await client.query("ROLLBACK");

    const comparison = previous
      ? computeHotspotDeltas(
          current.hotspots,
          previous.hotspots,
          current.totalSessions,
          previous.totalSessions,
          { hotspotLimit },
        )
      : null;
    const lowConfidence = comparison
      ? comparison.lowConfidence
      : current.totalSessions < 20;

    const report = {
      days: opts.days,
      route: opts.route,
      comparePrev: opts.comparePrev,
      lowConfidence,
      windows: {
        from: windows.from.toISOString(),
        to: windows.to.toISOString(),
        prevFrom: opts.comparePrev ? windows.prevFrom.toISOString() : null,
        prevTo: opts.comparePrev ? windows.prevTo.toISOString() : null,
      },
      current,
      previous,
      comparison,
    };

    if (opts.format === "json") {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(renderMarkdown(report));
    }
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
```
