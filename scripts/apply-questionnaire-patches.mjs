import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const targets = [
	{ name: "@juicesharp/rpiv-ask-user-question", version: "2.16.0", patch: "rpiv-ask-user-question-2.16.0.patch" },
	{ name: "pi-cc-extensions", version: "1.0.26", patch: "pi-cc-extensions-1.0.26.patch", optional: true },
];

function gitApply(directory, patchFile, { check = false, reverse = false } = {}) {
	const args = ["apply", "--no-index", "--whitespace=error"];
	if (check) args.push("--check");
	if (reverse) args.push("--reverse");
	const result = spawnSync("git", [...args, "--", patchFile], { cwd: directory, encoding: "utf8" });
	if (result.error) throw result.error;
	return result;
}

function main() {
	const args = process.argv.slice(2);
	if (args.some((arg) => arg !== "--check" && arg !== "--reverse")) {
		throw new Error("Usage: npm run patch:questionnaire -- [--check] [--reverse]");
	}
	const check = args.includes("--check");
	const reverse = args.includes("--reverse");
	const agentDir = process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi", "agent");
	const pending = [];

	// Preflight all installed targets before changing any of them.
	for (const target of targets) {
		const directory = path.join(agentDir, "npm", "node_modules", target.name);
		const manifestPath = path.join(directory, "package.json");
		if (!existsSync(manifestPath)) {
			if (!target.optional) throw new Error(`Install ${target.name}@${target.version} in Pi first (missing ${manifestPath}).`);
			continue;
		}
		const { name, version } = JSON.parse(readFileSync(manifestPath, "utf8"));
		if (name !== target.name || version !== target.version) {
			throw new Error(`${manifestPath}: expected ${target.name}@${target.version}, found ${name}@${version}. No files changed.`);
		}
		const patchFile = fileURLToPath(new URL(`../patches/${target.patch}`, import.meta.url));
		const result = gitApply(directory, patchFile, { check: true, reverse });
		if (result.status === 0) {
			pending.push({ directory, patchFile, name });
		} else if (gitApply(directory, patchFile, { check: true, reverse: !reverse }).status === 0) {
			console.log(`${name}: already ${reverse ? "unpatched" : "patched"}.`);
		} else {
			throw new Error(`${name}: package files do not match the patch or its reverse.\n${result.stderr.trim()}`);
		}
	}

	for (const { directory, patchFile, name } of pending) {
		if (check) {
			console.log(`${name}: ready to ${reverse ? "unpatch" : "patch"}.`);
			continue;
		}
		const result = gitApply(directory, patchFile, { reverse });
		if (result.status !== 0) throw new Error(`${name}: ${result.stderr.trim()}`);
		console.log(`${name}: ${reverse ? "unpatched" : "patched"}.`);
	}
}

try {
	main();
} catch (error) {
	console.error(`Questionnaire patch: ${error.message}`);
	process.exitCode = 1;
}
