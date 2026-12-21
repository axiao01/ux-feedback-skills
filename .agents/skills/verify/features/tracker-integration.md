# Framework trackers and ingest endpoint

Each skill's tracker guide explains how to mount the collector, tag interactive elements with `data-track`, handle framework-specific DOM or router rules, and send bounded batches to `POST /api/ux-telemetry`.

## Sub-features

- `tracker-framework-tokens` verifies Next.js, React, Vue 3, and Vuetify 3 required router, plugin, env var, and DOM tokens.
- `tracker-snippets` verifies `data-track="checkout.submit"` code snippets, parses every `ts` block and Vue `<script setup lang="ts">` block, executes Vuetify's extracted `VUETIFY_INTERACTIVE` and `trackEl` snippets in `node:vm`, executes `createRageClickDetector`, `observeDeadClick`, and `observeSlowInteractions` from all four tracker guides in `node:vm` (`all_trackers_rage_click_verified`, `all_trackers_dead_click_verified`, `all_trackers_inp_perf_slow_verified`), and checks silent HTTP `429` plus `PerformanceObserver` documentation (`all_trackers_handle_429_silently`).
- `tracker-cross-doc` verifies `/api/ux-telemetry`, `lib/ux-telemetry/store.ts`, `ux_events`, and `data-ux-private` consistency across every skill.
- `tracker-ingest-http` probes a local `POST /api/ux-telemetry` endpoint enforcing `isAllowedOrigin` (`ingest_rejects_untrusted_origin`) and `createRateLimiter` (`ingest_enforces_rate_limit_429`) alongside valid, non-JSON, oversized, over-batch, and unknown-type payloads and reads back persisted records.

## How to get to it (user POV)

- Follow Mode 1 Step 3 in the skill matching your stack to wire the client collector and `POST /api/ux-telemetry` endpoint.
- Post sample valid and invalid batches to `/api/ux-telemetry` and inspect the stored records.

## Driving it with verify-skill.mjs

Preconditions:

- Node.js 22 or newer is installed.
- `node .agents/skills/verify/scripts/verify-skill.mjs launch --run-id verify-tracker` exited `0`.
- `node .agents/skills/verify/scripts/verify-skill.mjs doctor --run-id verify-tracker` exited `0` with `"ok": true`.

- **Validate tracker docs and probe `/api/ux-telemetry`.** Run `node .agents/skills/verify/scripts/verify-skill.mjs drive tracker-integration --run-id verify-tracker`. Exit code is `0`, stdout prints `"ok": true`, and all 16 checks pass.
- **Inspect persisted ingest proof.** Read `<artifactsDir>/tracker-integration.json` and `<artifactsDir>/tracker-integration.log`. The JSON output confirms valid batch HTTP `202` with `accepted: 2`, persisted records have `route: "/checkout"` and redacted email, unknown types dropped, non-JSON `400`, >64 KB `413`, 51-event batch `400`, untrusted `Origin` `403`, and rate-limit overflow `429` with numeric `Retry-After`.
- **Clean up staging.** Run `node .agents/skills/verify/scripts/verify-skill.mjs cleanup --run-id verify-tracker`. Stdout reports `"stagingRemoved": true` and lists `tracker-integration.json` and `tracker-integration.log` under `survivingArtifacts`.

## Gotchas

- The HTTP probe starts and closes an ephemeral server on `127.0.0.1:0` inside the single `drive tracker-integration` command. On Windows sandboxes, never split server start and probe across separate shell calls.
- Live DOM signals (`rage_click`, `dead_click`, Vuetify `.v-overlay-container` teleports, `v-form` `:rules` validation, and `sendBeacon` on `pagehide`) still require running against a real target app after Mode 1 instrumentation.
