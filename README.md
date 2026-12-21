# ux-feedback-skills

Open-source Agent Skills that close the loop between live user behavior and UI/UX improvements across **Next.js**, **React**, **Vue 3**, and **Vuetify 3**, using your own database instead of a third-party analytics vendor.

Every skill runs in two phases.

1. **Mode 1, Instrument.** Add a lightweight, privacy-safe client collector and `POST /api/ux-telemetry` ingest route wired into your existing database (MongoDB, Postgres, Prisma, Drizzle, or any custom store).
2. **Mode 2, Analyze and suggest.** Query bounded, read-only aggregations from your database, map friction hotspots back to exact routes and components, and propose prioritized UI/UX changes for approval before editing UI code.

## Available skills

Install the single skill that matches your application stack. `vuetify-ux-feedback` is self-contained for Vue 3 and Vuetify 3, so Vuetify projects do not need `vue-ux-feedback` as well.

| Skill | Target stack | Ingest hosting |
| --- | --- | --- |
| `nextjs-ux-feedback` | Next.js (App Router or Pages Router) | `app/api/ux-telemetry/route.ts` or `pages/api/ux-telemetry.ts` |
| `react-ux-feedback` | React SPA (Vite, CRA, or Rspack with React Router or TanStack Router) | `POST /api/ux-telemetry` on existing backend API |
| `vue-ux-feedback` | Vue 3 SPA (Vite + Vue Router) or Nuxt 3 | Existing backend API or `server/api/ux-telemetry.post.ts` |
| `vuetify-ux-feedback` | Vue 3 + Vuetify 3 (Vite SPA or Nuxt 3 with `vuetify-nuxt-module`) | Existing backend API or `server/api/ux-telemetry.post.ts` |

## Supported agents

Designed for **Devin**, **Codex**, **Antigravity**, and **Factory Droid**. No `.claude-plugin` or `.claude/skills` packaging manifests are included.

### Install via `npx skills`

Once published to GitHub, install all four skills or pick one skill with `--skill`:

```bash
npx skills add axiao01/ux-feedback-skills -a devin -a codex -a antigravity -a droid
```

```bash
npx skills add axiao01/ux-feedback-skills --skill vuetify-ux-feedback -a devin -a codex -a antigravity -a droid
```

Add `-g` to install globally instead of in the current project.

### Manual project install (`.agents/skills`)

Devin, Codex, Antigravity, and Factory Droid discover project skills under `.agents/skills/`:

```bash
mkdir -p .agents/skills
cp -r /path/to/ux-feedback-skills/skills/vuetify-ux-feedback .agents/skills/
```

Replace `vuetify-ux-feedback` with `nextjs-ux-feedback`, `react-ux-feedback`, or `vue-ux-feedback` as needed.

## Usage examples

### 1. Instrument an application

> Use `vuetify-ux-feedback` to add privacy-safe user activity and friction telemetry to this Vue 3 + Vuetify 3 app and store events in our MongoDB database.

### 2. Analyze live data and suggest UX changes

> Use `react-ux-feedback` to analyze the last 14 days of user activity in MongoDB and suggest prioritized UI/UX improvements for our React app.

## Maintaining shared contracts

All four skills share identical event schema and storage adapter reference docs copied from `shared/` so each skill directory stays self-contained when installed alone. Edit files in `shared/` only, then sync and verify:

```bash
node scripts/sync-shared.mjs
node scripts/sync-shared.mjs --check
```

`--check` exits `0` when all eight reference copies match `shared/` byte-for-byte and exits `1` if any copy is missing or drifted.

## Repository layout

```text
.
├── .gitattributes
├── .github/
│   └── workflows/
│       └── verify.yml
├── LICENSE
├── README.md
├── scripts/
│   └── sync-shared.mjs
├── shared/
│   ├── event-schema.md
│   └── storage-adapters.md
└── skills/
    ├── nextjs-ux-feedback/
    │   ├── SKILL.md
    │   └── references/
    │       ├── event-schema.md
    │       ├── nextjs-tracker.md
    │       └── storage-adapters.md
    ├── react-ux-feedback/
    │   ├── SKILL.md
    │   └── references/
    │       ├── event-schema.md
    │       ├── react-tracker.md
    │       └── storage-adapters.md
    ├── vue-ux-feedback/
    │   ├── SKILL.md
    │   └── references/
    │       ├── event-schema.md
    │       ├── storage-adapters.md
    │       └── vue-tracker.md
    └── vuetify-ux-feedback/
        ├── SKILL.md
        └── references/
            ├── event-schema.md
            ├── storage-adapters.md
            └── vuetify-tracker.md
```

## License

MIT
