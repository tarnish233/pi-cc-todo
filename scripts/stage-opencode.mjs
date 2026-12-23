import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const adapter = "opencode-todo";
const source = path.join(root, adapter);
const manifest = JSON.parse(await readFile(path.join(source, "package.json"), "utf8"));
const parent = path.resolve(process.argv[2] ?? tmpdir());
const destination = await mkdtemp(path.join(parent, `${adapter}-`));

try {
	// Keep the same relative layout as the checkout so both installations run
	// the same TypeScript sources, without requiring a Pi install or a build tool.
	const pluginDir = path.join(destination, adapter);
	const copyOptions = {
		recursive: true,
		filter: (entry) => !path.basename(entry).startsWith("."),
	};
	await mkdir(pluginDir);
	for (const file of ["index.ts", "tool.ts", "rpc.ts", "tui.tsx", "gui"]) {
		await cp(path.join(source, file), path.join(pluginDir, file), copyOptions);
	}
	await cp(path.join(root, "core"), path.join(pluginDir, "shared"), copyOptions);

	manifest.exports = Object.fromEntries(Object.entries(manifest.exports).map(([name, entry]) => [
		name, `./${adapter}/${entry.slice(2)}`,
	]));
	await writeFile(path.join(destination, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
	for (const file of ["README.md", "LICENSE"]) {
		await cp(path.join(source, file), path.join(destination, file));
	}
} catch (error) {
	await rm(destination, { recursive: true, force: true });
	throw error;
}

console.log(destination);
