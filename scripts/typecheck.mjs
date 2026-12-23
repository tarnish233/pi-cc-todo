#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findPiInstall } from "./host-paths.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function formatDiagnostics(ts, diagnostics) {
	return ts.formatDiagnostics(diagnostics, {
		getCurrentDirectory: () => root,
		getCanonicalFileName: (file) => file,
		getNewLine: () => "\n",
	});
}

try {
	const compiler = process.env.PI_TYPESCRIPT_PATH ?? require.resolve("typescript");
	const imported = await import(pathToFileURL(path.resolve(compiler)).href);
	const ts = imported.default ?? imported;
	const install = findPiInstall();
	const config = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile);
	if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
	const hostTypes = path.join(install.root, "@earendil-works");
	const typeRoots = [path.join(root, "node_modules", "@types"), path.join(install.root, "@types")];

	// 1. Typecheck Pi adapter + shared core.
	config.config.compilerOptions = {
		...config.config.compilerOptions,
		noEmit: true,
		typeRoots,
		paths: {
			"@earendil-works/pi-coding-agent": [path.join(hostTypes, "pi-coding-agent", "dist", "index.d.ts")],
			"@earendil-works/pi-tui": [path.join(hostTypes, "pi-tui", "dist", "index.d.ts")],
			"@earendil-works/pi-ai": [path.join(hostTypes, "pi-ai", "dist", "index.d.ts")],
			typebox: [path.join(install.root, "typebox", "build", "index.d.mts")],
		},
	};
	const parsedPi = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
	const piProgram = ts.createProgram({ rootNames: parsedPi.fileNames, options: parsedPi.options });
	const piDiagnostics = [...parsedPi.errors, ...ts.getPreEmitDiagnostics(piProgram)];

	// 2. Typecheck OpenCode adapter + TUI against shared core using ambient host types.
	const opencodeConfig = {
		compilerOptions: {
			target: "ES2022",
			module: "NodeNext",
			moduleResolution: "NodeNext",
			lib: ["ES2023"],
			strict: true,
			noEmit: true,
			skipLibCheck: true,
			allowImportingTsExtensions: true,
			jsx: "preserve",
			jsxImportSource: "@opentui/solid",
			types: ["node"],
			typeRoots,
		},
		files: [
			"scripts/opencode-host.d.ts",
			"opencode-todo/index.ts",
			"opencode-todo/tool.ts",
			"opencode-todo/rpc.ts",
			"opencode-todo/tui.tsx",
		],
	};
	const parsedOc = ts.parseJsonConfigFileContent(opencodeConfig, ts.sys, root);
	const ocProgram = ts.createProgram({ rootNames: parsedOc.fileNames, options: parsedOc.options });
	const ocDiagnostics = [...parsedOc.errors, ...ts.getPreEmitDiagnostics(ocProgram)];

	// 3. Syntax-check OpenCode Desktop GUI JS files.
	for (const guiFile of ["opencode-todo/gui/init.js", "opencode-todo/gui/todo-ui.js"]) {
		const check = spawnSync(process.execPath, ["--check", path.join(root, guiFile)], { encoding: "utf8" });
		if (check.status !== 0) {
			throw new Error(`Syntax check failed for ${guiFile}:\n${check.stderr}`);
		}
	}

	const diagnostics = [...piDiagnostics, ...ocDiagnostics];
	if (diagnostics.length) {
		process.stderr.write(formatDiagnostics(ts, diagnostics));
		process.exitCode = 1;
	} else {
		console.log("Typecheck passed (Pi " + install.versions.at(-1) + " + OpenCode adapter, TypeScript " + ts.version + ")");
	}
} catch (error) {
	console.error("Typecheck failed: " + (error instanceof Error ? error.message : String(error)));
	console.error("Use the checkout's TypeScript dev dependency, or set PI_TYPESCRIPT_PATH to an existing typescript/lib/typescript.js.");
	process.exitCode = 1;
}
