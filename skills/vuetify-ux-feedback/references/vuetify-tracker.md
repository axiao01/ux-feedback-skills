# Vue 3 and Vuetify 3 client collector and ingest guide

Keep the client plugin lightweight (under 220 lines, zero third-party runtime dependencies) so it does not hurt bundle size or responsiveness.

## Mounting pattern

### Vue 3 SPA (Vite + Vuetify 3 + Vue Router)

1. Create `src/plugins/ux-telemetry.ts` exporting a Vue `Plugin` installed with `app.use(uxTelemetryPlugin, { router })` in `src/main.ts` after `app.use(router)` and `app.use(vuetify)`.
2. Read `import.meta.env.VITE_UX_TELEMETRY_ENABLED`, `import.meta.env.VITE_UX_TELEMETRY_SAMPLE_RATE` (default `1.0`), and `import.meta.env.VITE_UX_TELEMETRY_ENDPOINT` (default `/api/ux-telemetry`).
3. Host `POST /api/ux-telemetry` on the project's existing backend API with CORS allowing the SPA origin and CSP `connect-src` allowing the ingest URL.

### Nuxt 3 (with `vuetify-nuxt-module`)

1. Create a client-only plugin at `plugins/ux-telemetry.client.ts` using `defineNuxtPlugin((nuxtApp) => ...)` with `useRouter()` and `useRuntimeConfig().public`.
2. Configure `runtimeConfig.public` in `nuxt.config.ts` backed by `NUXT_PUBLIC_UX_TELEMETRY_ENABLED` and `NUXT_PUBLIC_UX_TELEMETRY_SAMPLE_RATE`.
3. Create the Nitro ingest endpoint at `server/api/ux-telemetry.post.ts` using `defineEventHandler` and `readBody`. Enforce the body size, batch cap, and field allowlist before calling the storage adapter.

## Vuetify 3 telemetry rules

Apply these five rules so Vuetify's rendered DOM does not drop events, leak PII, or spam false positives.

### 1. Teleported overlays (`.v-overlay-container`)

Vuetify teleports `v-dialog`, `v-menu`, `v-select`, `v-autocomplete`, `v-combobox`, and `v-snackbar` content into `.v-overlay-container` at the end of `<body>`.

- Put `data-track` directly on interactive overlay children (`v-btn`, `v-list-item`).
- Put `data-ux-private` directly on sensitive overlay content (for example `<v-card data-ux-private>` inside `v-dialog`), because an ancestor `data-ux-private` inside the page component does not wrap teleported DOM nodes.

### 2. Dead-click interactive allowlist and scrim ignore

Expand the interactive selector check so real Vuetify controls do not register as `dead_click`:

```ts
const VUETIFY_INTERACTIVE = [
  "a, button, input, select, textarea, summary, label",
  "[role='button'], [role='link'], [role='tab'], [tabindex]",
  ".v-btn, .v-list-item--link, .v-tab, .v-field, .v-selection-control",
  ".v-chip--link, .v-card--link, .v-expansion-panel-title",
  ".v-pagination__item, .v-data-table__tr--clickable",
].join(", ");
```

Ignore clicks on `.v-overlay__scrim` so clicking a dialog backdrop to dismiss it does not emit a false `dead_click`.

### 3. `v-form` validation friction (`form_error`, `form_abandon`)

Vuetify `:rules` validation runs in JavaScript and does not reliably emit native HTML5 `invalid` events.

- Hook `v-form` submit with `const { valid, errors } = await formRef.value.validate()`. When `!valid`, emit `form_error` with sanitized `meta: { formTrackId, fieldName, errorCount }` using each error's `id` or field `name` (never field values).
- Optionally observe `.v-input--error` class transitions with a lightweight `MutationObserver` on forms marked with `data-track` to catch blur-triggered `:rules` failures.
- Keep native `invalid` capture listeners for standard inputs inside non-Vuetify wrappers.
- Track touched forms during the route visit and emit `form_abandon` with `meta: { formTrackId, lastFieldName, touchedFieldCount }` if the user navigates away before a valid submit.

### 4. Attribute fallthrough on Vuetify inputs

`v-text-field`, `v-select`, and similar inputs forward `data-track` onto the inner `<input>` element, while pointer clicks often hit the outer `.v-field` wrapper. Resolve `trackId` in this order:

```ts
const trackEl =
  target.closest("[data-track]") ??
  target.closest(".v-input")?.querySelector("[data-track]") ??
  target.closest("[data-testid]");
```

### 5. Fallback selector hygiene

When no `data-track` or `data-testid` exists, strip volatile Vuetify theme and utility classes before building a structural selector:

- Skip `.v-theme--*`, `.bg-*`, `.text-*`, `.pa-*`, `.ma-*`, `.px-*`, `.py-*`, `.elevation-*`, and `.rounded-*`.
- Keep up to 3 ancestor levels using `tag#id`, `tag[role]`, or structural component classes such as `.v-btn` and `.v-card`.

## Signals to capture

### 1. Route views and dwell time (`page_view`)

- Register `router.afterEach((to, from) => ...)` using `to.matched.at(-1)?.path || to.path` for parameterized route templates (for example `/orders/:id`).
- On every route change, plus `pagehide` and `visibilitychange` (`hidden`), emit the previous route's `durationMs` and the new route's `page_view` with `prevRoute`.

### 2. Clicks, rage clicks, and dead clicks

Attach one delegated passive `click` listener on `document`.

- Omit `label` if the target or any ancestor has `data-ux-private` or is an input or contenteditable element.
- **Rage click (`rage_click`).** Keep a ring buffer of the last 5 click timestamps and coordinates. When at least 3 clicks occur within 800ms inside a 30px radius, emit `rage_click` and debounce per target for 2s.
- **Dead click (`dead_click`).** Ignore `.v-overlay__scrim` and elements matching `VUETIFY_INTERACTIVE`. If a clickable-looking element causes no route change or DOM mutation within ~400ms via `MutationObserver`, emit `dead_click`.

### 3. Client, Vue component, and API errors (`js_error`, `api_error`)

- Chain `app.config.errorHandler` (preserving any existing handler) to emit `js_error` with a sanitized message (max 120 chars) and component name (`instance?.$options?.name`), never props or reactive state.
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

Use these zero-dependency helpers for rage clicks, dead clicks (reusing `VUETIFY_INTERACTIVE` and ignoring `.v-overlay__scrim`), and automatic `perf_slow` interaction monitoring. Restricting `attributeFilter` prevents CSS animation `class`/`style` ticks from cancelling dead-click detection, though unrelated DOM child mutations from global timers can still cancel it.

```ts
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
  if (target.closest(".v-overlay__scrim") || target.closest(VUETIFY_INTERACTIVE)) {
    return () => {};
  }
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
        const targetEl =
          target && typeof target.closest === "function"
            ? target.closest("[data-track]") ??
              target.closest(".v-input")?.querySelector("[data-track]") ??
              target.closest("[data-testid]")
            : null;
        const trackId =
          targetEl?.getAttribute?.("data-track") ??
          targetEl?.getAttribute?.("data-testid") ??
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

## Tagging key Vuetify elements (`data-track` and `data-ux-private`)

```vue
<script setup lang="ts">
import { ref } from "vue";
const formRef = ref<{ validate: () => Promise<{ valid: boolean; errors: Array<{ id: string | number }> }> } | null>(null);
const postalCode = ref("");
const confirmOpen = ref(false);
const pending = ref(false);
const rules = [(v: string) => Boolean(v) || "Required"];
</script>

<template>
  <v-form ref="formRef" data-track="checkout.form">
    <v-text-field
      v-model="postalCode"
      data-track="checkout.postal-code"
      name="postalCode"
      label="Postal code"
      :rules="rules"
    />
    <v-btn data-track="checkout.submit" type="submit" :loading="pending">
      Complete Purchase
    </v-btn>
  </v-form>

  <v-dialog v-model="confirmOpen" max-width="480">
    <v-card data-ux-private>
      <v-card-actions>
        <v-btn data-track="checkout.confirm-cancel" @click="confirmOpen = false">
          Cancel
        </v-btn>
        <v-btn data-track="checkout.confirm-pay" color="primary">
          Confirm
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
```
