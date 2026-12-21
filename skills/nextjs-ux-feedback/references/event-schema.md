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
