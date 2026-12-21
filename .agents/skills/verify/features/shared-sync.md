# Shared contract sync

Canonical `shared/event-schema.md` and `shared/storage-adapters.md` files stay mirrored into all four self-contained skills so every skill works when installed alone without drifting contracts.

## Sub-features

- `sync-script-check` runs `scripts/sync-shared.mjs --check` and verifies exit code `0` with zero drifted files.
- `sync-workspace-parity` compares SHA-256 digests of all eight workspace copies in `skills/*/references/` against `shared/`.
- `sync-staged-parity` compares SHA-256 digests of all eight staged copies in `<staging>/.agents/skills/*/references/` against `<staging>/shared/`.

## How to get to it (user POV)

- Run `node scripts/sync-shared.mjs` after editing `shared/event-schema.md` or `shared/storage-adapters.md`.
- Run `node scripts/sync-shared.mjs --check` in CI or before committing to confirm zero drift.

## Driving it with verify-skill.mjs

Preconditions:

- Node.js 22 or newer is installed.
- `node .agents/skills/verify/scripts/verify-skill.mjs launch --run-id verify-sync` exited `0`.
- `node .agents/skills/verify/scripts/verify-skill.mjs doctor --run-id verify-sync` exited `0` with `"ok": true`.

- **Check workspace and staged sync.** Run `node .agents/skills/verify/scripts/verify-skill.mjs drive shared-sync --run-id verify-sync`. Exit code is `0`, stdout prints `"ok": true`, and all 3 checks pass (`sync_script_check_passes`, `workspace_copies_match_shared`, `staged_copies_match_shared`).
- **Inspect proof artifacts.** Read `<artifactsDir>/shared-sync.json` and `<artifactsDir>/shared-sync.log`. The JSON output confirms `"status": "pass"`, `checked: 8`, and empty drift arrays.
- **Clean up staging.** Run `node .agents/skills/verify/scripts/verify-skill.mjs cleanup --run-id verify-sync`. Stdout reports `"stagingRemoved": true` and lists `shared-sync.json` and `shared-sync.log` under `survivingArtifacts`.

## Gotchas

- Never edit `skills/*/references/event-schema.md` or `skills/*/references/storage-adapters.md` directly. Edit `shared/` and run `node scripts/sync-shared.mjs` so changes propagate to all four skills.
- Mutating a single staged reference copy causes both `doctor` and `drive shared-sync` to exit `1`.
