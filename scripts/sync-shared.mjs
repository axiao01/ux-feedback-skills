#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const SHARED_DIR = path.join(REPO_ROOT, "shared");
const SKILLS_DIR = path.join(REPO_ROOT, "skills");

export const TARGET_SKILLS = [
	"nextjs-ux-feedback",
	"react-ux-feedback",
	"vue-ux-feedback",
	"vuetify-ux-feedback",
];

export const SHARED_FILES = ["event-schema.md", "storage-adapters.md"];

function sha256(filePath) {
	return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function main() {
	const args = process.argv.slice(2);
	const checkOnly = args.includes("--check");
	const unknown = args.filter((arg) => arg !== "--check");
	if (unknown.length > 0) {
		console.error(JSON.stringify({ ok: false, error: `Unknown arguments: ${unknown.join(", ")}` }, null, 2));
		process.exit(1);
	}

	const missingSources = SHARED_FILES.filter((file) => !fs.existsSync(path.join(SHARED_DIR, file)));
	if (missingSources.length > 0) {
		console.error(
			JSON.stringify({ ok: false, error: "Missing canonical files in shared/", missingSources }, null, 2),
		);
		process.exit(1);
	}

	if (checkOnly) {
		const drifted = [];
		let checked = 0;
		for (const file of SHARED_FILES) {
			const srcPath = path.join(SHARED_DIR, file);
			const srcHash = sha256(srcPath);
			for (const skill of TARGET_SKILLS) {
				const destPath = path.join(SKILLS_DIR, skill, "references", file);
				checked += 1;
				if (!fs.existsSync(destPath)) {
					drifted.push({
						skill,
						file,
						reason: "missing",
						expected: srcHash,
						observed: null,
					});
					continue;
				}
				const destHash = sha256(destPath);
				if (destHash !== srcHash) {
					drifted.push({
						skill,
						file,
						reason: "mismatch",
						expected: srcHash,
						observed: destHash,
					});
				}
			}
		}
		const ok = drifted.length === 0;
		console.log(JSON.stringify({ ok, mode: "check", checked, drifted }, null, 2));
		if (!ok) process.exit(1);
		return;
	}

	const synced = [];
	for (const file of SHARED_FILES) {
		const srcPath = path.join(SHARED_DIR, file);
		const srcHash = sha256(srcPath);
		for (const skill of TARGET_SKILLS) {
			const destDir = path.join(SKILLS_DIR, skill, "references");
			const destPath = path.join(destDir, file);
			fs.mkdirSync(destDir, { recursive: true });
			fs.copyFileSync(srcPath, destPath);
			synced.push({
				skill,
				file,
				path: path.relative(REPO_ROOT, destPath).replaceAll("\\", "/"),
				sha256: srcHash,
			});
		}
	}

	console.log(JSON.stringify({ ok: true, mode: "sync", count: synced.length, synced }, null, 2));
}

main();
