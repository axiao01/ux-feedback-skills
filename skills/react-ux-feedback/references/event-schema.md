# Standard UX Event Schema & Privacy Rules

Use this contract across the client collector, `/api/ux-telemetry` ingest endpoint, and database storage adapter.

## Event Shape

```ts
export type UxEventType =
  | "page_view"
  | "click"
  | "rage_click"
  | "dead_click"
  | "form_error"
  | "form_abandon"
  | "js_error"
  | "api_error"
  | "perf_slow"
  | "custom";

export interface UxEventTarget {
  /** Preferred stable identifier from `data-track` or `data-testid`. */
  trackId?: string;
  /** Lowercase HTML tag name (e.g., "button", "a", "div", "input"). */
  tag?: string;
  /** ARIA role if present (e.g., "button", "dialog"). */
  role?: string;
  /** Bounded, non-sensitive CSS selector fallback (max 160 chars). */
  selector?: string;
  /** Short, sanitized label for non-input elements only (max 48 chars). */
  label?: string;
}

export interface UxEvent {
  /** Client-generated UUID or random ID for deduplication. */
  eventId: string;
  /** Anonymous session ID stored in sessionStorage (rotates per tab/session). */
  sessionId: string;
  /** ISO-8601 UTC timestamp (converted to Date when persisted). */
  timestamp: string;
  type: UxEventType;
  /** Normalized pathname without query string or hash (e.g., "/checkout"). */
  route: string;
  /** Previous normalized pathname if available. */
  prevRoute?: string;
  target?: UxEventTarget;
  viewport: {
    width: number;
    height: number;
    deviceClass: "mobile" | "tablet" | "desktop";
  };
  /** Optional timing in milliseconds (dwell time, interaction latency, API latency). */
  durationMs?: number;
  /** Small allowlisted scalar metadata (e.g., statusCode, fieldName, errorCode). */
  meta?: Record<string, string | number | boolean>;
}

export interface UxIngestPayload {
  appVersion?: string;
  events: UxEvent[];
}
```

## Server-Side Validation Rules

Enforce these limits in `/api/ux-telemetry`:
- Reject non-JSON or bodies larger than **64 KB**.
- Reject batches with more than **50 events**.
- Allowlist `type` against `UxEventType`; drop unknown event types.
- Normalize `route` and `prevRoute` to pathname-only (strip `?query` and `#hash`; replace dynamic IDs like UUIDs or 24-hex Mongo ObjectIds with `:id` when practical so aggregation groups cleanly).
- Truncate strings (`trackId <= 80`, `selector <= 160`, `label <= 48`, `meta` max 8 keys, values max 120 chars).
- Clamp `timestamp` to within ±5 minutes of server time (or overwrite with server `new Date()` if invalid) so broken client clocks don't corrupt time-window queries.

## Privacy & PII Redaction Rules

1. **Never capture field values:** For `input`, `textarea`, `select`, or `[contenteditable]`, record only `data-track` / `name` / `type` (e.g., `fieldName: "postalCode"`), never `value` or `textContent`.
2. **Never capture query strings or hashes:** URLs often contain reset tokens, OAuth codes, or emails. Store `window.location.pathname` only.
3. **Redact `label` aggressively:** Omit `label` entirely inside any element marked `data-ux-private` (or ancestor with `data-ux-private`). Strip email-like patterns, long digit sequences (≥6 digits), and bearer/UUID strings before sending.
4. **Anonymous sessions by default:** Generate `sessionId` with `crypto.randomUUID()` in `sessionStorage`. Do not attach user emails, names, or raw IP addresses to `ux_events`.
5. **Respect opt-out and consent:** Skip initialization if the framework kill-switch env var is not `"true"` (`NEXT_PUBLIC_UX_TELEMETRY_ENABLED`, `VITE_UX_TELEMETRY_ENABLED`, `NUXT_PUBLIC_UX_TELEMETRY_ENABLED`, or `REACT_APP_UX_TELEMETRY_ENABLED`) or if the app's consent state has not granted analytics permission.

## Ingest Abuse Protection & Rate Limiting

Apply these guards in `/api/ux-telemetry` before parsing or persisting events:
- **Same-origin / allowlist check:** Validate `Origin` (falling back to `Referer` origin when `Origin` is omitted) against the app's configured origin allowlist. Reject literal `"null"` or untrusted origins with HTTP `403`. Origin and referer checks reduce casual cross-site browser abuse only; non-browser scripts can spoof them easily, so never treat them as authentication.
- **Rate-limit keying (IP primary, proxy-safe):** Key rate limits by client IP from the socket `remoteAddress` (read `X-Forwarded-For` only when running behind a trusted reverse proxy that strips or overwrites client-supplied headers). Do not key solely on client-controlled `sessionId`, because rotating `sessionId` bypasses limits and triggers `maxKeys` eviction of legitimate buckets.
- **Shared NAT tradeoff and two-tier limits:** Office and carrier NAT gateways share one IP across many users, so aggressive per-IP limits paired with silent `429` drops can hide lost telemetry. Make limits configurable (for example `UX_TELEMETRY_RATE_LIMIT_PER_MIN`), log server-side `429` counts to spot throttled NAT traffic, and consider a two-tier limit (a higher per-IP ceiling such as `300` batches per minute paired with a per-`ip:sessionId` limit such as `60` batches per minute). Return HTTP `429` with `Retry-After` and bound in-memory state with `maxKeys` (default `10_000`) expired-entry pruning and oldest-key eviction.
- **Silent client drop on `429`:** Client collectors must treat HTTP `429` and network errors as silent drops: no tight retry loop, no error toast, and never block user interactions.

## Canonical Sanitization & Guard Helpers

Copy these zero-dependency helpers into your `/api/ux-telemetry` handler and client telemetry utility module:

```ts
export function normalizeRoute(rawRoute: string): string {
  const pathname = String(rawRoute || "").split("?")[0].split("#")[0].trim() || "/";
  return pathname
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ":id")
    .replace(/\b[0-9a-f]{24}\b/gi, ":id")
    .replace(/\/\d+(?=\/|$)/g, "/:id");
}

export function redactLabel(rawLabel: string, maxLength = 48): string {
  return String(rawLabel || "")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "[redacted]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[redacted]")
    .replace(/\b\d{6,}\b/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

export function isAllowedOrigin(
  originHeader: string | null,
  refererHeader: string | null,
  allowedOrigins: readonly string[],
): boolean {
  const rawOrigin = originHeader !== null && originHeader.trim() !== "" ? originHeader.trim() : null;
  if (rawOrigin === "null") return false;
  const candidate = rawOrigin ?? (refererHeader ? refererHeader.trim() : null);
  if (!candidate) return false;
  let candidateOrigin: string;
  try {
    candidateOrigin = new URL(candidate).origin;
  } catch {
    return false;
  }
  const allowlist = new Set<string>();
  for (const entry of allowedOrigins) {
    try {
      allowlist.add(new URL(entry).origin);
    } catch {
      continue;
    }
  }
  return allowlist.has(candidateOrigin);
}

export function createRateLimiter(
  maxRequests = 60,
  windowMs = 60_000,
  maxKeys = 10_000,
): { check(key: string, nowMs?: number): { allowed: boolean; remaining: number; retryAfterSec: number } } {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    check(key: string, nowMs = Date.now()) {
      if (!buckets.has(key) && buckets.size >= maxKeys) {
        for (const [entryKey, entry] of buckets) {
          if (nowMs >= entry.resetAt) buckets.delete(entryKey);
        }
        while (buckets.size >= maxKeys) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }
      const existing = buckets.get(key);
      if (!existing || nowMs >= existing.resetAt) {
        if (maxRequests <= 0) {
          buckets.set(key, { count: 0, resetAt: nowMs + windowMs });
          return { allowed: false, remaining: 0, retryAfterSec: Math.max(1, Math.ceil(windowMs / 1000)) };
        }
        buckets.set(key, { count: 1, resetAt: nowMs + windowMs });
        return { allowed: true, remaining: Math.max(0, maxRequests - 1), retryAfterSec: 0 };
      }
      if (existing.count >= maxRequests) {
        return {
          allowed: false,
          remaining: 0,
          retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000)),
        };
      }
      existing.count += 1;
      return { allowed: true, remaining: Math.max(0, maxRequests - existing.count), retryAfterSec: 0 };
    },
  };
}
```
