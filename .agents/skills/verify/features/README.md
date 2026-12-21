# ux-feedback-skills verification map

This directory is the maintained source for verifying `ux-feedback-skills` (`nextjs-ux-feedback`, `react-ux-feedback`, `vue-ux-feedback`, and `vuetify-ux-feedback`). Read this index before running checks, then follow the matching feature file.

## Baseline preconditions

- Run commands from the repository root with Node.js 22 or newer on `PATH`.
- Keep `--run-id` unique per run so parallel runs do not share `<tmpdir>/ux-feedback-skills-verify-<id>` or `<tmpdir>/ux-feedback-skills-evidence-<id>`.
- Run `node .agents/skills/verify/scripts/verify-skill.mjs launch --run-id <id>` and `doctor --run-id <id>` and require exit code `0` with `"ok": true`.
- Re-launch after editing `shared/` or `skills/` so `doctor` confirms the staged copy matches the working tree.

## Driving conventions

- Start each feature check from a healthy launched run.
- Keep quoted flags, feature names, and file paths literal.
- Run every check through `node .agents/skills/verify/scripts/verify-skill.mjs`.
- Run `cleanup --run-id <id>` after every run, including failed runs, and confirm evidence files survive in `artifactsDir`.

## Proof and skip reporting

- Capture both the action and the resulting state, not only an exit code.
- Proof for every feature consists of `<artifactsDir>/<feature>.json` and `<artifactsDir>/<feature>.log`, each recording `featureId`, `runId`, `repoHead`, `entryPoint`, and per-check observed values.
- For HTTP ingestion, proof includes reading back persisted records from `<staging>/ingested-events.json`.
- For Mode 2 queries, proof includes executing the extracted pipelines and comparing collection hashes before and after execution.
- Report unverified paths with their unmet precondition. Offline checks cannot verify `npx skills add`, live browser DOM events, or live MongoDB and SQL engines.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing user-visible behavior. It then uses four H2 sections in this order:

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with verify-skill.mjs` starts with `Preconditions:` and uses labeled bullets pairing each action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

## Features

- [Shared contract sync](./shared-sync.md) verifies all eight skill reference copies match `shared/` byte-for-byte in workspace and staging.
- [Skill install and discovery](./skill-install.md) verifies frontmatter, size limits, relative links, README coverage, and absence of Claude manifests across all four skills.
- [Event schema and privacy contract](./event-contract.md) verifies TypeScript syntax across `shared/` and all four skills, `UxEventType` alignment, extracted validation caps, and PII redaction.
- [Framework trackers and ingest endpoint](./tracker-integration.md) verifies Next.js, React, Vue 3, and Vuetify 3 tracker contracts, code snippets, cross-doc identifiers, and a local `POST /api/ux-telemetry` probe.
- [Storage adapter and Mode 2 analytics](./storage-analytics.md) verifies extracted adapter types, MongoDB indexes, read-only execution of all three extracted aggregation pipelines, and Mode 2 report templates across all four skills.
