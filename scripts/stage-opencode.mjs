import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const adapter = "opencode-todo";
const source = path.join(root, adapter);
const manifest = JSON.parse(await readFile(path.join(source, "package.json"), "utf8"));
const guiToml = await readFile(path.join(source, "gui", "plugin.toml"), "utf8");
const guiVersion = guiToml.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
if (!guiVersion || guiVersion !== manifest.version) {
	throw new Error(
		`Version mismatch: opencode-todo/package.json has ${manifest.version}, gui/plugin.toml has ${guiVersion ?? "<missing>"}`,
	);
}

const parent = path.resolve(process.argv[2] ?? tmpdir());
const destination = await mkdtemp(path.join(parent, `${adapter}-`));
const excludedTopLevel = new Set(["tests", "shared", "package.json", "node_modules"]);

try {
	const copyOptions = {
		recursive: true,
		filter: (entry) => !path.basename(entry).startsWith("."),
	};

	// Copy all adapter source files and assets at package root (no extra nesting
	// or brittle whitelist), replacing the repo symlink with a real shared/ copy.
	const stagedFiles = ["shared/"];
	for (const entry of await readdir(source)) {
		if (entry.startsWith(".") || excludedTopLevel.has(entry)) continue;
		await cp(path.join(source, entry), path.join(destination, entry), copyOptions);
		stagedFiles.push(entry);
	}
	await cp(path.join(root, "core"), path.join(destination, "shared"), copyOptions);

	delete manifest.scripts;
	manifest.files = stagedFiles.sort();
	await writeFile(path.join(destination, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
} catch (error) {
	await rm(destination, { recursive: true, force: true });
	throw error;
}

console.log(destination);
