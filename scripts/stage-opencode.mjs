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
	const files = [
		`${adapter}/index.ts`, `${adapter}/tool.ts`, `${adapter}/rpc.ts`, `${adapter}/tui.tsx`, `${adapter}/gui`,
		...[
			"state/invariants.ts", "state/selectors.ts", "state/state-reducer.ts", "state/state.ts",
			"state/task-graph.ts", "state/task-input.ts", "tool/response-envelope.ts", "tool/sanitize.ts",
		].map((file) => `${adapter}/shared/${file}`),
	];
	for (const file of files) {
		const target = path.join(destination, file);
		await mkdir(path.dirname(target), { recursive: true });
		await cp(path.join(root, file), target, {
			recursive: true,
			filter: (entry) => !path.basename(entry).startsWith("."),
		});
	}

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
