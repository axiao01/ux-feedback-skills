<div align="center">
  <img src="assets/logo.png" alt="ux-feedback-skills logo" width="120" />
  <h1>ux-feedback-skills</h1>
  <p>
    Open-source Agent Skills that close the loop between live user behavior and UI/UX fixes across
    <strong>Next.js</strong>, <strong>React</strong>, <strong>Vue 3</strong>, and <strong>Vuetify 3</strong>
    using your own database instead of a third-party analytics vendor.
  </p>
  <p>
    <a href="https://github.com/axiao01/ux-feedback-skills/actions/workflows/verify.yml">
      <img src="https://github.com/axiao01/ux-feedback-skills/actions/workflows/verify.yml/badge.svg" alt="Verify CI" />
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/license-MIT-10B981" alt="MIT License" />
    </a>
    <img src="https://img.shields.io/badge/stacks-Next.js%20%7C%20React%20%7C%20Vue%203%20%7C%20Vuetify%203-38BDF8" alt="Supported stacks: Next.js, React, Vue 3, Vuetify 3" />
    <img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Devin%20%7C%20Codex%20%7C%20Antigravity%20%7C%20Factory%20Droid-6366F1" alt="Supported agents: Claude Code, Devin, Codex, Antigravity, Factory Droid" />
  </p>
  <p>
    <a href="#how-it-works">How it works</a> ·
    <a href="#end-to-end-example">End-to-end example</a> ·
    <a href="#quick-start">Quick start</a> ·
    <a href="#what-gets-tracked">What gets tracked</a> ·
    <a href="#privacy-and-guardrails">Privacy and guardrails</a> ·
    <a href="#supported-databases">Supported databases</a>
  </p>
</div>

## How it works

![UX feedback loop: Mode 1 Instrument, Your Database, Mode 2 Analyze and Suggest](assets/ux-feedback-loop.svg)

Every skill in this repository runs in two distinct phases.

1. **Mode 1, Instrument.** Adds a lightweight, privacy-safe client collector, a `POST /api/ux-telemetry` ingest endpoint, and a thin storage adapter wired into the database your app already uses.
2. **Mode 2, Analyze and suggest.** Runs bounded, read-only aggregations over an explicit date window, maps top friction hotspots back to exact routes and components, and presents a prioritized UX report for your approval before editing UI code.

## End-to-end example

![End-to-end UX feedback walkthrough: friction signal, Mode 2 report, approved diff, and verified post-fix delta](assets/end-to-end-walkthrough.svg)

Run [examples/checkout-friction-demo/run-demo.mjs](examples/checkout-friction-demo/run-demo.mjs) with Node.js 22.13+ to execute the before-and-after SQL hotspot queries on simulated checkout data in memory via `node:sqlite`:

```bash
node examples/checkout-friction-demo/run-demo.mjs
```

## Quick start

### Step 1. Choose one skill for your stack

Install only the skill that matches your application stack. `vuetify-ux-feedback` is self-contained for Vue 3 and Vuetify 3, so Vuetify projects do not need `vue-ux-feedback`.

| Skill | Target stack | Ingest endpoint | Kill-switch env var |
| --- | --- | --- | --- |
| [`nextjs-ux-feedback`](skills/nextjs-ux-feedback/SKILL.md) | Next.js (App Router or Pages Router) | `app/api/ux-telemetry/route.ts` or `pages/api/ux-telemetry.ts` | `NEXT_PUBLIC_UX_TELEMETRY_ENABLED` |
| [`react-ux-feedback`](skills/react-ux-feedback/SKILL.md) | React SPA (Vite, CRA, or Rspack with React Router or TanStack Router) | `POST /api/ux-telemetry` on existing backend API | `VITE_UX_TELEMETRY_ENABLED` or `REACT_APP_UX_TELEMETRY_ENABLED` |
| [`vue-ux-feedback`](skills/vue-ux-feedback/SKILL.md) | Vue 3 SPA (Vite and Vue Router) or Nuxt 3 | Existing backend API or `server/api/ux-telemetry.post.ts` | `VITE_UX_TELEMETRY_ENABLED` or `NUXT_PUBLIC_UX_TELEMETRY_ENABLED` |
| [`vuetify-ux-feedback`](skills/vuetify-ux-feedback/SKILL.md) | Vue 3 and Vuetify 3 (Vite SPA or Nuxt 3 with `vuetify-nuxt-module`) | Existing backend API or `server/api/ux-telemetry.post.ts` | `VITE_UX_TELEMETRY_ENABLED` or `NUXT_PUBLIC_UX_TELEMETRY_ENABLED` |

### Step 2. Install the skill

These skills are packaged for **Claude Code** (validated with `claude plugin validate .`), **Devin**, **Codex**, **Antigravity**, and **Factory Droid**. Each skill uses standard `SKILL.md` format that is portable to other Agent Skills-compatible editors such as Cursor and Windsurf (not live-tested in those editors).

#### Option A: Install with `npx skills` (recommended)

Install one skill into the current project:

```bash
npx skills add axiao01/ux-feedback-skills --skill vuetify-ux-feedback -a claude-code -a devin -a codex -a antigravity -a droid
```

Install all four skills:

```bash
npx skills add axiao01/ux-feedback-skills -a claude-code -a devin -a codex -a antigravity -a droid
```

Add `-g` to install globally instead of in the current project.

#### Option B: Claude Code plugin marketplace

Install all four skills as a Claude Code plugin:

```bash
claude plugin marketplace add axiao01/ux-feedback-skills
claude plugin install ux-feedback-skills@ux-feedback-skills
```

#### Option C: Manual project install (`.agents/skills` or `.claude/skills`)

Copy a single skill directory into `.agents/skills/` for Devin, Codex, Antigravity, and Factory Droid:

```bash
mkdir -p .agents/skills
cp -r /path/to/ux-feedback-skills/skills/vuetify-ux-feedback .agents/skills/
```

Copy into `.claude/skills/` for Claude Code:

```bash
mkdir -p .claude/skills
cp -r /path/to/ux-feedback-skills/skills/vuetify-ux-feedback .claude/skills/
```

Replace `vuetify-ux-feedback` with `nextjs-ux-feedback`, `react-ux-feedback`, or `vue-ux-feedback` as needed.

### Step 3. Instrument your app (Mode 1)

Ask your agent to run Mode 1 using the skill that matches your stack. Example prompts:

- **Next.js and MongoDB:**
  > Use `nextjs-ux-feedback` to add privacy-safe user activity and friction telemetry to this Next.js app and store events in our existing MongoDB database.
- **Vuetify 3 and MongoDB:**
  > Use `vuetify-ux-feedback` to add privacy-safe user activity and friction telemetry to this Vue 3 + Vuetify 3 app and store events in our MongoDB database.
- **React SPA and Postgres or Prisma:**
  > Use `react-ux-feedback` to instrument this React SPA, add `POST /api/ux-telemetry` to our backend API, and store events in Postgres through Prisma.

The agent will inspect your router, database, and consent setup, then add four pieces:

1. A client collector mounted once at your app root.
2. A `POST /api/ux-telemetry` ingest route with payload size, batch count, and timestamp caps.
3. A thin storage adapter (`lib/ux-telemetry/store.ts` or `server/utils/ux-telemetry/store.ts`) plus retention indexes.
4. Stable `data-track="<area>.<action>"` attributes on primary navigation, forms, buttons, and modals.

Collection stays off until you set your framework kill-switch env var from Step 1 to `"true"`.

### Step 4. Analyze telemetry and approve fixes (Mode 2)

After real traffic collects in your database, ask your agent to analyze a bounded date window:

> Use `react-ux-feedback` to analyze the last 14 days of user activity in MongoDB and suggest prioritized UI/UX improvements for our React app.

The agent runs read-only aggregations and returns a report like this before editing any UI components:

```markdown
## UX Telemetry Report (last 14 days, 184 sessions)

### Top Findings & Suggestions

1. **[High] Repeated clicks on submit button - `/checkout`**
   - **Evidence:** 33 of 184 sessions (17.9%) triggered `rage_click` on `checkout.submit` (mostly `mobile`).
   - **Code location:** `src/components/CheckoutForm.tsx`
   - **Likely root cause:** Submit button stays enabled without a loading state during the 1.4s payment request.
   - **Suggested UI/UX change:** Disable the button while submitting and show an inline progress indicator.
   - **Metric to verify:** Reduce `rage_click` rate on `checkout.submit` from 17.9% to under 3%.

Which numbered suggestions would you like implemented?
```

Pick the numbered items you want shipped. The agent applies minimal component edits while keeping `data-track` attributes intact so you can verify post-fix impact with `node scripts/ux-report.mjs --days 7 --compare-prev --format markdown` (see the MongoDB and SQL templates in [shared/storage-adapters.md](shared/storage-adapters.md)).

## What gets tracked

All four skills share the same event contract defined in [shared/event-schema.md](shared/event-schema.md).

| Event type | What it captures |
| --- | --- |
| `page_view` | Normalized route pathname, `prevRoute`, and dwell time (`durationMs`). |
| `click` | Semantic clicks on interactive controls, preferring `data-track` and `data-testid`. |
| `rage_click` | Rapid repeated clicks on the same target that indicate unresponsiveness or confusion. |
| `dead_click` | Clicks on elements that produce no visible navigation, state change, or expected response. |
| `form_error` | Validation failures recorded with field identifier only, never input values. |
| `form_abandon` | Users who interact with a form and leave without completing submission. |
| `js_error` | Uncaught client runtime errors and framework error boundary captures. |
| `api_error` | Failed backend API requests with sanitized status code and normalized endpoint metadata. |
| `perf_slow` | Slow route transitions or interactions captured automatically via `PerformanceObserver` (`event` entries exceeding latency thresholds, capped per session). |
| `custom` | Optional project-specific events that follow the same allowlisted scalar `meta` rules. |

## Privacy and guardrails

- **No raw input values or PII.** Never captures `input`, `textarea`, `select`, or `[contenteditable]` values, passwords, emails, phone numbers, auth tokens, query strings, or URL hashes.
- **Automatic redaction and opt-out markers.** Strips email-like strings, UUIDs, and 6+ digit numbers from labels. Omits labels completely inside any element (or ancestor) marked `data-ux-private`.
- **Anonymous sessions.** Uses a random `sessionId` stored in `sessionStorage` without attaching user identities or raw IP addresses.
- **Explicit kill switch and consent.** Skips initialization unless the framework env var is `"true"` and app consent grants analytics permission.
- **Strict ingest caps and abuse protection.** Rejects untrusted or `"null"` origins (`403`), enforces bounded per-client rate limiting with `Retry-After` (`429`, dropped silently by clients), rejects non-JSON payloads, request bodies over 64 KB, and batches over 50 events, truncates `trackId`, `selector`, `label`, and `meta` values, and clamps client timestamps to within ±5 minutes of server time.
- **Read-only, bounded analysis.** Mode 2 queries always filter by `timestamp` range with `$limit` or `LIMIT` and rank friction hotspots by unique `sessionId` count instead of raw event count.
- **Human-in-the-loop edits.** Mode 2 presents code-backed suggestions first and waits for your selection before changing UI code.

## Supported databases

Each skill wires telemetry into the database your project already runs and never adds a second database.

- **MongoDB (first-class reference).** Works with `mongodb` and `mongoose`. Uses a dedicated `ux_events` collection with a 60-day TTL index on `timestamp`, compound indexes on `{ type: 1, route: 1, timestamp: -1 }` and `{ sessionId: 1, timestamp: 1 }`, and four read-only aggregation pipelines for hotspots, route metrics, friction session timelines, and back-navigation loops.
- **SQL & ORM adapters (PostgreSQL, Prisma, Drizzle, SQLite).** Provides parity with MongoDB: `ux_events` DDL and indexes, Prisma and Drizzle (`pgTable`) schema snippets, a parameterized 60-day retention `DELETE` query, and four ANSI SQL read-only Mode 2 queries verified in CI against `node:sqlite`. Postgres-specific dialect details (`TIMESTAMPTZ` and interval syntax) are documented alongside the portable queries.

- **Read-only CLI report script (`scripts/ux-report.mjs`).** Includes self-contained MongoDB and PostgreSQL (`pg`) reference scripts supporting `--days`, `--compare-prev`, `--format <markdown|json>`, and `--route` for deterministic Mode 2 analysis and post-fix before-vs-after verification.

See [shared/storage-adapters.md](shared/storage-adapters.md) for the full adapter interface, index definitions, aggregation pipelines, and `ux-report.mjs` templates.

## Pairing with static UX and accessibility skills

Static UX and accessibility skills check source code before launch. They catch WCAG contrast issues, missing ARIA labels, inconsistent design tokens, and broken layout rules. Examples include `web-design-guidelines` from [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) and [uxuiprinciples/agent-skills](https://github.com/uxuiprinciples/agent-skills).

This repository adds post-launch behavioral evidence. Run static checks while building components, then run Mode 1, Mode 2, and `--compare-prev` on live telemetry to fix the friction users hit in production.

## Stack expansion policy

This repository maintains four verified stacks: Next.js, React, Vue 3, and Vuetify 3. Keeping the set small preserves contract parity and full CI verification across every tracker and storage template.

Additions are demand-driven. To propose a fifth stack, open a GitHub issue with evidence of real user demand and the framework's router, DOM, or form-validation edge cases.

## Maintaining shared contracts and running verification

All four skills carry identical copies of `event-schema.md` and `storage-adapters.md` from `shared/` so each skill directory works standalone when installed by itself. Edit files in `shared/` only, then sync and check for drift:

```bash
node scripts/sync-shared.mjs
node scripts/sync-shared.mjs --check
```

`--check` exits `0` when all eight reference copies match `shared/` byte-for-byte and exits `1` if any copy is missing or drifted.

To run the full repository verification suite (requires Node.js 22 or newer):

```bash
node .agents/skills/verify/scripts/verify-skill.mjs launch --run-id verify-1
node .agents/skills/verify/scripts/verify-skill.mjs doctor --run-id verify-1
node .agents/skills/verify/scripts/verify-skill.mjs drive all --run-id verify-1
node .agents/skills/verify/scripts/verify-skill.mjs cleanup --run-id verify-1
```

## Repository layout

```text
.
├── .agents/
│   └── skills/
│       └── verify/
│           ├── SKILL.md
│           ├── features/
│           │   ├── README.md
│           │   ├── event-contract.md
│           │   ├── shared-sync.md
│           │   ├── skill-install.md
│           │   ├── storage-analytics.md
│           │   └── tracker-integration.md
│           └── scripts/
│               └── verify-skill.mjs
├── .claude-plugin/
│   ├── marketplace.json
│   └── plugin.json
├── .gitattributes
├── .github/
│   └── workflows/
│       └── verify.yml
├── .gitignore
├── LICENSE
├── README.md
├── assets/
│   ├── end-to-end-walkthrough.svg
│   ├── logo.png
│   └── ux-feedback-loop.svg
├── examples/
│   └── checkout-friction-demo/
│       └── run-demo.mjs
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

[MIT](LICENSE)
