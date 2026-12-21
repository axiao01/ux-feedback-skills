# React client collector and backend ingest guide

Keep the client tracker lightweight (under 200 lines, zero third-party runtime dependencies) so it does not hurt bundle size or responsiveness.

## Mounting pattern

1. Create `src/components/UxTelemetryProvider.tsx` that initializes the tracker inside `useEffect`, handles cleanup on unmount (safe under React `StrictMode` double mounts), and returns `null` (or renders `children`).
2. Mount `<UxTelemetryProvider />` once inside the router provider in `src/App.tsx` or `src/main.tsx`.
3. Optionally call `trackUxError(error, info.componentStack)` from an existing React `ErrorBoundary.componentDidCatch` method. Record only the sanitized error message and top component name, never component props or state.

## Environment variables and endpoint hosting

React SPAs have no built-in server route, so host `POST /api/ux-telemetry` on the project's existing backend API (Express, Fastify, Hono, NestJS, FastAPI, Go, Rails, or a serverless function).

- **Vite.** Read `import.meta.env.VITE_UX_TELEMETRY_ENABLED`, `import.meta.env.VITE_UX_TELEMETRY_SAMPLE_RATE` (default `1.0`), and `import.meta.env.VITE_UX_TELEMETRY_ENDPOINT` (default `/api/ux-telemetry`).
- **Create React App.** Read `process.env.REACT_APP_UX_TELEMETRY_ENABLED`, `process.env.REACT_APP_UX_TELEMETRY_SAMPLE_RATE`, and `process.env.REACT_APP_UX_TELEMETRY_ENDPOINT`.
- **Cross-origin setup.** When the ingest endpoint sits on a different origin from the SPA, allow the SPA origin in CORS `Access-Control-Allow-Origin` and include the endpoint origin in the Content-Security-Policy `connect-src` directive. Use `credentials: "omit"` on `fetch` when no auth cookies are needed.

## Signals to capture

### 1. Route views and dwell time (`page_view`)

- **React Router.** Watch `useLocation().pathname` inside `useEffect`. Prefer a normalized route pattern (such as `/orders/:id` from `useMatches()` when using data routers) over raw IDs.
- **TanStack Router.** Subscribe with `router.subscribe("onResolved", ...)` and read the matched route template.
- **History API.** Listen to `popstate` and wrap `history.pushState` and `history.replaceState` if no router library exists.
- On every route change, plus `pagehide` and `visibilitychange` (`hidden`), emit the previous route's `durationMs` and the new route's `page_view` with `prevRoute`.

### 2. Clicks, rage clicks, and dead clicks

Attach one delegated passive `click` listener on `document` and clean it up in the `useEffect` destructor.

- Resolve target metadata:
  1. Look for closest `[data-track]`, then `[data-testid]`.
  2. Otherwise build a short structural selector (up to 3 ancestor levels with `tag#id` or `tag[role]`, avoiding utility-class lists such as Tailwind classes).
  3. Omit `label` if the target or any ancestor has `data-ux-private` or is an input or contenteditable element.
- **Rage click (`rage_click`).** Keep a ring buffer of the last 5 click timestamps and coordinates. When at least 3 clicks occur within 800ms inside a 30px radius, emit `rage_click` and debounce per target for 2s.
- **Dead click (`dead_click`).** When a click lands outside interactive elements (`a, button, input, select, textarea, summary, label, [role="button"], [role="link"], [role="tab"], [tabindex]`) and causes no route change or DOM mutation within ~400ms via `MutationObserver`, emit `dead_click`. Focus on clickable-looking elements (`cursor: pointer`, cards, icons, headings) to avoid whitespace noise.

### 3. Form friction (`form_error`, `form_abandon`)

- Listen for `invalid` events in capture phase and emit `form_error` with `meta: { formTrackId, fieldName, reason }` (never field values).
- Track touched forms during the route visit. When the user navigates away without submitting a touched form, emit `form_abandon` with `meta: { formTrackId, lastFieldName, touchedFieldCount }`.

### 4. Client and API errors (`js_error`, `api_error`)

- Attach `window.addEventListener("error", ...)` and `unhandledrejection`, plus the optional `ErrorBoundary` hook, to emit `js_error` with a sanitized message (max 120 chars, no secrets).
- Expose `trackUxEvent({ type: "api_error" | "perf_slow" | "custom", ... })` for the app's `fetch` or `axios` interceptor.
- Capture slow interactions automatically as `perf_slow` using `PerformanceObserver` (`observeSlowInteractions` below), capping emissions per session.

## Batching and non-blocking delivery

- Buffer events in memory (max queue size 100; drop oldest if full).
- Flush every 5 seconds, when the queue reaches 15 events, or on `visibilitychange` (`hidden`) and `pagehide`.
- Use `navigator.sendBeacon(endpoint, blob)` on unload or hide, and `fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true })` otherwise.
- Treat HTTP `429` (rate-limited) responses and network errors as silent drops: drop the batch without retrying, show no error toast, and never block user interactions.
- Copy `normalizeRoute`, `redactLabel`, `isAllowedOrigin`, and `createRateLimiter` from [event-schema.md](./event-schema.md) into your project's telemetry utility module instead of reimplementing them.
- Under React `StrictMode`, guard listener registration with a module-level flag or clean up listeners cleanly in `useEffect` so double invocation does not emit duplicate `page_view` or `click` events.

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

## Tagging key UI elements (`data-track`)

Add stable `data-track="<area>.<element-or-action>"` attributes to primary interactive elements during Mode 1 so Mode 2 analysis maps directly back to source components.

```tsx
export function CheckoutSubmitButton({ pending }: { pending: boolean }) {
  return (
    <button data-track="checkout.submit" type="submit" disabled={pending}>
      Complete Purchase
    </button>
  );
}
```
