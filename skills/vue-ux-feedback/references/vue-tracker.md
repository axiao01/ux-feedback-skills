# Vue 3 and Nuxt 3 client collector and ingest guide

Keep the client plugin lightweight (under 200 lines, zero third-party runtime dependencies) so it does not hurt bundle size or responsiveness.

## Mounting pattern

### Vue 3 SPA (Vite + Vue Router)

1. Create `src/plugins/ux-telemetry.ts` exporting a Vue `Plugin` installed with `app.use(uxTelemetryPlugin, { router })` in `src/main.ts` after `app.use(router)`.
2. Read `import.meta.env.VITE_UX_TELEMETRY_ENABLED`, `import.meta.env.VITE_UX_TELEMETRY_SAMPLE_RATE` (default `1.0`), and `import.meta.env.VITE_UX_TELEMETRY_ENDPOINT` (default `/api/ux-telemetry`).
3. Host `POST /api/ux-telemetry` on the project's existing backend API with CORS allowing the SPA origin and CSP `connect-src` allowing the ingest URL.

### Nuxt 3 (Nitro server)

1. Create a client-only plugin at `plugins/ux-telemetry.client.ts` using `defineNuxtPlugin((nuxtApp) => ...)` with `useRouter()` and `useRuntimeConfig().public`.
2. Configure `runtimeConfig.public` in `nuxt.config.ts` backed by `NUXT_PUBLIC_UX_TELEMETRY_ENABLED` and `NUXT_PUBLIC_UX_TELEMETRY_SAMPLE_RATE`.
3. Create the Nitro ingest endpoint at `server/api/ux-telemetry.post.ts` using `defineEventHandler` and `readBody`. Enforce the body size, batch cap, and field allowlist before calling the storage adapter.

## Signals to capture

### 1. Route views and dwell time (`page_view`)

- Register `router.afterEach((to, from) => ...)` to record navigation.
- Prefer the parameterized route template `to.matched.at(-1)?.path || to.path` (for example `/orders/:id`) so aggregations group dynamic routes cleanly.
- On every route change, plus `pagehide` and `visibilitychange` (`hidden`), emit the previous route's `durationMs` and the new route's `page_view` with `prevRoute`.

### 2. Clicks, rage clicks, and dead clicks

Attach one delegated passive `click` listener on `document`.

- Resolve target metadata:
  1. Look for closest `[data-track]`, then `[data-testid]`.
  2. Otherwise build a short structural selector (up to 3 ancestor levels with `tag#id` or `tag[role]`, avoiding utility-class lists such as Tailwind classes).
  3. Omit `label` if the target or any ancestor has `data-ux-private` or is an input or contenteditable element.
- **Rage click (`rage_click`).** Keep a ring buffer of the last 5 click timestamps and coordinates. When at least 3 clicks occur within 800ms inside a 30px radius, emit `rage_click` and debounce per target for 2s.
- **Dead click (`dead_click`).** When a click lands outside interactive elements (`a, button, input, select, textarea, summary, label, [role="button"], [role="link"], [role="tab"], [tabindex]`) and causes no route change or DOM mutation within ~400ms via `MutationObserver`, emit `dead_click`. Focus on clickable-looking elements (`cursor: pointer`, cards, icons, headings) to avoid whitespace noise.

### 3. Form friction (`form_error`, `form_abandon`)

- Listen for `invalid` events in capture phase and emit `form_error` with `meta: { formTrackId, fieldName, reason }` (never field values).
- Track touched forms during the route visit. When the user navigates away without submitting a touched form, emit `form_abandon` with `meta: { formTrackId, lastFieldName, touchedFieldCount }`.

### 4. Client, Vue component, and API errors (`js_error`, `api_error`)

- Chain `app.config.errorHandler` (save and invoke any previously registered handler) to emit `js_error` with a sanitized message (max 120 chars) and component name (`instance?.$options?.name`), never props or reactive state.
- Attach `window.addEventListener("error", ...)` and `unhandledrejection`.
- Expose `trackUxEvent({ type: "api_error" | "perf_slow" | "custom", ... })` for `fetch`, `ofetch`, or `axios` interceptors.
- Capture slow interactions automatically as `perf_slow` using `PerformanceObserver` (`observeSlowInteractions` below), capping emissions per session.

## Batching and non-blocking delivery

- Buffer events in memory (max queue size 100; drop oldest if full).
- Flush every 5 seconds, when the queue reaches 15 events, or on `visibilitychange` (`hidden`) and `pagehide`.
- Use `navigator.sendBeacon(endpoint, blob)` on unload or hide, and `fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true })` otherwise.
- Treat HTTP `429` (rate-limited) responses and network errors as silent drops: drop the batch without retrying, show no error toast, and never block user interactions.
- Copy `normalizeRoute`, `redactLabel`, `isAllowedOrigin`, and `createRateLimiter` from [event-schema.md](./event-schema.md) into your project's telemetry utility module instead of reimplementing them.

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

Add stable `data-track="<area>.<element-or-action>"` attributes to primary interactive elements during Mode 1 so Mode 2 analysis maps directly back to `.vue` components.

```vue
<script setup lang="ts">
defineProps<{ pending?: boolean }>();
</script>

<template>
  <button data-track="checkout.submit" type="submit" :disabled="pending">
    Complete Purchase
  </button>
</template>
```
