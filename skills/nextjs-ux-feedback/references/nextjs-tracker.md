# Next.js Client Collector & Ingest Route Guide

Keep the client tracker lightweight (<200 lines, zero third-party runtime dependencies) so it does not hurt Core Web Vitals.

## Mounting Pattern

### App Router (`app/`)
1. Create a client component `components/ux-telemetry-provider.tsx` (`"use client"`).
2. Mount it once inside `app/layout.tsx` (near the root, rendering `null`).
3. Create the ingest endpoint at `app/api/ux-telemetry/route.ts` exporting `POST`.

### Pages Router (`pages/`)
1. Create a client component or hook initialized inside `pages/_app.tsx`.
2. Track route changes with `router.events.on("routeChangeComplete", ...)`.
3. Create the ingest endpoint at `pages/api/ux-telemetry.ts`.

## Signals to Capture

### 1. Route Views & Dwell Time (`page_view`)
- In App Router, watch `usePathname()` from `next/navigation`.
- On route change (and on `pagehide` / `visibilitychange` when hidden), emit the previous route's `durationMs` and the new route's `page_view` with `prevRoute`.

### 2. Clicks, Rage Clicks & Dead Clicks
Attach a single delegated `click` listener on `document` (capture phase or bubble phase, passive):
- Resolve target metadata:
  1. Look for closest `[data-track]`, then `[data-testid]`.
  2. Otherwise build a short structural selector (up to 3 ancestor levels: `tag#id` or `tag[role]`, avoiding brittle utility-class lists like Tailwind classes).
  3. Skip capturing `label` if the element or any ancestor has `data-ux-private` or is an input/editable field.
- **Rage click (`rage_click`):** Keep a ring buffer of the last 5 click timestamps + coordinates. If **≥3 clicks occur within 800ms** inside a **30px radius**, emit a `rage_click` event (and debounce per target for 2s so one burst emits one signal).
- **Dead click (`dead_click`):** If a click lands on an element with no interactive ancestor (`a, button, input, select, textarea, summary, label, [role="button"], [role="link"], [role="tab"], [tabindex]`) and does not trigger a route change or DOM mutation (checked briefly via a short `MutationObserver` window of ~400ms), emit `dead_click`. Ignore clicks on plain body whitespace/paragraphs if noisy, and focus on elements styled with `cursor: pointer`, icons, cards, or headings.

### 3. Form Friction (`form_error`, `form_abandon`)
- Listen for `invalid` events on forms (capture phase) and emit `form_error` with `meta: { formTrackId, fieldName, reason }` (never field values).
- Track which forms had focus/input during the route visit; if the user leaves the route without submitting a touched form, emit `form_abandon` with `meta: { formTrackId, lastFieldName, touchedFieldCount }`.

### 4. Client & API Errors (`js_error`, `api_error`)
- Listen to `window.addEventListener("error", ...)` and `unhandledrejection`; emit `js_error` with sanitized message (truncated to 120 chars, no stack secrets).
- Optionally expose a small helper `trackUxEvent({ type: "api_error" | "perf_slow" | "custom", ... })` for the app's fetch wrapper or critical flows.
- Capture slow interactions automatically as `perf_slow` using `PerformanceObserver` (`observeSlowInteractions` below), capping emissions per session.

## Batching and non-blocking delivery

- Buffer events in memory (max queue size e.g. 100; drop oldest if exceeded).
- Flush every **5 seconds**, when queue reaches **15 events**, or on `visibilitychange` (`hidden`) / `pagehide`.
- Use `navigator.sendBeacon("/api/ux-telemetry", blob)` on unload/hide, and `fetch("/api/ux-telemetry", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true })` otherwise.
- Treat HTTP `429` (rate-limited) responses and network errors as silent drops: drop the batch without retrying, show no error toast, and never block user interactions.
- Copy `normalizeRoute`, `redactLabel`, `isAllowedOrigin`, and `createRateLimiter` from [event-schema.md](./event-schema.md) into your project's telemetry utility module instead of reimplementing them.
- Skip initialization unless `NEXT_PUBLIC_UX_TELEMETRY_ENABLED === "true"`, and support optional client-side sampling via `NEXT_PUBLIC_UX_TELEMETRY_SAMPLE_RATE` (default `1.0` for low/medium traffic apps; lower e.g. `0.2` for high-traffic apps).

## Client helper snippets

Use these zero-dependency helpers for rage clicks, dead clicks, and automatic `perf_slow` interaction monitoring. Restricting `attributeFilter` prevents CSS animation `class`/`style` ticks from cancelling dead-click detection, though unrelated DOM child mutations from global timers can still cancel it.

```ts
const INTERACTIVE_SELECTOR =
  "a, button, input, select, textarea, summary, label, [role='button'], [role='link'], [role='tab'], [tabindex]";

export function createRageClickDetector(opts?: {
  windowMs?: number;
  radiusPx?: number;
  minClicks?: number;
  debounceMs?: number;
}): { recordClick(targetKey: string, x: number, y: number, nowMs?: number): boolean } {
  const windowMs = opts?.windowMs ?? 800;
  const radiusPx = opts?.radiusPx ?? 30;
  const minClicks = opts?.minClicks ?? 3;
  const debounceMs = opts?.debounceMs ?? 2000;
  const buffer: Array<{ targetKey: string; x: number; y: number; ts: number }> = [];
  const capacity = 5;
  let cursor = 0;
  const lastEmitByTarget = new Map<string, number>();

  return {
    recordClick(targetKey: string, x: number, y: number, nowMs = Date.now()): boolean {
      const entry = { targetKey, x, y, ts: nowMs };
      if (buffer.length < capacity) {
        buffer.push(entry);
      } else {
        buffer[cursor] = entry;
      }
      cursor = (cursor + 1) % capacity;

      const lastEmit = lastEmitByTarget.get(targetKey);
      if (lastEmit !== undefined && nowMs - lastEmit < debounceMs) {
        return false;
      }

      let matches = 0;
      for (const item of buffer) {
        if (item.targetKey !== targetKey) continue;
        const dt = nowMs - item.ts;
        if (dt < 0 || dt > windowMs) continue;
        if (Math.hypot(item.x - x, item.y - y) <= radiusPx) {
          matches += 1;
        }
      }

      if (matches >= minClicks) {
        lastEmitByTarget.set(targetKey, nowMs);
        return true;
      }
      return false;
    },
  };
}

export function observeDeadClick(
  target: Element,
  emit: () => void,
  opts?: { windowMs?: number; root?: Node | null },
): () => void {
  if (target.closest(INTERACTIVE_SELECTOR)) return () => {};
  const root = opts?.root ?? document.body;
  if (!root || typeof MutationObserver === "undefined") return () => {};
  const windowMs = opts?.windowMs ?? 400;
  let settled = false;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (settled) return;
    settled = true;
    if (timerId !== undefined) clearTimeout(timerId);
    observer.disconnect();
  };
  const observer = new MutationObserver(() => {
    cancel();
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-expanded", "aria-selected", "aria-pressed", "aria-checked", "open", "disabled", "hidden"],
  });
  timerId = setTimeout(() => {
    if (settled) return;
    settled = true;
    observer.disconnect();
    emit();
  }, windowMs);
  return cancel;
}

export function observeSlowInteractions(
  onSlow: (entry: { durationMs: number; interactionName: string; trackId?: string }) => void,
  opts?: { thresholdMs?: number; maxPerSession?: number },
): () => void {
  if (
    typeof PerformanceObserver === "undefined" ||
    !PerformanceObserver.supportedEntryTypes?.includes("event")
  ) {
    return () => {};
  }
  const thresholdMs = opts?.thresholdMs ?? 250;
  const maxPerSession = opts?.maxPerSession ?? 20;
  if (maxPerSession <= 0) return () => {};
  let emitted = 0;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (emitted >= maxPerSession) {
        observer.disconnect();
        return;
      }
      if (entry.duration >= thresholdMs) {
        const target = (entry as PerformanceEntry & { target?: Element | null }).target;
        const trackEl =
          target && typeof target.closest === "function"
            ? target.closest("[data-track]") ?? target.closest("[data-testid]")
            : null;
        const trackId =
          trackEl?.getAttribute?.("data-track") ??
          trackEl?.getAttribute?.("data-testid") ??
          undefined;
        emitted += 1;
        onSlow({
          durationMs: Math.round(entry.duration),
          interactionName: entry.name || "interaction",
          ...(trackId ? { trackId } : {}),
        });
        if (emitted >= maxPerSession) {
          observer.disconnect();
          return;
        }
      }
    }
  });
  try {
    const observeOptions: PerformanceObserverInit & { durationThreshold: number } = {
      type: "event",
      buffered: true,
      durationThreshold: thresholdMs,
    };
    observer.observe(observeOptions);
  } catch {
    return () => {};
  }
  return () => observer.disconnect();
}
```

## Tagging Key UI Elements (`data-track`)

Add concise, stable `data-track` attributes on important interactive elements during Mode 1 so Mode 2 analysis maps unambiguously back to source components:

```tsx
<button data-track="checkout.submit" type="submit">
  Complete Purchase
</button>
```

Naming convention: `<area>.<element-or-action>` (e.g., `nav.pricing`, `signup.google-cta`, `filters.reset`, `billing.upgrade-modal-close`).
