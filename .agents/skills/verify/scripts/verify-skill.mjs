#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import moduleApi from "node:module";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const SHARED_SRC_DIR = path.join(REPO_ROOT, "shared");
const SKILLS_SRC_DIR = path.join(REPO_ROOT, "skills");
const SYNC_SCRIPT = path.join(REPO_ROOT, "scripts", "sync-shared.mjs");
const STAGING_PREFIX = "ux-feedback-skills-verify-";
const EVIDENCE_PREFIX = "ux-feedback-skills-evidence-";

const TARGET_SKILLS = [
	{ name: "nextjs-ux-feedback", trackerFile: "nextjs-tracker.md" },
	{ name: "react-ux-feedback", trackerFile: "react-tracker.md" },
	{ name: "vue-ux-feedback", trackerFile: "vue-tracker.md" },
	{ name: "vuetify-ux-feedback", trackerFile: "vuetify-tracker.md" },
];
const SHARED_FILES = ["event-schema.md", "storage-adapters.md"];
const CORE_EVENTS = [
	"page_view",
	"click",
	"rage_click",
	"dead_click",
	"form_error",
	"form_abandon",
	"js_error",
	"api_error",
	"perf_slow",
];

function fail(message, details = undefined) {
	const payload = { ok: false, error: message };
	if (details !== undefined) payload.details = details;
	console.error(JSON.stringify(payload, null, 2));
	process.exit(1);
}

function parseArgs(argv) {
	const positionals = [];
	const flags = {};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg.startsWith("--")) {
			const key = arg.slice(2);
			const next = argv[i + 1];
			if (next === undefined || next.startsWith("--")) {
				flags[key] = true;
			} else {
				flags[key] = next;
				i += 1;
			}
		} else {
			positionals.push(arg);
		}
	}
	return { positionals, flags };
}

function validateRunId(runId) {
	if (!runId || !/^[a-zA-Z0-9._-]+$/.test(runId)) {
		fail("Invalid --run-id. Use letters, digits, dots, underscores, or hyphens.");
	}
	return runId;
}

function getStagingDir(runId) {
	return path.join(os.tmpdir(), `${STAGING_PREFIX}${runId}`);
}

function isPathInside(child, parent) {
	const rel = path.relative(path.resolve(parent), path.resolve(child));
	return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function getRepoHead() {
	try {
		return execFileSync("git", ["rev-parse", "HEAD"], {
			cwd: REPO_ROOT,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		}).trim();
	} catch {
		return "unknown";
	}
}

function listFilesRecursive(dir) {
	const results = [];
	if (!fs.existsSync(dir)) return results;
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			results.push(...listFilesRecursive(full));
		} else if (entry.isFile()) {
			results.push(full);
		}
	}
	return results.sort();
}

function sha256File(filePath) {
	return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function fingerprintDir(dir) {
	const hash = crypto.createHash("sha256");
	for (const file of listFilesRecursive(dir)) {
		const rel = path.relative(dir, file).replaceAll("\\", "/");
		hash.update(rel);
		hash.update("\0");
		hash.update(fs.readFileSync(file));
		hash.update("\0");
	}
	return hash.digest("hex");
}

function hashValue(value) {
	return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function loadRunManifest(runId) {
	validateRunId(runId);
	const stagingDir = getStagingDir(runId);
	const manifestPath = path.join(stagingDir, "run.json");
	if (!fs.existsSync(manifestPath)) {
		fail(`Run manifest not found for run-id "${runId}". Run launch first.`, {
			manifestPath,
		});
	}
	return JSON.parse(fs.readFileSync(manifestPath, "utf8"));
}

function buildSeedEvents(nowMs) {
	const events = [];
	let seq = 1;
	const add = (offsetMs, fields) => {
		events.push({
			eventId: `evt-${String(seq).padStart(4, "0")}`,
			timestamp: new Date(nowMs + offsetMs).toISOString(),
			viewport: { width: 390, height: 844, deviceClass: "mobile" },
			...fields,
		});
		seq += 1;
	};

	const minute = 60 * 1000;
	const day = 24 * 60 * minute;

	// 10 distinct friction sessions on /checkout.
	// i === 1 ("sess-long") holds 46 events so it falls inside frictionSessionIds.slice(0, 8) and exercises $slice: 40.
	for (let i = 1; i <= 10; i += 1) {
		const sessionId = i === 1 ? "sess-long" : `sess-${i}`;
		const baseOffset = -(i * 60 * minute);
		add(baseOffset, {
			sessionId,
			type: "page_view",
			route: "/cart",
			durationMs: 4200,
		});
		add(baseOffset + 4200, {
			sessionId,
			type: "page_view",
			route: "/checkout",
			prevRoute: "/cart",
			durationMs: 12000 + i * 500,
		});
		add(baseOffset + 6000, {
			sessionId,
			type: "click",
			route: "/checkout",
			target: { trackId: "checkout.coupon-toggle", tag: "button", label: "Add coupon" },
		});
		add(baseOffset + 8000, {
			sessionId,
			type: "rage_click",
			route: "/checkout",
			target: { trackId: "checkout.submit", tag: "button", label: "Complete Purchase" },
		});
		if (i <= 4) {
			add(baseOffset + 11500, {
				sessionId,
				type: "page_view",
				route: "/cart",
				prevRoute: "/checkout",
				durationMs: 2100,
			});
		}
		if (i <= 3) {
			add(baseOffset + 9000, {
				sessionId,
				type: "form_error",
				route: "/checkout",
				target: { trackId: "checkout.postal-code", tag: "input" },
				meta: { formTrackId: "checkout.form", fieldName: "postalCode", reason: "patternMismatch" },
			});
			add(baseOffset + 11000, {
				sessionId,
				type: "form_abandon",
				route: "/checkout",
				meta: { formTrackId: "checkout.form", lastFieldName: "postalCode", touchedFieldCount: 4 },
			});
		}
		if (sessionId === "sess-long") {
			for (let k = 1; k <= 42; k += 1) {
				add(baseOffset + 12000 + k * 100, {
					sessionId,
					type: "click",
					route: "/checkout",
					target: { trackId: "checkout.help", tag: "button", label: "Need help" },
				});
			}
		}
	}

	// 1 noisy desktop session on /pricing with 15 rage_clicks (> 10 on /checkout) so hotspots must rank by uniqueSessions before eventCount.
	const pricingBase = -(2 * 60 * minute);
	add(pricingBase, {
		sessionId: "sess-noisy",
		type: "page_view",
		route: "/pricing",
		prevRoute: "/",
		durationMs: 9000,
		viewport: { width: 1440, height: 900, deviceClass: "desktop" },
	});
	for (let k = 1; k <= 15; k += 1) {
		add(pricingBase + k * 2500, {
			sessionId: "sess-noisy",
			type: "rage_click",
			route: "/pricing",
			target: { trackId: "pricing.compare", tag: "button", label: "Compare plans" },
			viewport: { width: 1440, height: 900, deviceClass: "desktop" },
		});
	}
	add(pricingBase + 40000, {
		sessionId: "sess-noisy",
		type: "dead_click",
		route: "/pricing",
		target: { selector: "section>h2", tag: "h2", label: "Enterprise features" },
		viewport: { width: 1440, height: 900, deviceClass: "desktop" },
	});
	add(pricingBase + 41000, {
		sessionId: "sess-noisy",
		type: "js_error",
		route: "/pricing",
		meta: { message: "TypeError: Cannot read properties of undefined" },
		viewport: { width: 1440, height: 900, deviceClass: "desktop" },
	});
	add(pricingBase + 42000, {
		sessionId: "sess-noisy",
		type: "api_error",
		route: "/pricing",
		durationMs: 820,
		meta: { statusCode: 502, endpoint: "/api/plans" },
		viewport: { width: 1440, height: 900, deviceClass: "desktop" },
	});
	add(pricingBase + 43000, {
		sessionId: "sess-noisy",
		type: "perf_slow",
		route: "/pricing",
		durationMs: 1450,
		target: { trackId: "pricing.toggle-annual", tag: "button" },
		viewport: { width: 1440, height: 900, deviceClass: "desktop" },
	});

	// Out-of-window events (30 days ago) to prove timestamp $match excludes stale rows.
	add(-(30 * day), {
		sessionId: "sess-stale-1",
		type: "rage_click",
		route: "/legacy",
		target: { trackId: "legacy.submit", tag: "button" },
	});
	add(-(30 * day) + 1000, {
		sessionId: "sess-stale-1",
		type: "page_view",
		route: "/legacy",
		durationMs: 3000,
	});

	return events;
}

function runSyncCheck() {
	try {
		const stdout = execFileSync(process.execPath, [SYNC_SCRIPT, "--check"], {
			cwd: REPO_ROOT,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		});
		return { ok: true, parsed: JSON.parse(stdout) };
	} catch (err) {
		const raw = err.stdout || err.stderr || "";
		let parsed = null;
		try {
			parsed = JSON.parse(raw);
		} catch {
			parsed = { raw: raw.trim() };
		}
		return { ok: false, parsed };
	}
}

function cmdLaunch(flags) {
	for (const skill of TARGET_SKILLS) {
		const skillMd = path.join(SKILLS_SRC_DIR, skill.name, "SKILL.md");
		if (!fs.existsSync(skillMd)) {
			fail(`Source skill not found: ${skillMd}`);
		}
	}
	for (const file of SHARED_FILES) {
		const src = path.join(SHARED_SRC_DIR, file);
		if (!fs.existsSync(src)) {
			fail(`Shared canonical file not found: ${src}`);
		}
	}

	const runId = validateRunId(
		flags["run-id"] || `run-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
	);
	const stagingDir = getStagingDir(runId);
	if (fs.existsSync(stagingDir)) {
		fail(`Staging directory already exists for run-id "${runId}". Choose a new run-id or run cleanup.`, {
			stagingDir,
		});
	}

	const artifactsDir = path.resolve(
		flags.artifacts || path.join(os.tmpdir(), `${EVIDENCE_PREFIX}${runId}`),
	);
	if (isPathInside(artifactsDir, stagingDir)) {
		fail("Artifacts directory must not sit inside the staging directory.", {
			artifactsDir,
			stagingDir,
		});
	}

	const stagedSharedDir = path.join(stagingDir, "shared");
	fs.mkdirSync(stagedSharedDir, { recursive: true });
	fs.cpSync(SHARED_SRC_DIR, stagedSharedDir, { recursive: true });

	const installedSkillDirs = {};
	const skillFingerprints = {};
	const installedRoot = path.join(stagingDir, ".agents", "skills");
	fs.mkdirSync(installedRoot, { recursive: true });
	for (const skill of TARGET_SKILLS) {
		const srcDir = path.join(SKILLS_SRC_DIR, skill.name);
		const destDir = path.join(installedRoot, skill.name);
		fs.cpSync(srcDir, destDir, { recursive: true });
		installedSkillDirs[skill.name] = destDir;
		skillFingerprints[skill.name] = fingerprintDir(srcDir);
	}

	fs.mkdirSync(artifactsDir, { recursive: true });

	const nowMs = Date.now();
	const seedEvents = buildSeedEvents(nowMs);
	const seedEventsPath = path.join(stagingDir, "seed-events.json");
	fs.writeFileSync(seedEventsPath, `${JSON.stringify(seedEvents, null, 2)}\n`, "utf8");

	const manifest = {
		runId,
		repoRoot: REPO_ROOT,
		repoHead: getRepoHead(),
		stagingDir,
		stagedSharedDir,
		installedSkillDirs,
		artifactsDir,
		seedEventsPath,
		seedWindow: {
			from: new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString(),
			to: new Date(nowMs + 60 * 1000).toISOString(),
		},
		sharedFingerprint: fingerprintDir(SHARED_SRC_DIR),
		skillFingerprints,
		nodeVersion: process.version,
		createdAt: new Date(nowMs).toISOString(),
	};
	fs.writeFileSync(
		path.join(stagingDir, "run.json"),
		`${JSON.stringify(manifest, null, 2)}\n`,
		"utf8",
	);

	console.log(JSON.stringify({ ok: true, status: "ready", ...manifest }, null, 2));
}

async function cmdDoctor(flags) {
	const runId = validateRunId(flags["run-id"]);
	const manifest = loadRunManifest(runId);
	const checks = [];
	const addCheck = (name, pass, observed, expected) => {
		checks.push({ name, pass, observed, expected });
	};

	addCheck(
		"node_strip_ts",
		typeof moduleApi.stripTypeScriptTypes === "function",
		`${process.version} (stripTypeScriptTypes=${typeof moduleApi.stripTypeScriptTypes})`,
		"Node >= 22 with module.stripTypeScriptTypes",
	);
	let sqliteAvailable = false;
	let sqliteObserved = "unavailable";
	try {
		const { DatabaseSync } = await loadSqliteSafe();
		sqliteAvailable = typeof DatabaseSync === "function";
		sqliteObserved = `${process.version} (DatabaseSync=${typeof DatabaseSync})`;
	} catch (err) {
		sqliteObserved = `${process.version} (${err.message})`;
	}
	addCheck(
		"node_sqlite_available",
		sqliteAvailable,
		sqliteObserved,
		"Node >= 22 with node:sqlite DatabaseSync",
	);
	addCheck(
		"repo_root_match",
		path.resolve(manifest.repoRoot) === REPO_ROOT,
		manifest.repoRoot,
		REPO_ROOT,
	);
	const currentHead = getRepoHead();
	addCheck("repo_head_match", manifest.repoHead === currentHead, currentHead, manifest.repoHead);

	const missingStaged = [];
	const staleSkills = [];
	for (const skill of TARGET_SKILLS) {
		const destDir = manifest.installedSkillDirs?.[skill.name];
		const srcDir = path.join(SKILLS_SRC_DIR, skill.name);
		if (!destDir || !fs.existsSync(path.join(destDir, "SKILL.md"))) {
			missingStaged.push(skill.name);
			continue;
		}
		if (fingerprintDir(destDir) !== fingerprintDir(srcDir)) {
			staleSkills.push(skill.name);
		}
	}
	addCheck("all_staged_skills_present", missingStaged.length === 0, missingStaged, []);
	addCheck("all_staged_skills_fresh", staleSkills.length === 0, staleSkills, []);

	const stagedSharedFresh =
		fs.existsSync(manifest.stagedSharedDir) &&
		fingerprintDir(manifest.stagedSharedDir) === fingerprintDir(SHARED_SRC_DIR);
	addCheck("staged_shared_fresh", stagedSharedFresh, manifest.stagedSharedDir, SHARED_SRC_DIR);

	const syncStatus = runSyncCheck();
	addCheck("workspace_shared_synced", syncStatus.ok, syncStatus.parsed, "ok=true, drifted=[]");

	let seedCount = 0;
	let seedValid = false;
	if (fs.existsSync(manifest.seedEventsPath)) {
		const parsed = JSON.parse(fs.readFileSync(manifest.seedEventsPath, "utf8"));
		seedValid = Array.isArray(parsed) && parsed.length > 0;
		seedCount = Array.isArray(parsed) ? parsed.length : 0;
	}
	addCheck("seed_events_ready", seedValid, `${seedCount} events`, "Non-empty JSON array");

	const artifactsIsolated =
		fs.existsSync(manifest.artifactsDir) && !isPathInside(manifest.artifactsDir, manifest.stagingDir);
	addCheck(
		"artifacts_dir_isolated",
		artifactsIsolated,
		manifest.artifactsDir,
		"Existing directory outside stagingDir",
	);

	const ok = checks.every((c) => c.pass);
	console.log(
		JSON.stringify(
			{
				ok,
				runId: manifest.runId,
				repoHead: currentHead,
				stagingDir: manifest.stagingDir,
				artifactsDir: manifest.artifactsDir,
				checks,
			},
			null,
			2,
		),
	);
	if (!ok) process.exit(1);
}

function parseFrontmatter(markdown) {
	const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
	if (!match) return null;
	const lines = match[1].split(/\r?\n/);
	const data = {};
	let activeKey = null;
	let activeMode = null;
	for (const line of lines) {
		const keyMatch = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
		if (keyMatch && !line.startsWith(" ")) {
			const [, key, rawVal] = keyMatch;
			if (rawVal === ">-" || rawVal === ">" || rawVal === "|-" || rawVal === "|") {
				data[key] = "";
				activeKey = key;
				activeMode = "scalar";
			} else if (rawVal === "") {
				data[key] = {};
				activeKey = key;
				activeMode = "map";
			} else {
				data[key] = rawVal.replace(/^["']|["']$/g, "").trim();
				activeKey = null;
				activeMode = null;
			}
		} else if (activeKey && /^\s+/.test(line)) {
			if (activeMode === "map") {
				const nested = line.trim().match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
				if (nested) {
					data[activeKey][nested[1]] = nested[2].replace(/^["']|["']$/g, "").trim();
				}
			} else {
				data[activeKey] = data[activeKey]
					? `${data[activeKey]} ${line.trim()}`
					: line.trim();
			}
		}
	}
	return data;
}

function parseReadmeTreePaths(treeText) {
	const paths = [];
	const stack = [];
	for (const line of treeText.split(/\r?\n/)) {
		const match = line.match(/^([│ ]*)(?:├── |└── )(.+)$/);
		if (!match) continue;
		const depth = Math.floor(match[1].length / 4);
		const entry = match[2].trim().replace(/\/$/, "");
		stack[depth] = entry;
		stack.length = depth + 1;
		paths.push(stack.join("/"));
	}
	return paths;
}

function extractFencedBlocks(markdown) {
	const blocks = [];
	const regex = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;
	let match;
	while ((match = regex.exec(markdown)) !== null) {
		const preceding = markdown.slice(0, match.index);
		const headings = [...preceding.matchAll(/^#{2,6}\s+(.+)$/gm)];
		const heading = headings.length ? headings[headings.length - 1][1].trim() : "";
		blocks.push({ lang: match[1].toLowerCase(), code: match[2], heading });
	}
	return blocks;
}

function stripTsSafe(code) {
	const originalEmitWarning = process.emitWarning;
	process.emitWarning = () => {};
	try {
		return moduleApi.stripTypeScriptTypes(code);
	} finally {
		process.emitWarning = originalEmitWarning;
	}
}

async function loadSqliteSafe() {
	const originalEmitWarning = process.emitWarning;
	process.emitWarning = (warning, ...args) => {
		const name = typeof warning === "object" && warning !== null ? warning.name : args[0];
		if (name === "ExperimentalWarning") return;
		return originalEmitWarning.call(process, warning, ...args);
	};
	try {
		return await import("node:sqlite");
	} finally {
		process.emitWarning = originalEmitWarning;
	}
}

function extractRelativeLinks(markdown) {
	const links = [];
	const regex = /\[[^\]]+\]\(([^)]+)\)/g;
	let match;
	while ((match = regex.exec(markdown)) !== null) {
		const target = match[1].trim().split("#")[0];
		if (!target || /^(https?:|mailto:|#)/i.test(target)) continue;
		links.push(target);
	}
	return links;
}

function extractEventTypesFromSchema(schemaMd) {
	const tsBlocks = extractFencedBlocks(schemaMd).filter((b) => b.lang === "ts");
	const combined = tsBlocks.map((b) => b.code).join("\n");
	const unionMatch = combined.match(/export\s+type\s+UxEventType\s*=\s*([\s\S]*?);/);
	if (!unionMatch) return [];
	return [...unionMatch[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
}

function extractSchemaLimits(schemaMd) {
	const num = (regex, fallback = null) => {
		const m = schemaMd.match(regex);
		return m ? Number(m[1]) : fallback;
	};
	return {
		maxBodyKb: num(/larger than \*\*(\d+)\s*KB\*\*/i),
		maxEvents: num(/more than \*\*(\d+)\s*events\*\*/i),
		maxTrackId: num(/trackId\s*<=\s*(\d+)/),
		maxSelector: num(/selector\s*<=\s*(\d+)/),
		maxLabel: num(/label\s*<=\s*(\d+)/),
		maxMetaKeys: num(/`meta`\s*max\s*(\d+)\s*keys/),
		maxMetaVal: num(/values\s*max\s*(\d+)\s*chars/),
		timestampMinutes: num(/±(\d+)\s*minutes/),
	};
}

function normalizeRoute(rawRoute) {
	const pathname = String(rawRoute || "/").split("?")[0].split("#")[0] || "/";
	return pathname
		.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")
		.replace(/\b[0-9a-f]{24}\b/gi, ":id");
}

function redactLabel(rawLabel) {
	if (!rawLabel) return undefined;
	return String(rawLabel)
		.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted]")
		.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[redacted]")
		.replace(/\b\d{6,}\b/g, "[redacted]");
}

function sanitizeEvent(raw, allowedTypes, limits, nowMs) {
	if (!raw || typeof raw !== "object" || !allowedTypes.has(raw.type)) return null;
	if (!raw.eventId || !raw.sessionId || !raw.viewport) return null;

	const maxDriftMs = (limits.timestampMinutes || 5) * 60 * 1000;
	const parsedTs = Date.parse(raw.timestamp);
	let timestampMs = Number.isNaN(parsedTs) ? nowMs : parsedTs;
	if (Math.abs(timestampMs - nowMs) > maxDriftMs) {
		timestampMs = nowMs;
	}

	const clean = {
		eventId: String(raw.eventId),
		sessionId: String(raw.sessionId),
		timestamp: new Date(timestampMs).toISOString(),
		type: raw.type,
		route: normalizeRoute(raw.route),
		viewport: {
			width: Number(raw.viewport.width) || 0,
			height: Number(raw.viewport.height) || 0,
			deviceClass: ["mobile", "tablet", "desktop"].includes(raw.viewport.deviceClass)
				? raw.viewport.deviceClass
				: "desktop",
		},
	};

	if (raw.prevRoute) clean.prevRoute = normalizeRoute(raw.prevRoute);
	if (typeof raw.durationMs === "number") clean.durationMs = raw.durationMs;

	if (raw.target && typeof raw.target === "object") {
		const target = {};
		if (raw.target.trackId) target.trackId = String(raw.target.trackId).slice(0, limits.maxTrackId);
		if (raw.target.tag) target.tag = String(raw.target.tag).toLowerCase();
		if (raw.target.role) target.role = String(raw.target.role);
		if (raw.target.selector) {
			target.selector = String(raw.target.selector).slice(0, limits.maxSelector);
		}
		const isPrivate = raw.target.uxPrivate === true;
		const isInput = ["input", "textarea", "select"].includes(target.tag);
		if (raw.target.label && !isPrivate && !isInput) {
			target.label = redactLabel(raw.target.label).slice(0, limits.maxLabel);
		}
		clean.target = target;
	}

	if (raw.meta && typeof raw.meta === "object") {
		const cleanMeta = {};
		const entries = Object.entries(raw.meta).slice(0, limits.maxMetaKeys);
		for (const [key, val] of entries) {
			if (typeof val === "string") {
				cleanMeta[key] = val.slice(0, limits.maxMetaVal);
			} else if (typeof val === "number" || typeof val === "boolean") {
				cleanMeta[key] = val;
			}
		}
		clean.meta = cleanMeta;
	}

	return clean;
}

function getField(doc, pathStr) {
	const parts = pathStr.split(".");
	let cur = doc;
	for (const part of parts) {
		if (cur === null || cur === undefined) return undefined;
		cur = cur[part];
	}
	return cur;
}

function evalExpr(expr, doc) {
	if (typeof expr === "string") {
		return expr.startsWith("$") ? getField(doc, expr.slice(1)) : expr;
	}
	if (expr === null || typeof expr !== "object" || Array.isArray(expr)) {
		return expr;
	}
	if ("$ifNull" in expr) {
		for (const branch of expr.$ifNull) {
			const val = evalExpr(branch, doc);
			if (val !== null && val !== undefined) return val;
		}
		return null;
	}
	if ("$size" in expr) {
		const val = evalExpr(expr.$size, doc);
		return Array.isArray(val) ? val.length : 0;
	}
	if ("$round" in expr) {
		const [valExpr, places = 0] = expr.$round;
		const val = evalExpr(valExpr, doc);
		if (typeof val !== "number" || Number.isNaN(val)) return null;
		const factor = 10 ** places;
		return Math.round(val * factor) / factor;
	}
	if ("$slice" in expr) {
		const [arrExpr, count] = expr.$slice;
		const arr = evalExpr(arrExpr, doc);
		return Array.isArray(arr) ? arr.slice(0, count) : [];
	}
	const out = {};
	for (const [k, v] of Object.entries(expr)) {
		out[k] = evalExpr(v, doc);
	}
	return out;
}

function matchesFilter(doc, filter) {
	for (const [field, cond] of Object.entries(filter)) {
		const val = getField(doc, field);
		if (cond !== null && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
			for (const [op, target] of Object.entries(cond)) {
				const cmpVal = val instanceof Date ? val.getTime() : val;
				const cmpTarget = target instanceof Date ? target.getTime() : target;
				if (op === "$gte" && !(cmpVal >= cmpTarget)) return false;
				if (op === "$lte" && !(cmpVal <= cmpTarget)) return false;
				if (op === "$ne" && (val === target || (target === null && val === undefined))) return false;
				if (op === "$in" && !target.includes(val)) return false;
			}
		} else if (val !== cond) {
			return false;
		}
	}
	return true;
}

function runMongoAggregation(docs, pipeline) {
	let rows = docs.map((d) => ({ ...d }));
	for (const stage of pipeline) {
		if ("$match" in stage) {
			rows = rows.filter((doc) => matchesFilter(doc, stage.$match));
		} else if ("$sort" in stage) {
			const keys = Object.entries(stage.$sort);
			rows.sort((a, b) => {
				for (const [field, dir] of keys) {
					const av = getField(a, field);
					const bv = getField(b, field);
					const ac = av instanceof Date ? av.getTime() : av;
					const bc = bv instanceof Date ? bv.getTime() : bv;
					if (ac === bc) continue;
					if (ac === undefined || ac === null) return 1 * dir;
					if (bc === undefined || bc === null) return -1 * dir;
					return (ac < bc ? -1 : 1) * dir;
				}
				return 0;
			});
		} else if ("$group" in stage) {
			const spec = stage.$group;
			const groups = new Map();
			for (const doc of rows) {
				const idVal = evalExpr(spec._id, doc);
				const key = JSON.stringify(idVal);
				if (!groups.has(key)) {
					groups.set(key, { _id: idVal, docs: [] });
				}
				groups.get(key).docs.push(doc);
			}
			const grouped = [];
			for (const { _id, docs: groupDocs } of groups.values()) {
				const acc = { _id };
				for (const [field, opObj] of Object.entries(spec)) {
					if (field === "_id") continue;
					if ("$sum" in opObj) {
						acc[field] = groupDocs.reduce(
							(total, d) => total + Number(evalExpr(opObj.$sum, d) || 0),
							0,
						);
					} else if ("$addToSet" in opObj) {
						const set = new Set();
						for (const d of groupDocs) {
							const v = evalExpr(opObj.$addToSet, d);
							if (v !== undefined) set.add(v);
						}
						acc[field] = [...set];
					} else if ("$first" in opObj) {
						acc[field] = evalExpr(opObj.$first, groupDocs[0]);
					} else if ("$avg" in opObj) {
						const nums = groupDocs
							.map((d) => evalExpr(opObj.$avg, d))
							.filter((n) => typeof n === "number" && !Number.isNaN(n));
						acc[field] = nums.length
							? nums.reduce((sum, n) => sum + n, 0) / nums.length
							: null;
					} else if ("$push" in opObj) {
						acc[field] = groupDocs.map((d) => evalExpr(opObj.$push, d));
					} else {
						throw new Error(`Unsupported $group operator in ${field}`);
					}
				}
				grouped.push(acc);
			}
			rows = grouped;
		} else if ("$project" in stage) {
			const spec = stage.$project;
			rows = rows.map((doc) => {
				const projected = {};
				if (spec._id !== 0) projected._id = doc._id;
				for (const [field, rule] of Object.entries(spec)) {
					if (field === "_id") continue;
					if (rule === 1) {
						projected[field] = doc[field];
					} else {
						projected[field] = evalExpr(rule, doc);
					}
				}
				return projected;
			});
		} else if ("$limit" in stage) {
			rows = rows.slice(0, stage.$limit);
		} else {
			throw new Error(`Unsupported aggregation stage: ${Object.keys(stage).join(",")}`);
		}
	}
	return rows;
}

function writeEvidence(manifest, featureId, entryPoint, checks, extras = {}) {
	const passed = checks.every((c) => c.pass);
	const record = {
		featureId,
		runId: manifest.runId,
		repoHead: manifest.repoHead,
		entryPoint,
		timestamp: new Date().toISOString(),
		status: passed ? "pass" : "fail",
		checks,
		...extras,
	};
	const jsonPath = path.join(manifest.artifactsDir, `${featureId}.json`);
	const logPath = path.join(manifest.artifactsDir, `${featureId}.log`);
	fs.writeFileSync(jsonPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");

	const logLines = [
		`feature=${featureId} status=${record.status} runId=${manifest.runId} head=${manifest.repoHead}`,
		`entryPoint=${entryPoint}`,
		...checks.map(
			(c) => `[${c.pass ? "PASS" : "FAIL"}] ${c.name}: observed=${JSON.stringify(c.observed)} expected=${JSON.stringify(c.expected)}`,
		),
	];
	fs.writeFileSync(logPath, `${logLines.join("\n")}\n`, "utf8");
	return { record, jsonPath, logPath };
}

async function driveSharedSync(manifest) {
	const checks = [];
	const check = (name, pass, observed, expected) => checks.push({ name, pass, observed, expected });

	const syncRes = runSyncCheck();
	check("sync_script_check_passes", syncRes.ok, syncRes.parsed, { ok: true, checked: 8, drifted: [] });

	const workspaceDrifted = [];
	const stagedDrifted = [];
	for (const file of SHARED_FILES) {
		const wsSrcHash = sha256File(path.join(SHARED_SRC_DIR, file));
		const stagedSrcHash = sha256File(path.join(manifest.stagedSharedDir, file));
		for (const skill of TARGET_SKILLS) {
			const wsDest = path.join(SKILLS_SRC_DIR, skill.name, "references", file);
			if (!fs.existsSync(wsDest) || sha256File(wsDest) !== wsSrcHash) {
				workspaceDrifted.push(`${skill.name}/${file}`);
			}
			const stagedDest = path.join(manifest.installedSkillDirs[skill.name], "references", file);
			if (!fs.existsSync(stagedDest) || sha256File(stagedDest) !== stagedSrcHash) {
				stagedDrifted.push(`${skill.name}/${file}`);
			}
		}
	}
	check("workspace_copies_match_shared", workspaceDrifted.length === 0, workspaceDrifted, []);
	check("staged_copies_match_shared", stagedDrifted.length === 0, stagedDrifted, []);

	return writeEvidence(
		manifest,
		"shared-sync",
		"scripts/sync-shared.mjs --check + byte-for-byte workspace and staging comparison",
		checks,
		{ sharedFiles: SHARED_FILES, targetSkills: TARGET_SKILLS.map((s) => s.name) },
	);
}

async function driveSkillInstall(manifest) {
	const checks = [];
	const check = (name, pass, observed, expected) => checks.push({ name, pass, observed, expected });

	const expectedAgents = ["Claude Code", "Devin", "Codex", "Antigravity", "Factory Droid"];
	const frontmatterIssues = [];
	const sizeReport = {};
	const brokenLinks = [];
	let totalLinks = 0;

	for (const skill of TARGET_SKILLS) {
		const skillDir = manifest.installedSkillDirs[skill.name];
		const skillPath = path.join(skillDir, "SKILL.md");
		const skillText = fs.readFileSync(skillPath, "utf8");
		const skillBytes = Buffer.byteLength(skillText, "utf8");
		sizeReport[skill.name] = skillBytes;

		const fm = parseFrontmatter(skillText);
		if (!fm) {
			frontmatterIssues.push(`${skill.name}: missing frontmatter`);
		} else {
			if (fm.name !== skill.name) frontmatterIssues.push(`${skill.name}: name=${fm.name}`);
			if (!fm.description || !/telemetry|ux/i.test(fm.description)) {
				frontmatterIssues.push(`${skill.name}: invalid description`);
			}
			const compat = fm.compatibility || "";
			for (const agent of expectedAgents) {
				if (!compat.includes(agent)) frontmatterIssues.push(`${skill.name}: missing ${agent}`);
			}
			if ("disable-model-invocation" in fm) {
				frontmatterIssues.push(`${skill.name}: disable-model-invocation set`);
			}
		}

		const mdFiles = listFilesRecursive(skillDir).filter((f) => f.endsWith(".md"));
		for (const mdFile of mdFiles) {
			const text = fs.readFileSync(mdFile, "utf8");
			for (const target of extractRelativeLinks(text)) {
				totalLinks += 1;
				const resolved = path.resolve(path.dirname(mdFile), target);
				if (!fs.existsSync(resolved)) {
					brokenLinks.push({
						skill: skill.name,
						from: path.relative(skillDir, mdFile),
						target,
					});
				}
			}
		}
	}

	check("all_frontmatter_valid", frontmatterIssues.length === 0, frontmatterIssues, []);
	const verifyFm = parseFrontmatter(
		fs.readFileSync(path.join(REPO_ROOT, ".agents", "skills", "verify", "SKILL.md"), "utf8"),
	);
	check(
		"verify_skill_marked_internal",
		verifyFm?.metadata?.internal === "true",
		verifyFm?.metadata || null,
		{ internal: "true" },
	);
	const oversized = Object.entries(sizeReport)
		.filter(([, bytes]) => bytes > 24000)
		.map(([name, bytes]) => ({ name, bytes }));
	check("all_skills_under_24kb", oversized.length === 0, sizeReport, "Every SKILL.md <= 24000 bytes");

	// Check relative links across all repo markdown files (verify skill, shared docs, README) as well as staged skills.
	const extraMdFiles = [
		path.join(REPO_ROOT, "README.md"),
		...listFilesRecursive(path.join(REPO_ROOT, "shared")).filter((f) => f.endsWith(".md")),
		...listFilesRecursive(path.join(REPO_ROOT, ".agents", "skills", "verify")).filter((f) =>
			f.endsWith(".md"),
		),
	];
	for (const mdFile of extraMdFiles) {
		const text = fs.readFileSync(mdFile, "utf8");
		for (const target of extractRelativeLinks(text)) {
			totalLinks += 1;
			const resolved = path.resolve(path.dirname(mdFile), target);
			if (!fs.existsSync(resolved)) {
				brokenLinks.push({
					from: path.relative(REPO_ROOT, mdFile).replaceAll("\\", "/"),
					target,
				});
			}
		}
	}
	check("all_relative_links_resolve", brokenLinks.length === 0 && totalLinks >= 8, {
		totalLinks,
		brokenLinks,
	}, "Zero broken relative links across repo and all 4 staged skills");

	const manifestIssues = [];
	const semverRe = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
	const pluginPath = path.join(REPO_ROOT, ".claude-plugin", "plugin.json");
	const marketplacePath = path.join(REPO_ROOT, ".claude-plugin", "marketplace.json");
	const checkSkillPaths = (label, skillsList) => {
		if (!Array.isArray(skillsList)) {
			manifestIssues.push(`${label}: skills must be an array`);
			return;
		}
		for (const entry of skillsList) {
			if (typeof entry !== "string" || entry.trim().length === 0) {
				manifestIssues.push(`${label}: invalid skills entry`);
				continue;
			}
			const resolved = path.resolve(REPO_ROOT, entry);
			if (!isPathInside(resolved, REPO_ROOT) || !fs.existsSync(resolved)) {
				manifestIssues.push(`${label}: missing or out-of-repo skill path ${entry}`);
			}
		}
	};

	let pluginJson = null;
	if (!fs.existsSync(pluginPath)) {
		manifestIssues.push("missing .claude-plugin/plugin.json");
	} else {
		try {
			pluginJson = JSON.parse(fs.readFileSync(pluginPath, "utf8"));
		} catch (err) {
			manifestIssues.push(`plugin.json parse error: ${err.message}`);
		}
	}
	if (pluginJson) {
		if (pluginJson.name !== "ux-feedback-skills") {
			manifestIssues.push(`plugin.json: name=${pluginJson.name}`);
		}
		if (typeof pluginJson.version !== "string" || !semverRe.test(pluginJson.version)) {
			manifestIssues.push(`plugin.json: invalid semver version=${pluginJson.version}`);
		}
		if (typeof pluginJson.description !== "string" || pluginJson.description.trim().length === 0) {
			manifestIssues.push("plugin.json: missing description");
		}
		if (pluginJson.license !== "MIT") {
			manifestIssues.push(`plugin.json: license=${pluginJson.license}`);
		}
		if (typeof pluginJson.author?.name !== "string" || pluginJson.author.name.trim().length === 0) {
			manifestIssues.push("plugin.json: missing author.name");
		}
		if (pluginJson.skills !== undefined) {
			checkSkillPaths("plugin.json", pluginJson.skills);
		} else {
			for (const skill of TARGET_SKILLS) {
				const defaultSkillMd = path.join(SKILLS_SRC_DIR, skill.name, "SKILL.md");
				if (!fs.existsSync(defaultSkillMd)) {
					manifestIssues.push(`plugin.json: missing default auto-discovered skill ${skill.name}/SKILL.md`);
				}
			}
		}
	}

	let marketplaceJson = null;
	if (!fs.existsSync(marketplacePath)) {
		manifestIssues.push("missing .claude-plugin/marketplace.json");
	} else {
		try {
			marketplaceJson = JSON.parse(fs.readFileSync(marketplacePath, "utf8"));
		} catch (err) {
			manifestIssues.push(`marketplace.json parse error: ${err.message}`);
		}
	}
	let marketplaceEntry = null;
	if (marketplaceJson) {
		if (typeof marketplaceJson.name !== "string" || marketplaceJson.name.trim().length === 0) {
			manifestIssues.push("marketplace.json: missing name");
		}
		if (typeof marketplaceJson.owner?.name !== "string" || marketplaceJson.owner.name.trim().length === 0) {
			manifestIssues.push("marketplace.json: missing owner.name");
		}
		if (!Array.isArray(marketplaceJson.plugins)) {
			manifestIssues.push("marketplace.json: plugins must be an array");
		} else {
			marketplaceEntry = marketplaceJson.plugins.find(
				(p) => p?.name === "ux-feedback-skills" && p?.source === "./",
			);
			if (!marketplaceEntry) {
				manifestIssues.push('marketplace.json: missing plugin entry { name: "ux-feedback-skills", source: "./" }');
			} else if (
				marketplaceEntry.version !== undefined &&
				marketplaceEntry.version !== pluginJson?.version
			) {
				manifestIssues.push(
					`marketplace.json: version ${marketplaceEntry.version} does not match plugin.json version ${pluginJson?.version}`,
				);
			}
			for (const entry of marketplaceJson.plugins) {
				if (entry?.skills !== undefined) {
					checkSkillPaths(`marketplace.json[${entry?.name ?? "unknown"}]`, entry.skills);
				}
			}
		}
	}

	const straySkillClaudePaths = [];
	const skillClaudeDirs = [".claude", ".claude-plugin"];
	for (const skill of TARGET_SKILLS) {
		for (const rel of skillClaudeDirs) {
			if (fs.existsSync(path.join(SKILLS_SRC_DIR, skill.name, rel))) {
				straySkillClaudePaths.push(`repo:${skill.name}/${rel}`);
			}
			if (fs.existsSync(path.join(manifest.installedSkillDirs[skill.name], rel))) {
				straySkillClaudePaths.push(`staged:${skill.name}/${rel}`);
			}
		}
	}
	if (straySkillClaudePaths.length > 0) {
		manifestIssues.push(`stray Claude folders inside skills: ${straySkillClaudePaths.join(", ")}`);
	}
	check(
		"claude_plugin_manifests_valid",
		manifestIssues.length === 0,
		{
			issues: manifestIssues,
			pluginVersion: pluginJson?.version ?? null,
			marketplacePlugins: Array.isArray(marketplaceJson?.plugins) ? marketplaceJson.plugins.length : 0,
			straySkillClaudePaths,
		},
		"Valid .claude-plugin/plugin.json and .claude-plugin/marketplace.json with no stray Claude dirs inside skills/",
	);

	const readmeText = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
	const missingFromReadme = TARGET_SKILLS.map((s) => s.name).filter((name) => !readmeText.includes(name));
	const treeBlock = extractFencedBlocks(readmeText).find((b) => b.lang === "text");
	const readmeTreePaths = treeBlock ? parseReadmeTreePaths(treeBlock.code) : [];
	const missingTreePaths = readmeTreePaths.filter(
		(rel) => !fs.existsSync(path.join(REPO_ROOT, rel)),
	);
	const hasAgentsSkills = readmeText.includes(".agents/skills");
	const hasClaudeSkills = readmeText.includes(".claude/skills");
	const hasClaudePlugin = readmeText.includes("claude plugin");
	check(
		"readme_lists_all_skills_and_install",
		missingFromReadme.length === 0 && hasAgentsSkills && hasClaudeSkills && hasClaudePlugin,
		{
			missingSkills: missingFromReadme,
			hasAgentsSkills,
			hasClaudeSkills,
			hasClaudePlugin,
		},
		{
			missingSkills: [],
			hasAgentsSkills: true,
			hasClaudeSkills: true,
			hasClaudePlugin: true,
		},
	);
	check(
		"readme_tree_paths_exist",
		readmeTreePaths.length > 0 && missingTreePaths.length === 0,
		{ checkedCount: readmeTreePaths.length, missingTreePaths },
		"Every path in README.md Repository layout tree exists on disk",
	);

	const logoPath = path.join(REPO_ROOT, "assets", "logo.png");
	const logoExists = fs.existsSync(logoPath);
	const logoBytes = logoExists ? fs.statSync(logoPath).size : null;
	check(
		"logo_png_optimized",
		logoExists && logoBytes <= 51200,
		{ exists: logoExists, bytes: logoBytes },
		"assets/logo.png exists and is <= 51200 bytes",
	);

	const demoPath = path.join(REPO_ROOT, "examples", "checkout-friction-demo", "run-demo.mjs");
	const demoExpectedLine = "17.9% -> 2.1% (-15.8pp, improved)";
	let demoObserved = { exists: fs.existsSync(demoPath), status: null, stderr: "", hasExpectedDelta: false };
	if (demoObserved.exists) {
		const res = spawnSync(process.execPath, [demoPath], {
			cwd: REPO_ROOT,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		});
		const stderr = res.stderr || "";
		const stdout = res.stdout || "";
		demoObserved = {
			exists: true,
			status: res.status,
			stderr,
			hasExpectedDelta: stdout.includes(demoExpectedLine),
		};
	}
	check(
		"demo_script_runs_cleanly",
		demoObserved.exists &&
			demoObserved.status === 0 &&
			demoObserved.stderr === "" &&
			demoObserved.hasExpectedDelta,
		demoObserved,
		`Exit 0, empty stderr, and stdout includes "${demoExpectedLine}"`,
	);

	return writeEvidence(
		manifest,
		"skill-install",
		"manual copy of all 4 skills to .agents/skills/<skill>",
		checks,
		{ sizeReport, totalLinks },
	);
}

function loadSchemaHelpers(schemaMd) {
	const helperBlock = extractFencedBlocks(schemaMd).find(
		(b) =>
			b.lang === "ts" &&
			b.code.includes("normalizeRoute") &&
			b.code.includes("redactLabel") &&
			b.code.includes("isAllowedOrigin") &&
			b.code.includes("createRateLimiter"),
	);
	if (!helperBlock) {
		throw new Error("Canonical sanitization/guard helper ts block not found in event-schema.md");
	}
	const jsCode = stripTsSafe(helperBlock.code).replace(/^\s*export\s+/gm, "");
	return vm.runInNewContext(
		`${jsCode}\n({ normalizeRoute, redactLabel, isAllowedOrigin, createRateLimiter });`,
		{ URL, Map, Set, Math, Date, String },
	);
}

async function driveEventContract(manifest) {
	const checks = [];
	const check = (name, pass, observed, expected) => checks.push({ name, pass, observed, expected });

	const sharedSchemaMd = fs.readFileSync(path.join(manifest.stagedSharedDir, "event-schema.md"), "utf8");
	const sharedStorageMd = fs.readFileSync(path.join(manifest.stagedSharedDir, "storage-adapters.md"), "utf8");

	const tsErrors = [];
	let tsBlockCount = 0;
	const schemaFiles = [
		{ label: "shared/event-schema.md", content: sharedSchemaMd },
		...TARGET_SKILLS.map((s) => ({
			label: `${s.name}/references/event-schema.md`,
			content: fs.readFileSync(
				path.join(manifest.installedSkillDirs[s.name], "references", "event-schema.md"),
				"utf8",
			),
		})),
	];
	for (const { label, content } of schemaFiles) {
		const tsBlocks = extractFencedBlocks(content).filter((b) => b.lang === "ts");
		if (tsBlocks.length === 0) tsErrors.push({ label, message: "No ts block found" });
		for (let i = 0; i < tsBlocks.length; i += 1) {
			tsBlockCount += 1;
			try {
				stripTsSafe(tsBlocks[i].code);
			} catch (err) {
				tsErrors.push({ label, block: i, message: err.message });
			}
		}
	}
	check("event_schema_ts_valid_all_copies", tsBlockCount >= 5 && tsErrors.length === 0, {
		tsBlockCount,
		tsErrors,
	}, "Valid TS blocks in shared/ and all 4 staged skill copies");

	const declaredTypes = extractEventTypesFromSchema(sharedSchemaMd);
	const allowedTypes = new Set(declaredTypes);
	check("ux_event_types_extracted", declaredTypes.length >= 9, declaredTypes, ">= 9 UxEventType members");

	const adapterInMatches = [...sharedStorageMd.matchAll(/type:\s*\{\s*\$in:\s*\[([^\]]+)\]/g)].flatMap(
		(m) => [...m[1].matchAll(/"([a-z0-9_]+)"/g)].map((t) => t[1]),
	);
	const undeclaredAdapterTypes = adapterInMatches.filter((t) => !allowedTypes.has(t));
	check(
		"adapter_event_types_declared",
		adapterInMatches.length > 0 && undeclaredAdapterTypes.length === 0,
		{ referencedCount: adapterInMatches.length, undeclaredAdapterTypes },
		"Every event type in storage-adapters.md exists in UxEventType",
	);

	const sqlInMatches = [...sharedStorageMd.matchAll(/type\s+IN\s*\(([^)]+)\)/gi)].flatMap(
		(m) => [...m[1].matchAll(/'([a-z0-9_]+)'/g)].map((t) => t[1]),
	);
	const undeclaredSqlTypes = sqlInMatches.filter((t) => !allowedTypes.has(t));
	check(
		"sql_adapter_event_types_declared",
		sqlInMatches.length > 0 && undeclaredSqlTypes.length === 0,
		{ referencedCount: sqlInMatches.length, undeclaredSqlTypes },
		"Every SQL type IN (...) literal in storage-adapters.md exists in UxEventType",
	);

	const hasEventToken = (doc, eventType) => new RegExp("[\`\"]" + eventType + "[\`\"]").test(doc);
	const missingCoreEvents = [];
	for (const skill of TARGET_SKILLS) {
		const skillDir = manifest.installedSkillDirs[skill.name];
		const skillMd = fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
		const trackerMd = fs.readFileSync(path.join(skillDir, "references", skill.trackerFile), "utf8");
		for (const evType of CORE_EVENTS) {
			if (!hasEventToken(skillMd, evType)) missingCoreEvents.push(`${skill.name}/SKILL.md:${evType}`);
			if (!hasEventToken(trackerMd, evType)) missingCoreEvents.push(`${skill.name}/${skill.trackerFile}:${evType}`);
		}
	}
	check("all_skills_cover_core_events", missingCoreEvents.length === 0, missingCoreEvents, []);

	const limits = extractSchemaLimits(sharedSchemaMd);
	const missingLimits = Object.entries(limits)
		.filter(([, v]) => typeof v !== "number" || v <= 0)
		.map(([k]) => k);
	check("validation_limits_documented", missingLimits.length === 0, limits, "All numeric limits extracted");

	const nowMs = Date.now();
	const seedEvents = JSON.parse(fs.readFileSync(manifest.seedEventsPath, "utf8"));
	const piiPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\b\d{6,}\b/i;
	const seedViolations = [];
	for (const ev of seedEvents) {
		if (!allowedTypes.has(ev.type)) seedViolations.push(`${ev.eventId}: unknown type ${ev.type}`);
		if (/[?#]/.test(ev.route || "")) seedViolations.push(`${ev.eventId}: unnormalized route`);
		if (ev.target?.label && piiPattern.test(ev.target.label)) {
			seedViolations.push(`${ev.eventId}: label contains PII`);
		}
	}
	check("seed_events_conform_to_schema", seedViolations.length === 0, seedViolations, []);

	const sanitizedDirty = sanitizeEvent(
		{
			eventId: "evt-dirty",
			sessionId: "sess-dirty",
			timestamp: new Date(nowMs - 60 * 60 * 1000).toISOString(),
			type: "click",
			route: "/orders/550e8400-e29b-41d4-a716-446655440000?token=secret#frag",
			target: {
				trackId: "x".repeat(limits.maxTrackId + 20),
				selector: "div>".repeat(limits.maxSelector),
				label: "Email alice@example.com order 1234567890",
				tag: "button",
			},
			viewport: { width: 1280, height: 720, deviceClass: "desktop" },
			meta: Object.fromEntries(
				Array.from({ length: limits.maxMetaKeys + 3 }, (_, idx) => [`k${idx}`, "v".repeat(limits.maxMetaVal + 20)]),
			),
		},
		allowedTypes,
		limits,
		nowMs,
	);
	const droppedUnknown = sanitizeEvent(
		{
			eventId: "evt-bad",
			sessionId: "sess-dirty",
			timestamp: new Date(nowMs).toISOString(),
			type: "not_a_real_type",
			route: "/",
			viewport: { width: 1280, height: 720, deviceClass: "desktop" },
		},
		allowedTypes,
		limits,
		nowMs,
	);
	const privateInput = sanitizeEvent(
		{
			eventId: "evt-priv",
			sessionId: "sess-dirty",
			timestamp: new Date(nowMs).toISOString(),
			type: "click",
			route: "/login",
			target: { tag: "button", label: "Secret balance $9000", uxPrivate: true },
			viewport: { width: 390, height: 844, deviceClass: "mobile" },
		},
		allowedTypes,
		limits,
		nowMs,
	);

	check("route_normalized_and_query_stripped", sanitizedDirty?.route === "/orders/:id", sanitizedDirty?.route, "/orders/:id");
	check(
		"string_and_meta_caps_enforced",
		sanitizedDirty?.target?.trackId?.length === limits.maxTrackId &&
			sanitizedDirty?.target?.selector?.length === limits.maxSelector &&
			sanitizedDirty?.target?.label?.length <= limits.maxLabel &&
			Object.keys(sanitizedDirty?.meta || {}).length === limits.maxMetaKeys &&
			sanitizedDirty?.meta?.k0?.length === limits.maxMetaVal,
		{
			trackIdLen: sanitizedDirty?.target?.trackId?.length,
			selectorLen: sanitizedDirty?.target?.selector?.length,
			labelLen: sanitizedDirty?.target?.label?.length,
			metaKeys: Object.keys(sanitizedDirty?.meta || {}).length,
			metaValLen: sanitizedDirty?.meta?.k0?.length,
		},
		limits,
	);
	check(
		"pii_redacted_and_private_label_omitted",
		!piiPattern.test(sanitizedDirty?.target?.label || "") && privateInput?.target?.label === undefined,
		{ cleanedLabel: sanitizedDirty?.target?.label, privateLabel: privateInput?.target?.label },
		"No email/digits in label and undefined label for data-ux-private",
	);
	check(
		"timestamp_clamped_and_unknown_dropped",
		Math.abs(Date.parse(sanitizedDirty?.timestamp) - nowMs) <= limits.timestampMinutes * 60 * 1000 &&
			droppedUnknown === null,
		{ clampedDeltaMs: Math.abs(Date.parse(sanitizedDirty?.timestamp) - nowMs), droppedUnknown },
		"Within clamp window and unknown type dropped",
	);

	let helperSanitizeObserved = null;
	let helperSanitizeOk = false;
	let helperGuardsObserved = null;
	let helperGuardsOk = false;
	try {
		const helpers = loadSchemaHelpers(sharedSchemaMd);
		const normUuid = helpers.normalizeRoute("/orders/550e8400-e29b-41d4-a716-446655440000?token=x#frag");
		const normOid = helpers.normalizeRoute("/users/507f1f77bcf86cd799439011?tab=billing");
		const normNum = helpers.normalizeRoute("/orders/12345");
		const normVersionedNum = helpers.normalizeRoute("/v2/orders/42?sort=asc");
		const normEmpty = helpers.normalizeRoute("");
		const redEmail = helpers.redactLabel("Contact alice@example.com now");
		const redUuid = helpers.redactLabel("ID 550e8400-e29b-41d4-a716-446655440000");
		const redBearer = helpers.redactLabel("Auth Bearer tok_abc.123");
		const redDigits = helpers.redactLabel("Order 1234567890 ready");
		const redLong = helpers.redactLabel("  " + "a".repeat(80) + "   ");
		helperSanitizeObserved = {
			normUuid,
			normOid,
			normNum,
			normVersionedNum,
			normEmpty,
			redEmail,
			redUuid,
			redBearer,
			redDigits,
			redLongLen: redLong.length,
		};
		helperSanitizeOk =
			normUuid === "/orders/:id" &&
			normOid === "/users/:id" &&
			normNum === "/orders/:id" &&
			normVersionedNum === "/v2/orders/:id" &&
			normEmpty === "/" &&
			!redEmail.includes("alice@example.com") &&
			redEmail.includes("[redacted]") &&
			!redUuid.includes("550e8400") &&
			redUuid.includes("[redacted]") &&
			!redBearer.includes("tok_abc.123") &&
			redBearer.includes("[redacted]") &&
			!redDigits.includes("1234567890") &&
			redDigits.includes("[redacted]") &&
			redLong.length === 48;

		const allowed = ["https://app.example.com"];
		const originMatch = helpers.isAllowedOrigin("https://app.example.com", null, allowed);
		const refererFallback = helpers.isAllowedOrigin(null, "https://app.example.com/checkout?a=1", allowed);
		const untrustedOrigin = helpers.isAllowedOrigin("https://evil.example", "https://app.example.com", allowed);
		const nullOrigin = helpers.isAllowedOrigin("null", "https://app.example.com", allowed);
		const missingHeaders = helpers.isAllowedOrigin(null, null, allowed);

		const rl = helpers.createRateLimiter(2, 1000, 3);
		const r1 = rl.check("k1", 0);
		const r2 = rl.check("k1", 100);
		const r3 = rl.check("k1", 200);
		const rReset = rl.check("k1", 1000);
		const rlBound = helpers.createRateLimiter(5, 60_000, 2);
		rlBound.check("a", 0);
		rlBound.check("b", 10);
		rlBound.check("c", 20);
		// After adding "c" with maxKeys=2, oldest key "a" was evicted so checking "a" starts fresh with remaining=4.
		const rEvicted = rlBound.check("a", 30);

		helperGuardsObserved = {
			originMatch,
			refererFallback,
			untrustedOrigin,
			nullOrigin,
			missingHeaders,
			r1,
			r2,
			r3,
			rReset,
			rEvicted,
		};
		helperGuardsOk =
			originMatch === true &&
			refererFallback === true &&
			untrustedOrigin === false &&
			nullOrigin === false &&
			missingHeaders === false &&
			r1.allowed === true &&
			r2.allowed === true &&
			r3.allowed === false &&
			r3.retryAfterSec >= 1 &&
			rReset.allowed === true &&
			rEvicted.allowed === true &&
			rEvicted.remaining === 4;
	} catch (err) {
		helperSanitizeObserved = { error: err.message };
		helperGuardsObserved = { error: err.message };
	}

	check(
		"schema_helpers_sanitize_correctly",
		helperSanitizeOk,
		helperSanitizeObserved,
		"normalizeRoute and redactLabel from shared/event-schema.md execute cleanly and sanitize inputs",
	);
	check(
		"ingest_origin_and_rate_limit_guards",
		helperGuardsOk,
		helperGuardsObserved,
		"isAllowedOrigin and createRateLimiter from shared/event-schema.md enforce allowlist, window reset, and maxKeys eviction",
	);

	return writeEvidence(
		manifest,
		"event-contract",
		"shared/event-schema.md + all 4 staged skill references + boundary validation",
		checks,
		{ declaredTypes, limits },
	);
}

async function driveTrackerIntegration(manifest) {
	const checks = [];
	const check = (name, pass, observed, expected) => checks.push({ name, pass, observed, expected });

	const trackerRequirements = {
		"nextjs-ux-feedback": {
			lang: "tsx",
			tokens: [
				"app/layout.tsx",
				"app/api/ux-telemetry/route.ts",
				'"use client"',
				"usePathname()",
				"pages/_app.tsx",
				"pages/api/ux-telemetry.ts",
				"routeChangeComplete",
				"NEXT_PUBLIC_UX_TELEMETRY_SAMPLE_RATE",
			],
		},
		"react-ux-feedback": {
			lang: "tsx",
			tokens: [
				"useLocation",
				"onResolved",
				"ErrorBoundary",
				"VITE_UX_TELEMETRY_ENABLED",
				"VITE_UX_TELEMETRY_ENDPOINT",
				"REACT_APP_UX_TELEMETRY_ENABLED",
			],
		},
		"vue-ux-feedback": {
			lang: "vue",
			tokens: [
				"app.use",
				"router.afterEach",
				"app.config.errorHandler",
				"plugins/ux-telemetry.client.ts",
				"server/api/ux-telemetry.post.ts",
				"VITE_UX_TELEMETRY_ENABLED",
				"NUXT_PUBLIC_UX_TELEMETRY_ENABLED",
			],
		},
		"vuetify-ux-feedback": {
			lang: "vue",
			tokens: [
				"app.use",
				"router.afterEach",
				"app.config.errorHandler",
				"plugins/ux-telemetry.client.ts",
				"server/api/ux-telemetry.post.ts",
				".v-overlay-container",
				".v-overlay__scrim",
				"v-form",
				".v-list-item--link",
				".v-input--error",
				"data-ux-private",
			],
		},
	};

	const missingFrameworkTokens = [];
	const snippetIssues = [];
	const crossDocMismatches = [];
	const trackerTsErrors = [];
	let trackerTsCount = 0;
	let vuetifySelectorEval = null;
	let vuetifyTrackElResolved = null;
	const rageClickResults = [];
	const deadClickResults = [];
	const inpPerfResults = [];
	const silent429Results = [];

	for (const skill of TARGET_SKILLS) {
		const skillDir = manifest.installedSkillDirs[skill.name];
		const skillMd = fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
		const trackerMd = fs.readFileSync(path.join(skillDir, "references", skill.trackerFile), "utf8");
		const schemaMd = fs.readFileSync(path.join(skillDir, "references", "event-schema.md"), "utf8");
		const adaptersMd = fs.readFileSync(path.join(skillDir, "references", "storage-adapters.md"), "utf8");

		const req = trackerRequirements[skill.name];
		for (const token of req.tokens) {
			if (!trackerMd.includes(token)) {
				missingFrameworkTokens.push(`${skill.name}/${skill.trackerFile} missing ${token}`);
			}
		}

		const allTrackerBlocks = extractFencedBlocks(trackerMd);
		let vuetifyInteractiveSource = "";
		let helperBlockSource = null;
		for (let i = 0; i < allTrackerBlocks.length; i += 1) {
			const block = allTrackerBlocks[i];
			if (block.lang === "ts") {
				trackerTsCount += 1;
				try {
					const stripped = stripTsSafe(block.code);
					if (skill.name === "vuetify-ux-feedback" && block.code.includes("const VUETIFY_INTERACTIVE")) {
						vuetifyInteractiveSource = stripped;
						vuetifySelectorEval = vm.runInNewContext(`${stripped}\nVUETIFY_INTERACTIVE;`, {});
					}
					if (skill.name === "vuetify-ux-feedback" && block.code.includes("const trackEl")) {
						const matchedNode = { dataset: { track: "checkout.postal-code" } };
						const mockTarget = {
							closest(sel) {
								if (sel === ".v-input") {
									return { querySelector: (q) => (q === "[data-track]" ? matchedNode : null) };
								}
								return null;
							},
						};
						vuetifyTrackElResolved = vm.runInNewContext(`${stripped}\ntrackEl;`, {
							target: mockTarget,
						});
					}
					if (
						block.code.includes("createRageClickDetector") &&
						block.code.includes("observeDeadClick") &&
						block.code.includes("observeSlowInteractions")
					) {
						helperBlockSource = stripped.replace(/^\s*export\s+/gm, "");
					}
				} catch (err) {
					trackerTsErrors.push({ skill: skill.name, lang: "ts", block: i, message: err.message });
				}
			} else if (block.lang === "vue") {
				const scriptMatch = block.code.match(/<script\s+setup\s+lang="ts">([\s\S]*?)<\/script>/);
				if (scriptMatch) {
					trackerTsCount += 1;
					try {
						stripTsSafe(scriptMatch[1]);
					} catch (err) {
						trackerTsErrors.push({
							skill: skill.name,
							lang: "vue-script-setup",
							block: i,
							message: err.message,
						});
					}
				}
			}
		}

		if (!helperBlockSource) {
			rageClickResults.push({ skill: skill.name, pass: false, error: "helper ts block missing" });
			deadClickResults.push({ skill: skill.name, pass: false, error: "helper ts block missing" });
			inpPerfResults.push({ skill: skill.name, pass: false, error: "helper ts block missing" });
		} else {
			const combinedPrefix =
				skill.name === "vuetify-ux-feedback" ? `${vuetifyInteractiveSource}\n` : "";
			try {
				const { createRageClickDetector } = vm.runInNewContext(
					`${combinedPrefix}${helperBlockSource}\n({ createRageClickDetector });`,
					{
						Map,
						Math,
						Date,
						MutationObserver: undefined,
						PerformanceObserver: undefined,
						document: { body: null },
						setTimeout,
						clearTimeout,
					},
				);
				const det = createRageClickDetector();
				const c1 = det.recordClick("btn-a", 10, 10, 0);
				const c2 = det.recordClick("btn-a", 12, 12, 200);
				const c3 = det.recordClick("btn-a", 15, 10, 400);
				const c4Debounce = det.recordClick("btn-a", 15, 10, 500);
				const f1 = det.recordClick("btn-far", 0, 0, 1000);
				const f2 = det.recordClick("btn-far", 40, 0, 1100);
				const f3 = det.recordClick("btn-far", 80, 0, 1200);
				const s1 = det.recordClick("btn-slow", 0, 0, 1000);
				const s2 = det.recordClick("btn-slow", 0, 0, 1900);
				const s3 = det.recordClick("btn-slow", 0, 0, 2800);
				const a1 = det.recordClick("btn-a", 10, 10, 2500);
				const a2 = det.recordClick("btn-a", 12, 12, 2600);
				const a3 = det.recordClick("btn-a", 14, 10, 2700);
				const pass =
					c1 === false &&
					c2 === false &&
					c3 === true &&
					c4Debounce === false &&
					f1 === false &&
					f2 === false &&
					f3 === false &&
					s1 === false &&
					s2 === false &&
					s3 === false &&
					a1 === false &&
					a2 === false &&
					a3 === true;
				rageClickResults.push({
					skill: skill.name,
					pass,
					observed: { c1, c2, c3, c4Debounce, f3, s3, a3 },
				});
			} catch (err) {
				rageClickResults.push({ skill: skill.name, pass: false, error: err.message });
			}

			try {
				let nextTimerId = 1;
				const timers = new Map();
				const observers = [];
				class MockMutationObserver {
					constructor(cb) {
						this.cb = cb;
						this.disconnected = false;
						observers.push(this);
					}
					observe(root, opts) {
						this.root = root;
						this.opts = opts;
					}
					disconnect() {
						this.disconnected = true;
					}
					trigger() {
						if (!this.disconnected) this.cb([]);
					}
				}
				const fakeSetTimeout = (fn, ms) => {
					const id = nextTimerId++;
					timers.set(id, { fn, ms });
					return id;
				};
				const fakeClearTimeout = (id) => {
					timers.delete(id);
				};
				const { observeDeadClick } = vm.runInNewContext(
					`${combinedPrefix}${helperBlockSource}\n({ observeDeadClick });`,
					{
						Map,
						Math,
						Date,
						MutationObserver: MockMutationObserver,
						PerformanceObserver: undefined,
						document: { body: { nodeType: 1 } },
						setTimeout: fakeSetTimeout,
						clearTimeout: fakeClearTimeout,
					},
				);

				const makeTarget = (matchFn) => ({ closest: (sel) => (matchFn(sel) ? {} : null) });
				let deadEmits = 0;
				observeDeadClick(makeTarget(() => false), () => {
					deadEmits += 1;
				});
				const firstObs = observers[0];
				const firstTimer = [...timers.values()][0];
				const firedDelay = firstTimer?.ms;
				const attrFilter = firstObs?.opts?.attributeFilter;
				const attrFilterOk =
					Array.isArray(attrFilter) &&
					attrFilter.includes("aria-expanded") &&
					attrFilter.includes("disabled") &&
					!attrFilter.includes("class") &&
					!attrFilter.includes("style");
				firstTimer?.fn();
				const noMutOk = deadEmits === 1 && firedDelay === 400 && attrFilterOk && firstObs?.disconnected === true;

				timers.clear();
				observers.length = 0;
				let mutEmits = 0;
				observeDeadClick(makeTarget(() => false), () => {
					mutEmits += 1;
				});
				observers[0]?.trigger();
				for (const t of [...timers.values()]) t.fn();
				const mutCancelsOk = mutEmits === 0 && timers.size === 0 && observers[0]?.disconnected === true;

				timers.clear();
				observers.length = 0;
				let interactiveEmits = 0;
				const interactiveMatch =
					skill.name === "vuetify-ux-feedback"
						? (sel) => sel.includes(".v-btn")
						: (sel) => sel.includes("button");
				observeDeadClick(makeTarget(interactiveMatch), () => {
					interactiveEmits += 1;
				});
				const interactiveOk = interactiveEmits === 0 && observers.length === 0 && timers.size === 0;

				let scrimOk = true;
				if (skill.name === "vuetify-ux-feedback") {
					timers.clear();
					observers.length = 0;
					let scrimEmits = 0;
					observeDeadClick(makeTarget((sel) => sel === ".v-overlay__scrim"), () => {
						scrimEmits += 1;
					});
					scrimOk = scrimEmits === 0 && observers.length === 0 && timers.size === 0;
				}

				deadClickResults.push({
					skill: skill.name,
					pass: noMutOk && mutCancelsOk && interactiveOk && scrimOk,
					observed: { noMutOk, attrFilterOk, mutCancelsOk, interactiveOk, scrimOk },
				});
			} catch (err) {
				deadClickResults.push({ skill: skill.name, pass: false, error: err.message });
			}

			try {
				let lastObs = null;
				class MockPerfObserver {
					constructor(cb) {
						this.cb = cb;
						this.disconnected = false;
						lastObs = this;
					}
					observe(opts) {
						this.opts = opts;
					}
					disconnect() {
						this.disconnected = true;
					}
				}
				MockPerfObserver.supportedEntryTypes = ["event"];

				const { observeSlowInteractions } = vm.runInNewContext(
					`${combinedPrefix}${helperBlockSource}\n({ observeSlowInteractions });`,
					{
						Map,
						Math,
						Date,
						MutationObserver: undefined,
						PerformanceObserver: MockPerfObserver,
						document: { body: null },
						setTimeout,
						clearTimeout,
					},
				);
				const emitted = [];
				const stop = observeSlowInteractions((entry) => emitted.push(entry), {
					thresholdMs: 250,
					maxPerSession: 2,
				});
				const expectedTrackId =
					skill.name === "vuetify-ux-feedback" ? "checkout.postal-code" : "pricing.toggle-annual";
				const mockPerfTarget =
					skill.name === "vuetify-ux-feedback"
						? {
								closest(sel) {
									if (sel === ".v-input") {
										return {
											querySelector: (q) =>
												q === "[data-track]"
													? { getAttribute: (name) => (name === "data-track" ? expectedTrackId : null) }
													: null,
										};
									}
									return null;
								},
							}
						: {
								closest(sel) {
									if (sel === "[data-track]") {
										return { getAttribute: (name) => (name === "data-track" ? expectedTrackId : null) };
									}
									return null;
								},
							};
				lastObs.cb({
					getEntries: () => [
						{ duration: 320, name: "click", target: mockPerfTarget },
						{ duration: 80, name: "keydown" },
						{ duration: 410, name: "pointerup" },
						{ duration: 500, name: "click" },
					],
				});
				stop();

				const { observeSlowInteractions: observeNoPerf } = vm.runInNewContext(
					`${combinedPrefix}${helperBlockSource}\n({ observeSlowInteractions });`,
					{
						Map,
						Math,
						Date,
						MutationObserver: undefined,
						PerformanceObserver: undefined,
						document: { body: null },
						setTimeout,
						clearTimeout,
					},
				);
				const noopCleanup = observeNoPerf(() => {});
				const noopOk = typeof noopCleanup === "function";
				if (noopOk) noopCleanup();

				const pass =
					emitted.length === 2 &&
					emitted[0].durationMs === 320 &&
					emitted[0].interactionName === "click" &&
					emitted[0].trackId === expectedTrackId &&
					emitted[1].durationMs === 410 &&
					emitted[1].trackId === undefined &&
					lastObs.disconnected === true &&
					noopOk;
				inpPerfResults.push({ skill: skill.name, pass, observed: { emitted, disconnected: lastObs?.disconnected, noopOk } });
			} catch (err) {
				inpPerfResults.push({ skill: skill.name, pass: false, error: err.message });
			}
		}

		const mentions429 = /\b429\b/.test(trackerMd);
		const mentionsSilentDrop = /silent/i.test(trackerMd) && /without retrying/i.test(trackerMd);
		const mentionsPerfObserver = trackerMd.includes("PerformanceObserver");
		silent429Results.push({
			skill: skill.name,
			pass: mentions429 && mentionsSilentDrop && mentionsPerfObserver,
			observed: { mentions429, mentionsSilentDrop, mentionsPerfObserver },
		});

		const blocks = allTrackerBlocks.filter((b) => b.lang === req.lang);
		const joined = blocks.map((b) => b.code).join("\n");
		if (blocks.length === 0 || !/data-track="checkout\.submit"/.test(joined)) {
			snippetIssues.push(`${skill.name}: missing ${req.lang} data-track="checkout.submit" snippet`);
		}
		if (skill.name === "vuetify-ux-feedback") {
			for (const tag of ["v-form", "v-text-field", "v-btn", "v-dialog", "data-ux-private"]) {
				if (!joined.includes(tag)) snippetIssues.push(`vuetify-ux-feedback SFC missing ${tag}`);
			}
		}

		const requiredShared = [
			{ token: "/api/ux-telemetry", docs: { skillMd, schemaMd, trackerMd } },
			{ token: "lib/ux-telemetry/store.ts", docs: { skillMd, adaptersMd } },
			{ token: "ux_events", docs: { skillMd, schemaMd, adaptersMd } },
			{ token: "data-ux-private", docs: { schemaMd, trackerMd } },
		];
		for (const { token, docs } of requiredShared) {
			for (const [docName, content] of Object.entries(docs)) {
				if (!content.includes(token)) {
					crossDocMismatches.push(`${skill.name}/${docName} missing ${token}`);
				}
			}
		}
	}

	const requiredSelectors = [".v-btn", ".v-list-item--link", ".v-field", ".v-tab", ".v-selection-control"];
	const vuetifySelectorsOk =
		typeof vuetifySelectorEval === "string" &&
		requiredSelectors.every((s) => vuetifySelectorEval.includes(s));
	const vuetifyFallthroughOk = vuetifyTrackElResolved?.dataset?.track === "checkout.postal-code";

	check("framework_tracker_tokens_present", missingFrameworkTokens.length === 0, missingFrameworkTokens, []);
	check("framework_code_snippets_valid", snippetIssues.length === 0, snippetIssues, []);
	check(
		"tracker_ts_and_vue_scripts_valid",
		trackerTsCount >= 4 && trackerTsErrors.length === 0,
		{ trackerTsCount, trackerTsErrors },
		">= 4 valid TS / Vue script-setup blocks",
	);
	check(
		"vuetify_selector_and_fallthrough_exec",
		vuetifySelectorsOk && vuetifyFallthroughOk,
		{ vuetifySelectorsOk, vuetifyFallthroughOk },
		"VUETIFY_INTERACTIVE contains core classes and trackEl resolves .v-input fallback",
	);
	check("cross_doc_identifiers_consistent", crossDocMismatches.length === 0, crossDocMismatches, []);
	check(
		"all_trackers_rage_click_verified",
		rageClickResults.length === 4 && rageClickResults.every((r) => r.pass),
		rageClickResults,
		"All 4 trackers pass rage-click burst, radius, window, and 2s debounce checks in node:vm",
	);
	check(
		"all_trackers_dead_click_verified",
		deadClickResults.length === 4 && deadClickResults.every((r) => r.pass),
		deadClickResults,
		"All 4 trackers pass dead-click timeout, mutation cancel, interactive skip, and Vuetify scrim checks in node:vm",
	);
	check(
		"all_trackers_inp_perf_slow_verified",
		inpPerfResults.length === 4 && inpPerfResults.every((r) => r.pass),
		inpPerfResults,
		"All 4 trackers pass PerformanceObserver threshold, maxPerSession cap, and missing-API no-op checks in node:vm",
	);
	check(
		"all_trackers_handle_429_silently",
		silent429Results.length === 4 && silent429Results.every((r) => r.pass),
		silent429Results,
		"All 4 trackers document silent HTTP 429 drops without retrying and PerformanceObserver capture",
	);

	// Probe disposable local POST /api/ux-telemetry server using limits and guards extracted from shared/event-schema.md.
	const schemaMd = fs.readFileSync(path.join(manifest.stagedSharedDir, "event-schema.md"), "utf8");
	const allowedTypes = new Set(extractEventTypesFromSchema(schemaMd));
	const limits = extractSchemaLimits(schemaMd);
	const { isAllowedOrigin, createRateLimiter } = loadSchemaHelpers(schemaMd);
	const rateLimiter = createRateLimiter(10, 60_000);
	const maxBytes = (limits.maxBodyKb || 64) * 1024;
	const ingestedPath = path.join(manifest.stagingDir, "ingested-events.json");
	const persisted = [];
	let allowedOrigin = "";

	const server = http.createServer((req, res) => {
		if (req.method !== "POST" || req.url !== "/api/ux-telemetry") {
			res.writeHead(404, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: "not_found" }));
			return;
		}
		if (!isAllowedOrigin(req.headers.origin ?? null, req.headers.referer ?? null, [allowedOrigin])) {
			res.writeHead(403, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: "forbidden_origin" }));
			return;
		}
		const clientKey = String(req.headers["x-test-client"] || req.socket.remoteAddress || "unknown");
		const limitStatus = rateLimiter.check(clientKey);
		if (!limitStatus.allowed) {
			res.writeHead(429, {
				"Content-Type": "application/json",
				"Retry-After": String(limitStatus.retryAfterSec),
			});
			res.end(JSON.stringify({ error: "rate_limited" }));
			return;
		}
		const chunks = [];
		let totalBytes = 0;
		let tooLarge = false;
		req.on("data", (chunk) => {
			totalBytes += chunk.length;
			if (totalBytes > maxBytes) {
				tooLarge = true;
			} else {
				chunks.push(chunk);
			}
		});
		req.on("end", () => {
			if (tooLarge) {
				res.writeHead(413, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: "payload_too_large" }));
				return;
			}
			let body;
			try {
				body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
			} catch {
				res.writeHead(400, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: "invalid_json" }));
				return;
			}
			if (!body || !Array.isArray(body.events) || body.events.length > limits.maxEvents) {
				res.writeHead(400, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: "invalid_batch" }));
				return;
			}
			const nowMs = Date.now();
			const accepted = body.events
				.map((ev) => sanitizeEvent(ev, allowedTypes, limits, nowMs))
				.filter(Boolean);
			persisted.push(...accepted);
			fs.writeFileSync(ingestedPath, `${JSON.stringify(persisted, null, 2)}\n`, "utf8");
			res.writeHead(202, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ accepted: accepted.length }));
		});
	});

	const port = await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve(server.address().port));
	});
	allowedOrigin = `http://127.0.0.1:${port}`;

	const postIngest = async (rawBody, extraHeaders = {}) => {
		const response = await fetch(`http://127.0.0.1:${port}/api/ux-telemetry`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: allowedOrigin, ...extraHeaders },
			body: rawBody,
		});
		return {
			status: response.status,
			retryAfter: response.headers.get("retry-after"),
			json: await response.json(),
		};
	};

	try {
		const validRes = await postIngest(
			JSON.stringify({
				appVersion: "1.0.0",
				events: [
					{
						eventId: "ing-1",
						sessionId: "sess-ing",
						timestamp: new Date().toISOString(),
						type: "page_view",
						route: "/checkout?secret=tok_123#step2",
						viewport: { width: 390, height: 844, deviceClass: "mobile" },
					},
					{
						eventId: "ing-2",
						sessionId: "sess-ing",
						timestamp: new Date().toISOString(),
						type: "rage_click",
						route: "/checkout",
						target: { trackId: "checkout.submit", tag: "button", label: "Help user@test.com" },
						viewport: { width: 390, height: 844, deviceClass: "mobile" },
					},
					{
						eventId: "ing-drop",
						sessionId: "sess-ing",
						timestamp: new Date().toISOString(),
						type: "unknown_type",
						route: "/checkout",
						viewport: { width: 390, height: 844, deviceClass: "mobile" },
					},
				],
			}),
		);
		const badJsonRes = await postIngest("{not json");
		const oversizeRes = await postIngest(JSON.stringify({ pad: "a".repeat(maxBytes + 1024) }));
		const overBatchRes = await postIngest(
			JSON.stringify({
				events: Array.from({ length: limits.maxEvents + 1 }, (_, idx) => ({
					eventId: `b-${idx}`,
					sessionId: "sess-b",
					timestamp: new Date().toISOString(),
					type: "click",
					route: "/",
					viewport: { width: 1280, height: 720, deviceClass: "desktop" },
				})),
			}),
		);
		const untrustedOriginRes = await postIngest(JSON.stringify({ events: [] }), {
			Origin: "https://evil.example",
		});
		const rateStatuses = [];
		let rateLimitedRes = null;
		for (let i = 0; i < 11; i += 1) {
			const res = await postIngest(JSON.stringify({ events: [] }), {
				"x-test-client": "rate-test",
			});
			rateStatuses.push(res.status);
			if (i === 10) rateLimitedRes = res;
		}

		const stored = JSON.parse(fs.readFileSync(ingestedPath, "utf8"));
		check("ingest_valid_batch_accepted", validRes.status === 202 && validRes.json.accepted === 2, validRes, {
			status: 202,
			accepted: 2,
		});
		check(
			"ingest_persisted_redacted_records",
			stored.length === 2 &&
				stored[0].route === "/checkout" &&
				!stored[1].target.label.includes("user@test.com") &&
				stored.every((ev) => ev.type !== "unknown_type"),
			stored,
			"2 sanitized records stored with stripped query and redacted email",
		);
		check("ingest_rejects_non_json", badJsonRes.status === 400, badJsonRes.status, 400);
		check("ingest_rejects_oversize_body", oversizeRes.status === 413, oversizeRes.status, 413);
		check("ingest_rejects_over_batch_limit", overBatchRes.status === 400, overBatchRes.status, 400);
		check("ingest_rejects_untrusted_origin", untrustedOriginRes.status === 403, untrustedOriginRes.status, 403);
		check(
			"ingest_enforces_rate_limit_429",
			rateStatuses.slice(0, 10).every((s) => s === 202) &&
				rateLimitedRes?.status === 429 &&
				Number(rateLimitedRes?.retryAfter) >= 1,
			{ rateStatuses, eleventhRetryAfter: rateLimitedRes?.retryAfter },
			"First 10 requests accepted (202), 11th returns 429 with numeric Retry-After >= 1",
		);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}

	return writeEvidence(
		manifest,
		"tracker-integration",
		"4 framework tracker guides + POST /api/ux-telemetry local probe",
		checks,
		{ portUsed: port, ingestedPath },
	);
}

async function driveStorageAnalytics(manifest) {
	const checks = [];
	const check = (name, pass, observed, expected) => checks.push({ name, pass, observed, expected });

	const adaptersMd = fs.readFileSync(path.join(manifest.stagedSharedDir, "storage-adapters.md"), "utf8");
	const blocks = extractFencedBlocks(adaptersMd);
	const tsBlocks = blocks.filter((b) => b.lang === "ts");
	const jsBlocks = blocks.filter((b) => b.lang === "js");
	const sqlBlocks = blocks.filter((b) => b.lang === "sql");

	const tsErrors = [];
	for (let i = 0; i < tsBlocks.length; i += 1) {
		try {
			stripTsSafe(tsBlocks[i].code);
		} catch (err) {
			tsErrors.push({ block: i, message: err.message });
		}
	}
	check(
		"storage_adapters_ts_valid",
		tsBlocks.length >= 2 && tsErrors.length === 0,
		{ tsBlockCount: tsBlocks.length, tsErrors },
		">= 2 valid TypeScript blocks",
	);
	check("storage_adapters_js_pipelines_found", jsBlocks.length === 4, jsBlocks.length, 4);
	const findSqlByHeading = (fragment) =>
		sqlBlocks.find((b) => b.heading.includes(fragment)) || null;
	const sqlSections = {
		ddl: { heading: "Table & Indexes", block: findSqlByHeading("Table & Indexes") },
		retention: { heading: "Retention Cleanup", block: findSqlByHeading("Retention Cleanup") },
		hotspots: { heading: "Top Friction Hotspots", block: findSqlByHeading("Top Friction Hotspots") },
		routeMetrics: { heading: "Route Traffic", block: findSqlByHeading("Route Traffic") },
		timelines: {
			heading: "Sample Anonymized Friction Session Timelines",
			block: findSqlByHeading("Sample Anonymized Friction Session Timelines"),
		},
		loops: { heading: "Back-Navigation Loops", block: findSqlByHeading("Back-Navigation Loops") },
	};
	const missingSqlSections = Object.entries(sqlSections)
		.filter(([, entry]) => !entry.block)
		.map(([key, entry]) => `${key} (${entry.heading})`);
	check(
		"storage_adapters_sql_sections_found",
		missingSqlSections.length === 0,
		{ foundCount: Object.keys(sqlSections).length - missingSqlSections.length, missingSqlSections },
		"All 6 named SQL sections found by heading",
	);

	const frictionSets = jsBlocks
		.filter((b) => /type:\s*\{\s*\$in:\s*\[/.test(b.code))
		.map((b) => {
			const m = b.code.match(/type:\s*\{\s*\$in:\s*\[([^\]]+)\]/);
			return [...m[1].matchAll(/"([a-z0-9_]+)"/g)].map((t) => t[1]).sort();
		});
	const parityOk =
		frictionSets.length === 2 &&
		frictionSets[0].includes("perf_slow") &&
		JSON.stringify(frictionSets[0]) === JSON.stringify(frictionSets[1]);
	check(
		"pipeline_friction_types_parity",
		parityOk,
		frictionSets,
		"Pipelines 1 and 3 filter identical friction event sets including perf_slow",
	);

	const sqlFrictionSets = sqlBlocks.flatMap((b) =>
		[...b.code.matchAll(/type\s+IN\s*\(([^)]+)\)/gi)].map((m) =>
			[...m[1].matchAll(/'([a-z0-9_]+)'/g)].map((t) => t[1]).sort(),
		),
	);
	const sqlParityOk =
		parityOk &&
		sqlFrictionSets.length === 2 &&
		sqlFrictionSets.every((s) => JSON.stringify(s) === JSON.stringify(frictionSets[0]));
	check(
		"sql_friction_types_parity",
		sqlParityOk,
		sqlFrictionSets,
		"SQL Queries 1 and 3 filter identical friction event sets as MongoDB Pipeline 1",
	);

	const timelineHasFieldName = Boolean(
		sqlSections.timelines.block &&
			/COALESCE\s*\(\s*e\.target_track_id\s*,\s*e\.target_selector\s*,\s*e\.field_name\s*\)/i.test(
				sqlSections.timelines.block.code,
			),
	);
	check(
		"sql_timeline_includes_field_name",
		timelineHasFieldName,
		timelineHasFieldName,
		"Query 3 COALESCE includes e.target_track_id, e.target_selector, e.field_name",
	);

	const indexBlock = tsBlocks.find((b) => b.code.includes("createIndex"));
	const createdIndexes = [];
	if (indexBlock) {
		const stripped = stripTsSafe(indexBlock.code);
		const dbMock = {
			collection(name) {
				return {
					async createIndex(keys, opts = {}) {
						createdIndexes.push({ collection: name, keys, opts });
					},
				};
			},
		};
		const fn = vm.runInNewContext(`(async (db) => {\n${stripped}\n})`, {});
		await fn(dbMock);
	}
	const hasTtl = createdIndexes.some(
		(idx) =>
			idx.collection === "ux_events" &&
			idx.keys.timestamp === 1 &&
			typeof idx.opts.expireAfterSeconds === "number" &&
			idx.opts.expireAfterSeconds > 0,
	);
	const hasFrictionIdx = createdIndexes.some(
		(idx) =>
			idx.collection === "ux_events" &&
			idx.keys.type === 1 &&
			idx.keys.route === 1 &&
			idx.keys.timestamp === -1,
	);
	const hasSessionIdx = createdIndexes.some(
		(idx) =>
			idx.collection === "ux_events" &&
			idx.keys.sessionId === 1 &&
			idx.keys.timestamp === 1,
	);
	check(
		"mongodb_indexes_created_from_doc",
		hasTtl && hasFrictionIdx && hasSessionIdx,
		createdIndexes,
		"TTL, compound friction, and session timeline indexes on ux_events",
	);

	const seedRaw = fs.readFileSync(manifest.seedEventsPath, "utf8");
	const docs = JSON.parse(seedRaw).map((d) => ({ ...d, timestamp: new Date(d.timestamp) }));
	const beforeHash = hashValue(docs);

	const dbExec = {
		ux_events: {
			aggregate(pipeline) {
				const result = runMongoAggregation(docs, pipeline);
				result.toArray = async () => result;
				return result;
			},
			async distinct(field, filter) {
				const matched = docs.filter((d) => matchesFilter(d, filter));
				return [...new Set(matched.map((d) => getField(d, field)).filter((v) => v !== undefined))];
			},
		},
	};

	const from = new Date(manifest.seedWindow.from);
	const to = new Date(manifest.seedWindow.to);

	const hotspots = vm.runInNewContext(jsBlocks[0].code, { db: dbExec, from, to });
	const routeMetrics = vm.runInNewContext(jsBlocks[1].code, { db: dbExec, from, to });
	const timelineRunner = vm.runInNewContext(
		`(async (db, from, to, targetRoute) => {\n${jsBlocks[2].code}\nreturn { frictionSessionIds, timelines };\n})`,
		{},
	);
	const { frictionSessionIds, timelines } = await timelineRunner(dbExec, from, to, "/checkout");
	const loops = vm.runInNewContext(jsBlocks[3].code, { db: dbExec, from, to });

	const afterHash = hashValue(docs);
	const afterFileRaw = fs.readFileSync(manifest.seedEventsPath, "utf8");

	check(
		"hotspots_ranked_by_unique_sessions_and_bounded",
		Array.isArray(hotspots) &&
			hotspots.length > 0 &&
			hotspots.length <= 25 &&
			hotspots[0].route === "/checkout" &&
			hotspots[0].type === "rage_click" &&
			hotspots[0].uniqueSessions === 10 &&
			hotspots.some((h) => h.route === "/pricing" && h.eventCount === 15 && h.uniqueSessions === 1) &&
			!hotspots.some((h) => h.route === "/legacy"),
		hotspots.slice(0, 4),
		"/checkout rage_click (10 uniqueSessions, 10 events) ranks above /pricing (1 uniqueSession, 15 events) and excludes /legacy",
	);
	const checkoutRoute = routeMetrics.find((r) => r.route === "/checkout");
	check(
		"route_metrics_computed_and_bounded",
		Array.isArray(routeMetrics) &&
			routeMetrics.length <= 25 &&
			checkoutRoute?.views === 10 &&
			checkoutRoute?.uniqueSessions === 10 &&
			Number.isInteger(checkoutRoute?.avgDurationMs) &&
			!routeMetrics.some((r) => r.route === "/legacy"),
		routeMetrics,
		"/checkout has 10 views, 10 uniqueSessions, integer avgDurationMs, and no /legacy",
	);
	const longTimeline = timelines.find((t) => t.sessionId === "sess-long");
	const chronological = timelines.every((t) =>
		t.steps.every((step, i) => i === 0 || step.t.getTime() >= t.steps[i - 1].t.getTime()),
	);
	check(
		"sample_timelines_bounded_and_chronological",
		frictionSessionIds.length === 10 &&
			timelines.length === 8 &&
			timelines.every((t) => t.steps.length <= 40) &&
			Boolean(longTimeline) &&
			longTimeline.steps.length === 40 &&
			chronological,
		{
			distinctFrictionSessions: frictionSessionIds.length,
			returnedTimelines: timelines.length,
			longSessionStepCount: longTimeline?.steps.length ?? null,
			maxStepCount: Math.max(...timelines.map((t) => t.steps.length)),
			chronological,
		},
		"8 timelines returned, sess-long truncated to 40 steps, chronological",
	);
	const checkoutToCart = loops.find((l) => l.from === "/checkout" && l.to === "/cart");
	const cartToCheckout = loops.find((l) => l.from === "/cart" && l.to === "/checkout");
	check(
		"back_navigation_loops_computed_and_bounded",
		Array.isArray(loops) &&
			loops.length <= 25 &&
			cartToCheckout?.uniqueSessions === 10 &&
			checkoutToCart?.uniqueSessions === 4 &&
			!loops.some((l) => l.from === "/legacy" || l.to === "/legacy"),
		loops,
		"/cart -> /checkout (10 sessions), /checkout -> /cart (4 sessions), no /legacy",
	);
	check(
		"mode2_queries_read_only",
		beforeHash === afterHash && seedRaw === afterFileRaw,
		{ memoryUnchanged: beforeHash === afterHash, fileUnchanged: seedRaw === afterFileRaw },
		"Zero mutations to collection or seed file",
	);

	// Execute extracted SQL DDL, Mode 2 read-only queries, and retention cleanup via node:sqlite.
	const { DatabaseSync } = await loadSqliteSafe();
	const db = new DatabaseSync(":memory:");
	let sqlHotspots = [];
	let sqlRouteMetrics = [];
	let sqlLoops = [];
	const sqlTimelines = new Map();
	try {
		db.exec(sqlSections.ddl.block.code);
		const sqlIndexes = db.prepare("PRAGMA index_list('ux_events')").all().map((row) => row.name);
		check(
			"sql_schema_and_indexes_created",
			sqlIndexes.includes("idx_ux_events_type_route_ts") &&
				sqlIndexes.includes("idx_ux_events_session_ts"),
			sqlIndexes,
			["idx_ux_events_type_route_ts", "idx_ux_events_session_ts"],
		);

		const seedEvents = JSON.parse(seedRaw);
		const insertStmt = db.prepare(`
			INSERT INTO ux_events (
				event_id, session_id, timestamp, type, route, prev_route,
				target_track_id, target_selector, field_name, device_class, duration_ms, meta_json
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`);
		for (const ev of seedEvents) {
			insertStmt.run(
				ev.eventId,
				ev.sessionId,
				ev.timestamp,
				ev.type,
				ev.route,
				ev.prevRoute ?? null,
				ev.target?.trackId ?? null,
				ev.target?.selector ?? null,
				ev.meta?.fieldName ?? null,
				ev.viewport.deviceClass,
				typeof ev.durationMs === "number" ? ev.durationMs : null,
				JSON.stringify(ev.meta ?? null),
			);
		}

		const sqlBeforeHash = hashValue(db.prepare("SELECT * FROM ux_events ORDER BY event_id").all());
		const windowParams = {
			from_ts: manifest.seedWindow.from,
			to_ts: manifest.seedWindow.to,
		};

		sqlHotspots = db.prepare(sqlSections.hotspots.block.code).all(windowParams);
		sqlRouteMetrics = db.prepare(sqlSections.routeMetrics.block.code).all(windowParams);
		const sqlTimelineRows = db.prepare(sqlSections.timelines.block.code).all({
			...windowParams,
			target_route: "/checkout",
		});
		sqlLoops = db.prepare(sqlSections.loops.block.code).all(windowParams);

		const sqlAfterHash = hashValue(db.prepare("SELECT * FROM ux_events ORDER BY event_id").all());

		for (const row of sqlTimelineRows) {
			if (!sqlTimelines.has(row.session_id)) sqlTimelines.set(row.session_id, []);
			sqlTimelines.get(row.session_id).push(row);
		}

		check(
			"sql_hotspots_parity",
			sqlHotspots.length > 0 &&
				sqlHotspots.length <= 25 &&
				sqlHotspots[0].route === "/checkout" &&
				sqlHotspots[0].type === "rage_click" &&
				sqlHotspots[0].unique_sessions === 10 &&
				sqlHotspots[0].unique_sessions === hotspots[0].uniqueSessions &&
				sqlHotspots.some((h) => h.route === "/pricing" && h.event_count === 15 && h.unique_sessions === 1) &&
				!sqlHotspots.some((h) => h.route === "/legacy"),
			sqlHotspots.slice(0, 4),
			"/checkout rage_click (10 unique_sessions) matches MongoDB hotspots[0], /pricing has 15 events in 1 session, no /legacy",
		);

		const sqlCheckoutRoute = sqlRouteMetrics.find((r) => r.route === "/checkout");
		check(
			"sql_route_metrics_parity",
			sqlRouteMetrics.length <= 25 &&
				sqlCheckoutRoute?.views === 10 &&
				sqlCheckoutRoute?.unique_sessions === 10 &&
				Number.isInteger(sqlCheckoutRoute?.avg_duration_ms) &&
				sqlCheckoutRoute?.avg_duration_ms === checkoutRoute?.avgDurationMs &&
				!sqlRouteMetrics.some((r) => r.route === "/legacy"),
			sqlRouteMetrics,
			"/checkout has 10 views, 10 unique_sessions, integer avg_duration_ms matching MongoDB, no /legacy",
		);

		const sqlLongSteps = sqlTimelines.get("sess-long") || [];
		const sqlChronological = [...sqlTimelines.values()].every((steps) =>
			steps.every((step, i) => i === 0 || Date.parse(step.t) >= Date.parse(steps[i - 1].t)),
		);
		const sqlMaxStepCount = sqlTimelines.size
			? Math.max(...[...sqlTimelines.values()].map((s) => s.length))
			: 0;
		check(
			"sql_timelines_bounded_and_chronological",
			sqlTimelines.size === 8 &&
				[...sqlTimelines.values()].every((steps) => steps.length <= 40) &&
				sqlLongSteps.length === 40 &&
				sqlChronological,
			{
				returnedTimelines: sqlTimelines.size,
				longSessionStepCount: sqlLongSteps.length,
				maxStepCount: sqlMaxStepCount,
				chronological: sqlChronological,
			},
			"8 distinct session_ids, each <= 40 steps, sess-long has 40 steps, non-decreasing timestamps",
		);

		const sqlCartToCheckout = sqlLoops.find((l) => l.from_route === "/cart" && l.to_route === "/checkout");
		const sqlCheckoutToCart = sqlLoops.find((l) => l.from_route === "/checkout" && l.to_route === "/cart");
		check(
			"sql_loops_parity",
			sqlLoops.length <= 25 &&
				sqlCartToCheckout?.unique_sessions === 10 &&
				sqlCheckoutToCart?.unique_sessions === 4 &&
				!sqlLoops.some((l) => l.from_route === "/legacy" || l.to_route === "/legacy"),
			sqlLoops,
			"/cart -> /checkout (10 sessions), /checkout -> /cart (4 sessions), no /legacy",
		);

		check(
			"sql_mode2_read_only",
			sqlBeforeHash === sqlAfterHash,
			{ sqliteUnchanged: sqlBeforeHash === sqlAfterHash },
			"Zero mutations across all 4 SQL Mode 2 queries",
		);

		const countBeforeRetention = db.prepare("SELECT COUNT(*) AS cnt FROM ux_events").get().cnt;
		db.prepare(sqlSections.retention.block.code).run({ cutoff_ts: manifest.seedWindow.from });
		const countAfterRetention = db.prepare("SELECT COUNT(*) AS cnt FROM ux_events").get().cnt;
		const legacyRemaining = db
			.prepare("SELECT COUNT(*) AS cnt FROM ux_events WHERE route = '/legacy'")
			.get().cnt;
		check(
			"sql_retention_cleanup_works",
			countBeforeRetention - countAfterRetention === 2 && legacyRemaining === 0,
			{
				countBeforeRetention,
				countAfterRetention,
				deleted: countBeforeRetention - countAfterRetention,
				legacyRemaining,
			},
			"Deletes exactly 2 out-of-window /legacy rows and keeps all in-window rows",
		);
	} finally {
		db.close();
	}

	const requiredReportTokens = [
		"Evidence:",
		"Code location:",
		"Likely root cause:",
		"Suggested UI/UX change:",
		"Metric to verify:",
		"<20 sessions",
		"Delta vs. prior window",
		"--compare-prev",
		"ux-report.mjs",
	];
	const missingReportTokens = [];
	for (const skill of TARGET_SKILLS) {
		const skillMd = fs.readFileSync(path.join(manifest.installedSkillDirs[skill.name], "SKILL.md"), "utf8");
		for (const token of requiredReportTokens) {
			if (!skillMd.includes(token)) {
				missingReportTokens.push(`${skill.name}/SKILL.md missing ${token}`);
			}
		}
	}
	check("all_skills_report_template_complete", missingReportTokens.length === 0, missingReportTokens, []);

	// Validate ux-report.mjs CLI templates (ESM syntax via node --check, required flags, read-only env vars, zero writes).
	const mjsBlocks = blocks.filter((b) => b.lang === "mjs");
	const mjsSpecs = [
		{ name: "mongodb", heading: "MongoDB Read-Only Report Script", envVar: "MONGODB_READONLY_URI" },
		{ name: "sql", heading: "SQL Read-Only Report Script", envVar: "DATABASE_READONLY_URL" },
	];
	const writePattern = /\b(insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|INSERT\s+INTO|UPDATE\s+ux_events|DELETE\s+FROM)\b/i;
	const mjsIssues = [];
	const mjsFound = [];
	for (const spec of mjsSpecs) {
		const block = mjsBlocks.find((b) => b.heading.includes(spec.heading));
		if (!block) {
			mjsIssues.push(`${spec.name}: missing mjs block under "${spec.heading}"`);
			continue;
		}
		mjsFound.push(spec.name);
		const tmpFile = path.join(os.tmpdir(), `ux-report-check-${manifest.runId}-${spec.name}.mjs`);
		try {
			fs.writeFileSync(tmpFile, block.code, "utf8");
			execFileSync(process.execPath, ["--check", tmpFile], { stdio: ["ignore", "pipe", "pipe"] });
		} catch (err) {
			const msg = (err.stderr || err.message || "").toString().trim();
			mjsIssues.push(`${spec.name}: node --check failed: ${msg}`);
		} finally {
			if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
		}
		for (const token of [
			"--days",
			"--compare-prev",
			"--format",
			"COMPARE_HOTSPOT_LIMIT",
			"possibly_resolved",
			"possibly_new",
			spec.envVar,
		]) {
			if (!block.code.includes(token)) {
				mjsIssues.push(`${spec.name}: missing ${token}`);
			}
		}
		if (!/computeHotspotDeltas\s*\([^)]*hotspotLimit/s.test(block.code)) {
			mjsIssues.push(`${spec.name}: computeHotspotDeltas call does not pass hotspotLimit`);
		}
		if (spec.name === "sql" && !block.code.includes("REPEATABLE READ READ ONLY")) {
			mjsIssues.push("sql: missing REPEATABLE READ READ ONLY snapshot transaction");
		}
		const writeMatch = block.code.match(writePattern);
		if (writeMatch) {
			mjsIssues.push(`${spec.name}: disallowed write token "${writeMatch[0]}"`);
		}
	}
	check(
		"ux_report_mjs_templates_valid",
		mjsFound.length === 2 && mjsIssues.length === 0,
		{ found: mjsFound, issues: mjsIssues },
		"MongoDB and SQL ux-report.mjs templates pass node --check, include flags & read-only env vars, and contain zero write calls",
	);

	// Execute extracted comparison window & delta contract in node:vm.
	const deltaBlock = tsBlocks.find(
		(b) => b.code.includes("buildComparisonWindows") && b.code.includes("computeHotspotDeltas"),
	);
	let deltaHelpers = null;
	if (deltaBlock) {
		const strippedDelta = stripTsSafe(deltaBlock.code).replace(/^export\s+/gm, "");
		deltaHelpers = vm.runInNewContext(
			`${strippedDelta}\n({ buildComparisonWindows, computeHotspotDeltas, formatDeltaLine });`,
			{},
		);
	}

	let windowCheckOk = false;
	let windowObserved = { error: "delta helper block not found" };
	if (deltaHelpers) {
		const anchor = new Date("2026-12-20T00:00:00.000Z");
		const win = deltaHelpers.buildComparisonWindows(14, anchor);
		const expectedSpan = 14 * 86_400_000;
		const invalidValues = [0, 91, 1.5, -7];
		const invalidResults = invalidValues.map((val) => {
			try {
				deltaHelpers.buildComparisonWindows(val, anchor);
				return { val, threwRangeError: false };
			} catch (err) {
				// Use err.name because node:vm throws errors from its own realm.
				return { val, threwRangeError: err?.name === "RangeError" };
			}
		});
		windowCheckOk =
			win.days === 14 &&
			win.to.getTime() === anchor.getTime() &&
			win.to.getTime() - win.from.getTime() === expectedSpan &&
			win.from.getTime() - win.prevFrom.getTime() === expectedSpan &&
			win.prevTo.getTime() === win.from.getTime() - 1 &&
			invalidResults.every((r) => r.threwRangeError);
		windowObserved = {
			days: win.days,
			currentSpanMs: win.to.getTime() - win.from.getTime(),
			prevSpanMs: win.from.getTime() - win.prevFrom.getTime(),
			prevToOffsetFromStartMs: win.prevTo.getTime() - win.from.getTime(),
			invalidResults,
		};
	}
	check(
		"comparison_windows_disjoint_and_bounded",
		windowCheckOk,
		windowObserved,
		"Disjoint equal 14-day windows with prevTo === from - 1 and RangeError for 0, 91, 1.5, -7",
	);

	let deltaCheckOk = false;
	let deltaObserved = { error: "delta helper block not found" };
	if (deltaHelpers) {
		const curRows = [
			{ route: "/checkout", type: "rage_click", target: "checkout.submit", deviceClass: "mobile", eventCount: 6, uniqueSessions: 4 },
			{ route: "/cart", type: "dead_click", target: "cart.promo", deviceClass: "desktop", eventCount: 12, uniqueSessions: 10 },
			{ route: "/home", type: "perf_slow", target: "home.hero", deviceClass: "mobile", eventCount: 5, uniqueSessions: 5 },
			{ route: "/settings", type: "js_error", target: null, deviceClass: "desktop", eventCount: 3, uniqueSessions: 3 },
			{ route: "/tiny", type: "dead_click", target: "tiny.btn", deviceClass: "mobile", eventCount: 3, uniqueSessions: 3 },
		];
		const prevRows = [
			{ route: "/checkout", type: "rage_click", target: "checkout.submit", deviceClass: "mobile", eventCount: 40, uniqueSessions: 33 },
			{ route: "/cart", type: "dead_click", target: "cart.promo", deviceClass: "desktop", eventCount: 2, uniqueSessions: 2 },
			{ route: "/home", type: "perf_slow", target: "home.hero", deviceClass: "mobile", eventCount: 5, uniqueSessions: 5 },
			{ route: "/legacy", type: "api_error", target: "legacy.fetch", deviceClass: "mobile", eventCount: 8, uniqueSessions: 4 },
			{ route: "/tiny", type: "dead_click", target: "tiny.btn", deviceClass: "mobile", eventCount: 1, uniqueSessions: 1 },
		];
		const summary = deltaHelpers.computeHotspotDeltas(curRows, prevRows, 190, 184);
		const byRoute = Object.fromEntries(summary.deltas.map((d) => [d.route, d]));
		const improvedLine = byRoute["/checkout"] ? deltaHelpers.formatDeltaLine(byRoute["/checkout"]) : "";
		const nullTargetLine = byRoute["/settings"] ? deltaHelpers.formatDeltaLine(byRoute["/settings"]) : "";
		const zeroEmpty = deltaHelpers.computeHotspotDeltas([], [], 0, 0);
		const zeroCur = deltaHelpers.computeHotspotDeltas([], [prevRows[0]], 0, 25);
		const lowPrev = deltaHelpers.computeHotspotDeltas(curRows, prevRows, 20, 19);
		const lowCur = deltaHelpers.computeHotspotDeltas(curRows, prevRows, 19, 20);
		const notLow = deltaHelpers.computeHotspotDeltas(curRows, prevRows, 20, 20);

		const sortedOk = summary.deltas.every((d, i) => {
			if (i === 0) return true;
			const p = summary.deltas[i - 1];
			const pMax = Math.max(p.currentSessions, p.prevSessions);
			const dMax = Math.max(d.currentSessions, d.prevSessions);
			if (pMax !== dMax) return pMax > dMax;
			return Math.abs(p.deltaPctPoints) >= Math.abs(d.deltaPctPoints);
		});

		const allFinite = summary.deltas
			.concat(zeroCur.deltas)
			.every(
				(d) =>
					Number.isFinite(d.currentRatePct) &&
					Number.isFinite(d.prevRatePct) &&
					Number.isFinite(d.deltaPctPoints),
			);

		deltaCheckOk =
			byRoute["/checkout"]?.status === "improved" &&
			byRoute["/checkout"]?.lowSample === false &&
			byRoute["/checkout"]?.prevRatePct === 17.9 &&
			byRoute["/checkout"]?.currentRatePct === 2.1 &&
			byRoute["/checkout"]?.deltaPctPoints === -15.8 &&
			byRoute["/cart"]?.status === "regressed" &&
			byRoute["/home"]?.status === "unchanged" &&
			byRoute["/tiny"]?.status === "unchanged" &&
			byRoute["/tiny"]?.lowSample === true &&
			byRoute["/settings"]?.status === "new" &&
			byRoute["/settings"]?.lowSample === true &&
			byRoute["/legacy"]?.status === "resolved" &&
			sortedOk &&
			allFinite &&
			zeroEmpty.lowConfidence === true &&
			zeroEmpty.deltas.length === 0 &&
			zeroCur.deltas[0]?.currentRatePct === 0 &&
			lowPrev.lowConfidence === true &&
			lowCur.lowConfidence === true &&
			notLow.lowConfidence === false &&
			summary.lowConfidence === false &&
			improvedLine.includes("`rage_click`") &&
			improvedLine.includes("`checkout.submit`") &&
			improvedLine.includes("17.9% -> 2.1%") &&
			improvedLine.includes("-15.8pp") &&
			improvedLine.includes("improved") &&
			!improvedLine.includes("low sample") &&
			nullTargetLine.includes("(none)") &&
			nullTargetLine.includes("low sample");

		deltaObserved = {
			statuses: Object.fromEntries(summary.deltas.map((d) => [d.route, d.status])),
			lowSampleFlags: Object.fromEntries(summary.deltas.map((d) => [d.route, d.lowSample])),
			checkout: byRoute["/checkout"],
			improvedLine,
			nullTargetLine,
			sortedOk,
			allFinite,
			lowConfidenceCases: {
				zeroEmpty: zeroEmpty.lowConfidence,
				lowPrev: lowPrev.lowConfidence,
				lowCur: lowCur.lowConfidence,
				notLow: notLow.lowConfidence,
			},
		};
	}
	check(
		"hotspot_deltas_computed_accurately",
		deltaCheckOk,
		deltaObserved,
		"All 5 statuses, per-row lowSample guard, sorting, 0-session safety, lowConfidence boundary, and formatDeltaLine match contract",
	);

	// Guard against false "resolved" / "new" when either window hits the hotspot query limit.
	let truncationOk = false;
	let truncationObserved = { error: "delta helper block not found" };
	if (deltaHelpers) {
		const shared = Array.from({ length: 24 }, (_, idx) => ({
			route: `/r${idx}`,
			type: "rage_click",
			target: `btn.${idx}`,
			deviceClass: "desktop",
			eventCount: 10,
			uniqueSessions: 10,
		}));
		const prevCap = [
			...shared,
			{ route: "/dropped", type: "dead_click", target: "drop.cta", deviceClass: "mobile", eventCount: 6, uniqueSessions: 6 },
		];
		const curCap = [
			...shared,
			{ route: "/entered", type: "dead_click", target: "enter.cta", deviceClass: "mobile", eventCount: 6, uniqueSessions: 6 },
		];
		const capped = deltaHelpers.computeHotspotDeltas(curCap, prevCap, 100, 100, { hotspotLimit: 25 });
		const cappedByRoute = Object.fromEntries(capped.deltas.map((d) => [d.route, d]));
		const uncapped = deltaHelpers.computeHotspotDeltas(curCap, prevCap, 100, 100, { hotspotLimit: 200 });
		const uncappedByRoute = Object.fromEntries(uncapped.deltas.map((d) => [d.route, d]));

		truncationOk =
			capped.possiblyTruncated === true &&
			capped.hotspotLimit === 25 &&
			cappedByRoute["/dropped"]?.status === "possibly_resolved" &&
			cappedByRoute["/entered"]?.status === "possibly_new" &&
			uncapped.possiblyTruncated === false &&
			uncapped.hotspotLimit === 200 &&
			uncappedByRoute["/dropped"]?.status === "resolved" &&
			uncappedByRoute["/entered"]?.status === "new";
		truncationObserved = {
			capped: {
				possiblyTruncated: capped.possiblyTruncated,
				dropped: cappedByRoute["/dropped"]?.status,
				entered: cappedByRoute["/entered"]?.status,
			},
			uncapped: {
				possiblyTruncated: uncapped.possiblyTruncated,
				dropped: uncappedByRoute["/dropped"]?.status,
				entered: uncappedByRoute["/entered"]?.status,
			},
		};
	}
	check(
		"hotspot_deltas_truncation_safe",
		truncationOk,
		truncationObserved,
		"At cap=25 missing rows report possibly_resolved/possibly_new; below cap=200 they report resolved/new",
	);

	return writeEvidence(
		manifest,
		"storage-analytics",
		"shared/storage-adapters.md extracted TS indexes/schemas + JS MongoDB pipelines + SQL DDL/retention/queries (node:sqlite) + all 4 SKILL.md report templates",
		checks,
		{
			topHotspot: hotspots[0],
			sqlTopHotspot: sqlHotspots[0],
			routeCount: routeMetrics.length,
			sqlRouteCount: sqlRouteMetrics.length,
			timelineCount: timelines.length,
			sqlTimelineCount: sqlTimelines.size,
		},
	);
}

async function cmdDrive(feature, flags) {
	const runId = validateRunId(flags["run-id"]);
	const manifest = loadRunManifest(runId);

	const drivers = {
		"shared-sync": driveSharedSync,
		"skill-install": driveSkillInstall,
		"event-contract": driveEventContract,
		"tracker-integration": driveTrackerIntegration,
		"storage-analytics": driveStorageAnalytics,
	};

	const targets = feature === "all" ? Object.keys(drivers) : [feature];
	if (targets.some((t) => !(t in drivers))) {
		fail(`Unknown feature "${feature}".`, { available: [...Object.keys(drivers), "all"] });
	}

	const outputs = [];
	let allPassed = true;
	for (const target of targets) {
		const res = await drivers[target](manifest);
		outputs.push({
			featureId: target,
			status: res.record.status,
			passed: res.record.checks.filter((c) => c.pass).length,
			total: res.record.checks.length,
			jsonPath: res.jsonPath,
			logPath: res.logPath,
		});
		if (res.record.status !== "pass") allPassed = false;
	}

	console.log(JSON.stringify({ ok: allPassed, runId: manifest.runId, results: outputs }, null, 2));
	if (!allPassed) process.exit(1);
}

function cmdCleanup(flags) {
	const runId = validateRunId(flags["run-id"]);
	const stagingDir = getStagingDir(runId);
	const baseName = path.basename(stagingDir);
	if (!baseName.startsWith(STAGING_PREFIX) || !isPathInside(stagingDir, os.tmpdir())) {
		fail("Refusing cleanup outside expected temp staging path.", { stagingDir });
	}

	let artifactsDir = null;
	const manifestPath = path.join(stagingDir, "run.json");
	if (fs.existsSync(manifestPath)) {
		const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
		artifactsDir = manifest.artifactsDir;
		if (artifactsDir && isPathInside(artifactsDir, stagingDir)) {
			fail("Refusing cleanup because artifactsDir sits inside stagingDir.", {
				artifactsDir,
				stagingDir,
			});
		}
	}

	const stagingExisted = fs.existsSync(stagingDir);
	if (stagingExisted) {
		fs.rmSync(stagingDir, { recursive: true, force: true });
	}

	const survivingArtifacts =
		artifactsDir && fs.existsSync(artifactsDir)
			? listFilesRecursive(artifactsDir).map((f) => ({
					file: path.relative(artifactsDir, f).replaceAll("\\", "/"),
					bytes: fs.statSync(f).size,
				}))
			: [];

	console.log(
		JSON.stringify(
			{
				ok: !fs.existsSync(stagingDir),
				runId,
				stagingRemoved: stagingExisted && !fs.existsSync(stagingDir),
				stagingDir,
				artifactsDir,
				survivingArtifacts,
			},
			null,
			2,
		),
	);
}

const { positionals, flags } = parseArgs(process.argv.slice(2));
const [command, arg1] = positionals;

switch (command) {
	case "launch":
		cmdLaunch(flags);
		break;
	case "doctor":
		await cmdDoctor(flags);
		break;
	case "drive":
		await cmdDrive(arg1, flags);
		break;
	case "cleanup":
		cmdCleanup(flags);
		break;
	default:
		fail("Usage: node .agents/skills/verify/scripts/verify-skill.mjs <launch|doctor|drive <feature|all>|cleanup> [--run-id <id>] [--artifacts <dir>]");
}
