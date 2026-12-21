#!/usr/bin/env node
/**
 * Zero-dependency checkout friction walkthrough using Node 22.13+ built-in node:sqlite.
 * Mirrors the ux_events DDL, Mode 2 hotspot SQL query, and delta helper contract
 * from shared/storage-adapters.md using simulated checkout telemetry.
 */

const ANCHOR_DATE = new Date("2026-12-20T00:00:00.000Z");
const COMPARE_HOTSPOT_LIMIT = 200;

const UX_EVENTS_DDL = `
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
`;

const HOTSPOTS_SQL = `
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
LIMIT :hotspot_limit;
`;

const TOTAL_SESSIONS_SQL = `
SELECT COUNT(DISTINCT session_id) AS total_sessions
FROM ux_events
WHERE timestamp >= :from_ts
  AND timestamp <= :to_ts;
`;

async function loadSqliteSafe() {
  const originalEmitWarning = process.emitWarning;
  process.emitWarning = (warning, ...args) => {
    const name = typeof warning === "object" && warning !== null ? warning.name : args[0];
    if (name === "ExperimentalWarning") return;
    return originalEmitWarning.call(process, warning, ...args);
  };
  try {
    return await import("node:sqlite");
  } finally {
    process.emitWarning = originalEmitWarning;
  }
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

function seedWindow(insertStmt, { prefix, windowStartMs, totalSessions, rageClickSessions, formErrorSessions }) {
  let seq = 1;
  const nextId = () => `${prefix}-evt-${String(seq++).padStart(4, "0")}`;

  for (let i = 0; i < totalSessions; i += 1) {
    const sessionId = `${prefix}-sess-${String(i + 1).padStart(3, "0")}`;
    const baseMs = windowStartMs + (i + 1) * 60 * 60 * 1000;
    const isRageClick = i < rageClickSessions;
    const isFormError = i >= rageClickSessions && i < rageClickSessions + formErrorSessions;
    const deviceClass = isFormError ? "desktop" : "mobile";

    insertStmt.run({
      ":event_id": nextId(),
      ":session_id": sessionId,
      ":timestamp": new Date(baseMs).toISOString(),
      ":type": "page_view",
      ":route": "/checkout",
      ":prev_route": "/cart",
      ":target_track_id": null,
      ":target_selector": null,
      ":field_name": null,
      ":device_class": deviceClass,
      ":duration_ms": 14200,
      ":meta_json": null,
    });

    if (isRageClick) {
      insertStmt.run({
        ":event_id": nextId(),
        ":session_id": sessionId,
        ":timestamp": new Date(baseMs + 4000).toISOString(),
        ":type": "rage_click",
        ":route": "/checkout",
        ":prev_route": null,
        ":target_track_id": "checkout.submit",
        ":target_selector": null,
        ":field_name": null,
        ":device_class": "mobile",
        ":duration_ms": null,
        ":meta_json": JSON.stringify({ clickCount: 4 }),
      });
    }

    if (isFormError) {
      insertStmt.run({
        ":event_id": nextId(),
        ":session_id": sessionId,
        ":timestamp": new Date(baseMs + 5000).toISOString(),
        ":type": "form_error",
        ":route": "/checkout",
        ":prev_route": null,
        ":target_track_id": "checkout.postal-code",
        ":target_selector": null,
        ":field_name": "postalCode",
        ":device_class": "desktop",
        ":duration_ms": null,
        ":meta_json": JSON.stringify({ fieldName: "postalCode", reason: "patternMismatch" }),
      });
    }
  }
}

function queryHotspots(db, fromIso, toIso, hotspotLimit) {
  const rows = db.prepare(HOTSPOTS_SQL).all({
    ":from_ts": fromIso,
    ":to_ts": toIso,
    ":hotspot_limit": hotspotLimit,
  });
  return rows.map((row) => ({
    route: row.route,
    type: row.type,
    target: row.target,
    deviceClass: row.device_class,
    eventCount: Number(row.event_count),
    uniqueSessions: Number(row.unique_sessions),
  }));
}

function queryTotalSessions(db, fromIso, toIso) {
  const row = db.prepare(TOTAL_SESSIONS_SQL).get({ ":from_ts": fromIso, ":to_ts": toIso });
  return Number(row?.total_sessions ?? 0);
}

async function main() {
  const { DatabaseSync } = await loadSqliteSafe();
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(UX_EVENTS_DDL);

    const windows = buildComparisonWindows(14, ANCHOR_DATE);
    const insertStmt = db.prepare(`
      INSERT INTO ux_events (
        event_id, session_id, timestamp, type, route, prev_route,
        target_track_id, target_selector, field_name, device_class, duration_ms, meta_json
      ) VALUES (
        :event_id, :session_id, :timestamp, :type, :route, :prev_route,
        :target_track_id, :target_selector, :field_name, :device_class, :duration_ms, :meta_json
      )
    `);

    // Prior 14 days (before fix): 184 unique sessions on /checkout.
    seedWindow(insertStmt, {
      prefix: "prev",
      windowStartMs: windows.prevFrom.getTime(),
      totalSessions: 184,
      rageClickSessions: 33,
      formErrorSessions: 12,
    });

    // Current 14 days (after fix): 190 unique sessions on /checkout.
    seedWindow(insertStmt, {
      prefix: "cur",
      windowStartMs: windows.from.getTime(),
      totalSessions: 190,
      rageClickSessions: 4,
      formErrorSessions: 12,
    });

    const prevFromIso = windows.prevFrom.toISOString();
    const prevToIso = windows.prevTo.toISOString();
    const curFromIso = windows.from.toISOString();
    const curToIso = windows.to.toISOString();

    const prevTotal = queryTotalSessions(db, prevFromIso, prevToIso);
    const curTotal = queryTotalSessions(db, curFromIso, curToIso);
    const prevHotspots = queryHotspots(db, prevFromIso, prevToIso, COMPARE_HOTSPOT_LIMIT);
    const curHotspots = queryHotspots(db, curFromIso, curToIso, COMPARE_HOTSPOT_LIMIT);

    const summary = computeHotspotDeltas(curHotspots, prevHotspots, curTotal, prevTotal, {
      hotspotLimit: COMPARE_HOTSPOT_LIMIT,
    });

    const pct = (count, total) => `${((count / total) * 100).toFixed(1)}%`;

    console.log(`## 1. Mode 2 UX Telemetry Report (Before fix, ${prevTotal} sessions)`);
    console.log("");
    console.log(`Window: ${prevFromIso} to ${prevToIso}`);
    console.log("");
    for (const h of prevHotspots) {
      console.log(
        `- \`${h.route}\` \`${h.type}\` on \`${h.target}\` (\`${h.deviceClass}\`): ${h.uniqueSessions}/${prevTotal} (${pct(h.uniqueSessions, prevTotal)})`,
      );
    }
    console.log("");
    console.log("Top finding: `[High]` Repeated clicks on submit button (`src/components/CheckoutForm.tsx`)");
    console.log("Cause: Button stays enabled without a loading state during the 1.4s payment request.");
    console.log("");
    console.log("## 2. Approved Minimal Component Diff (src/components/CheckoutForm.tsx)");
    console.log("");
    console.log("```diff");
    console.log("--- a/src/components/CheckoutForm.tsx");
    console.log("+++ b/src/components/CheckoutForm.tsx");
    console.log("@@ -42,4 +42,4 @@ export function CheckoutForm({ submitting }: { submitting: boolean }) {");
    console.log('- <button data-track="checkout.submit" type="submit">');
    console.log("-   Complete Purchase");
    console.log('+ <button data-track="checkout.submit" type="submit" disabled={submitting}>');
    console.log('+   {submitting ? "Processing..." : "Complete Purchase"}');
    console.log("```");
    console.log("");
    console.log(`## 3. Post-Fix Verification (--compare-prev, ${curTotal} vs. ${prevTotal} sessions)`);
    console.log("");
    console.log(`Window: ${curFromIso} to ${curToIso} (hotspotLimit: ${summary.hotspotLimit})`);
    console.log("");
    for (const d of summary.deltas) {
      console.log(`- ${formatDeltaLine(d)}`);
    }
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
