---
name: verify
description: >-
  Verify the ux-feedback-skills repository by checking shared contract sync,
  staging all four skills into an isolated workspace, validating event and
  framework tracker contracts, probing a local /api/ux-telemetry endpoint, and
  executing the extracted MongoDB aggregation pipelines and SQL queries via
  node:sqlite. Use before committing changes to shared/, scripts/sync-shared.mjs,
  skills/, or README.md.
metadata:
  internal: true
---

# Verify ux-feedback-skills

This repository ships four self-contained Agent Skills (`nextjs-ux-feedback`, `react-ux-feedback`, `vue-ux-feedback`, and `vuetify-ux-feedback`) plus canonical contracts in `shared/` and a sync checker at `scripts/sync-shared.mjs`. There is no local app server or `package.json`. Verification runs with Node.js 22 or newer through `.agents/skills/verify/scripts/verify-skill.mjs`.

Each run copies `shared/` and all four skills into a disposable staging directory in `os.tmpdir()`, validates those staged copies, writes proof files to a separate directory, and removes only the staging directory during cleanup. Two runs can execute side by side with distinct `--run-id` values.

Read [the verification feature map](./features/README.md) before driving features.

## Launch

Run from the repository root with a unique `--run-id`. Pass `--artifacts <dir>` to pick the evidence directory, or omit it to default to `<tmpdir>/ux-feedback-skills-evidence-<run-id>`.

```bash
node .agents/skills/verify/scripts/verify-skill.mjs launch --run-id verify-1
```

Launch copies `shared/` and all four skills under `skills/` into `<tmpdir>/ux-feedback-skills-verify-<run-id>`, writes deterministic `seed-events.json`, and writes `run.json` with git `HEAD`, SHA-256 fingerprints, staging paths, and `artifactsDir`. Ready means exit code `0` with `"ok": true` and `"status": "ready"`.

Run [Cleanup](#cleanup) after every run, including failed runs.

## Doctor

Run this read-only check before driving features or when anything fails unexpectedly:

```bash
node .agents/skills/verify/scripts/verify-skill.mjs doctor --run-id verify-1
```

Doctor checks ten conditions without modifying files: Node `module.stripTypeScriptTypes`, `node:sqlite` (`DatabaseSync`) availability, repo root match, git `HEAD` match, all four staged skills present, all four staged skills fresh against workspace, staged `shared/` fresh against workspace, `scripts/sync-shared.mjs --check` passing in the workspace, valid non-empty `seed-events.json`, and `artifactsDir` outside `stagingDir`.

## Drive

Drive one feature at a time or run `all`:

```bash
node .agents/skills/verify/scripts/verify-skill.mjs drive shared-sync --run-id verify-1
node .agents/skills/verify/scripts/verify-skill.mjs drive skill-install --run-id verify-1
node .agents/skills/verify/scripts/verify-skill.mjs drive event-contract --run-id verify-1
node .agents/skills/verify/scripts/verify-skill.mjs drive tracker-integration --run-id verify-1
node .agents/skills/verify/scripts/verify-skill.mjs drive storage-analytics --run-id verify-1
```

- `shared-sync` runs `scripts/sync-shared.mjs --check` and compares all eight `references/{event-schema,storage-adapters}.md` files against `shared/` in both the workspace and staging.
- `skill-install` validates frontmatter (listing Claude Code, Devin, Codex, Antigravity, and Factory Droid), 24,000-byte size limits, `metadata.internal: true` on `.agents/skills/verify/SKILL.md`, every relative Markdown link across the repository, README layout tree entries on disk, valid `.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json` manifests with no stray `.claude` folders inside individual skills, optimized `assets/logo.png` size (`<= 51200` bytes), and clean execution of `examples/checkout-friction-demo/run-demo.mjs` (9 checks total).
- `event-contract` parses TypeScript blocks in `shared/event-schema.md` and all four staged copies, checks `UxEventType` alignment across MongoDB `$in` and SQL `type IN (...)` filters and all nine core events across every skill and tracker doc, validates extracted sanitization caps and PII redaction rules, and executes the canonical `normalizeRoute`, `redactLabel`, `isAllowedOrigin`, and `createRateLimiter` helpers in `node:vm` (13 checks total).
- `tracker-integration` checks framework-specific tokens, parses every `ts` block and Vue `<script setup lang="ts">` block across all four tracker guides, executes Vuetify's extracted selector and `trackEl` fallthrough snippets plus all four trackers' `createRageClickDetector`, `observeDeadClick`, and `observeSlowInteractions` helpers in `node:vm`, checks silent HTTP `429` and `PerformanceObserver` documentation, validates shared identifiers, and probes a short-lived local `POST /api/ux-telemetry` fixture on `127.0.0.1:0` with `403` origin and `429` rate-limit checks inside the same command (16 checks total).
- `storage-analytics` validates TypeScript blocks in `shared/storage-adapters.md` (including Drizzle `pgTable` and the delta helper contract), checks friction type parity across MongoDB Pipelines 1 and 3 and SQL Queries 1 and 3, executes the extracted `createIndex` block and all four MongoDB pipelines in `node:vm`, executes the extracted SQL DDL, four Mode 2 read-only SQL queries, and retention `DELETE` query via `node:sqlite` (`DatabaseSync`), checks `uniqueSessions` ranking, back-navigation loops, and `8`-session / `40`-step caps, confirms zero Mode 2 mutations, validates Mode 2 report templates (including `--compare-prev` and `ux-report.mjs`) in all four `SKILL.md` files, validates both MongoDB and SQL `scripts/ux-report.mjs` ESM templates via `node --check` with zero write calls, and executes `buildComparisonWindows`, `computeHotspotDeltas` (including truncation safety and `lowSample` guards), and `formatDeltaLine` in `node:vm` (24 checks total).

See [features/README.md](./features/README.md) for preconditions, commands, expected results, and traps.

## Evidence

Each `drive <feature>` writes `<artifactsDir>/<feature>.json` and `<artifactsDir>/<feature>.log` recording `featureId`, `runId`, `repoHead`, `entryPoint`, `timestamp`, `status`, and per-check observed and expected values.

Proof standards:

- Drive the staged copies installed by `launch`, not ad-hoc copies.
- The local `POST /api/ux-telemetry` server probe validates the documented ingest contract fixture (not runtime application code shipped in this repo). TypeScript blocks, Vue `<script setup lang="ts">` blocks, Vuetify selector snippets, MongoDB pipelines, and SQL DDL, retention, and Mode 2 queries are extracted and parsed or executed directly from the repo docs.
- Verify persisted HTTP ingest records by reading `<staging>/ingested-events.json` after the probe response.
- Verify read-only Mode 2 queries by comparing dataset hashes before and after executing the extracted MongoDB pipelines and SQL queries.
- Offline checks prove manual `.agents/skills/` installation, documented contracts, and ANSI SQL execution in `node:sqlite`. Networked `npx skills add`, live browser DOM telemetry (including Vuetify teleported overlays and `:rules` forms), live MongoDB execution, and PostgreSQL-specific dialect details (`TIMESTAMPTZ`, interval retention syntax, Prisma migrations, and Drizzle runtime queries) stay unverified until run against a live target stack.

## Cleanup

```bash
node .agents/skills/verify/scripts/verify-skill.mjs cleanup --run-id verify-1
```

Cleanup deletes only `<tmpdir>/ux-feedback-skills-verify-<run-id>`, refuses paths outside `os.tmpdir()`, never kills processes by name, and preserves `artifactsDir`. Output confirms `"stagingRemoved": true` and lists surviving proof files.

## Helpers

| Script | Purpose | Invocation |
| --- | --- | --- |
| [verify-skill.mjs](./scripts/verify-skill.mjs) | Launches isolated staging for all four skills, runs doctor checks, drives mapped features, writes evidence, and cleans up staging. | `node .agents/skills/verify/scripts/verify-skill.mjs <launch\|doctor\|drive <feature\|all>\|cleanup> [--run-id <id>] [--artifacts <dir>]` |
| [sync-shared.mjs](../../../scripts/sync-shared.mjs) | Copies `shared/` contracts into all four skills or checks for drift with `--check`. | `node scripts/sync-shared.mjs [--check]` |
