# Skill install and discovery

Installing any skill from `ux-feedback-skills` places a self-contained directory under `.agents/skills/<skill>/` so Devin, Codex, Antigravity, and Factory Droid discover its metadata, read `SKILL.md`, and resolve every reference link without broken paths or unsupported Claude manifests.

## Sub-features

- `install-frontmatter` verifies `name`, `description`, and `compatibility` metadata without `disable-model-invocation` on all four skills.
- `install-size` keeps every `SKILL.md` at or below 24,000 bytes.
- `install-internal` confirms `.agents/skills/verify/SKILL.md` sets `metadata.internal: true` so `npx skills add` hides it from external user installs.
- `install-links` resolves every relative markdown link across the repo (`README.md`, `shared/`, `.agents/skills/verify/`, and all four staged skill directories).
- `install-no-claude` confirms zero `.claude`, `.claude-plugin`, or `.claude/skills` manifests in the repo or staged copies.
- `install-readme` confirms `README.md` lists all four skills and `.agents/skills` install instructions, and dynamically verifies every path in the `Repository layout` tree exists on disk.
- `install-assets` confirms `assets/logo.png` is optimized at or below 51,200 bytes.
- `install-demo` executes `examples/checkout-friction-demo/run-demo.mjs` and confirms exit code `0`, empty stderr, and the verified delta output.

## How to get to it (user POV)

- Copy any skill directory from `skills/<skill>` into a target project's `.agents/skills/` folder.
- Once published, run `npx skills add axiao01/ux-feedback-skills --skill <skill> -a devin -a codex -a antigravity -a droid`.

## Driving it with verify-skill.mjs

Preconditions:

- Node.js 22 or newer is installed.
- `node .agents/skills/verify/scripts/verify-skill.mjs launch --run-id verify-install` exited `0`.
- `node .agents/skills/verify/scripts/verify-skill.mjs doctor --run-id verify-install` exited `0` with `"ok": true`.

- **Validate all four staged skills.** Run `node .agents/skills/verify/scripts/verify-skill.mjs drive skill-install --run-id verify-install`. Exit code is `0`, stdout prints `"ok": true`, and all 9 checks pass (`all_frontmatter_valid`, `verify_skill_marked_internal`, `all_skills_under_24kb`, `all_relative_links_resolve`, `no_claude_packaging_manifests`, `readme_lists_all_skills_and_install`, `readme_tree_paths_exist`, `logo_png_optimized`, `demo_script_runs_cleanly`).
- **Inspect proof artifacts.** Read `<artifactsDir>/skill-install.json` and `<artifactsDir>/skill-install.log`. The JSON output lists byte sizes for all four `SKILL.md` files (each `<= 24000`) and `brokenLinks: []`.
- **Clean up staging.** Run `node .agents/skills/verify/scripts/verify-skill.mjs cleanup --run-id verify-install`. Stdout reports `"stagingRemoved": true` and lists `skill-install.json` and `skill-install.log` under `survivingArtifacts`.

## Gotchas

- Offline verification covers manual `.agents/skills/` installation only. The networked `npx skills add` CLI requires GitHub and npm registry access once the repository is published.
- `.agents/skills/verify/` is this repository's local verification skill. The four publishable skills live under `skills/`.
