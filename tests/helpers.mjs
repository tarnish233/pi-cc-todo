import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findPiInstall as findHost } from "../scripts/host-paths.mjs";

/** Resolve Pi without treating a test's isolated agent dir (PI_CODING_AGENT_DIR) as an install. */
export function findPiInstall() {
	const isolated = process.env.PI_CODING_AGENT_DIR;
	delete process.env.PI_CODING_AGENT_DIR;
	try {
		return findHost();
	} finally {
		if (isolated !== undefined) process.env.PI_CODING_AGENT_DIR = isolated;
	}
}

// Each worker owns its whole scratch namespace; test runs must not leave
// unmarked temporary config fixtures behind.
const testTemp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-cc-todo-tests-"));
process.env.TMPDIR = testTemp;
process.env.TMP = testTemp;
process.env.TEMP = testTemp;
process.on("exit", () => {
	try {
		fs.rmSync(testTemp, { recursive: true, force: true });
	} catch {
		/* best effort */
	}
});

const here = path.dirname(fileURLToPath(import.meta.url));
export const extensionDir = path.resolve(here, "..");

/** A jiti instance that can load the extension's TypeScript sources. */
let jitiInstance;
export async function makeJiti() {
	if (jitiInstance) return jitiInstance;
	const install = findPiInstall();
	const { createJiti } = await import(pathToFileURL(install.jiti).href);
	jitiInstance = createJiti(pathToFileURL(path.join(extensionDir, "index.ts")).href, {
		alias: {
			"typebox/value": path.join(install.root, "typebox", "build", "value", "index.mjs"),
			typebox: install.typebox,
			"@earendil-works/pi-coding-agent": install.piCodingAgent,
			"@earendil-works/pi-tui": install.piTui,
		},
	});
	return jitiInstance;
}

/** Import one of the extension's TypeScript modules. */
export async function loadModule(name) {
	const jiti = await makeJiti();
	return jiti.import(path.join(extensionDir, name));
}

/** Minimal plain-text theme stand-in so overlay output is easy to assert on. */
export const plainTheme = {
	fg: (_color, text) => text,
	bold: (text) => text,
	strikethrough: (text) => `~${text}~`,
};

/**
 * Stand-in ExtensionAPI + UI context for driving `index.ts` lifecycle events,
 * `todo` tool calls, `/todos` commands, and `TodoOverlay` renders end-to-end.
 */
export function createExtensionHarness({ sessionId = "fg-session", idle = true } = {}) {
	const handlers = new Map();
	const tools = new Map();
	const commands = new Map();
	const shortcuts = new Map();
	const branch = [];
	let entryId = 0;
	const notifications = [];
	const widgets = new Map();
	let currentSessionId = sessionId;
	let isIdleState = idle;
	let toolsExpanded = false;
	let renderRequests = 0;

	const tui = {
		requestRender() {
			renderRequests++;
		},
	};

	const ui = {
		theme: plainTheme,
		getToolsExpanded: () => toolsExpanded,
		notify(message, type = "info") {
			notifications.push({ message, type });
		},
		setWidget(key, factoryOrLines, options) {
			if (factoryOrLines === undefined) {
				widgets.delete(key);
				return;
			}
			const component = typeof factoryOrLines === "function" ? factoryOrLines(tui, plainTheme) : factoryOrLines;
			widgets.set(key, { component, options });
		},
	};

	const makeCtx = ({ sid = currentSessionId, hasUI = true, mode = hasUI ? "tui" : "print", idleOverride } = {}) => ({
		hasUI,
		mode,
		ui,
		isIdle: () => (idleOverride !== undefined ? idleOverride : isIdleState),
		sessionManager: {
			getSessionId: () => sid,
			getBranch: () => branch,
			getLeafId: () => branch.at(-1)?.id ?? null,
		},
	});

	const pi = {
		on(event, handler) {
			if (!handlers.has(event)) handlers.set(event, []);
			handlers.get(event).push(handler);
			return () => {
				handlers.set(
					event,
					(handlers.get(event) ?? []).filter((h) => h !== handler),
				);
			};
		},
		registerTool(def) {
			tools.set(def.name, def);
		},
		getActiveTools() {
			return [...tools.keys()];
		},
		registerCommand(name, def) {
			commands.set(name, def);
		},
		registerShortcut(key, def) {
			shortcuts.set(key, def);
		},
		appendEntry(customType, data) {
			branch.push({ id: String(++entryId), type: "custom", customType, data: structuredClone(data) });
		},
	};

	async function emit(event, payload = {}, ctxOverrides = {}) {
		const ctx = makeCtx(ctxOverrides);
		let lastResult;
		for (const handler of handlers.get(event) ?? []) {
			const res = await handler({ type: event, ...payload }, ctx);
			if (res !== undefined) lastResult = res;
		}
		return lastResult;
	}

	async function callTodo(rawParams, ctxOverrides = {}) {
		const tool = tools.get("todo");
		const prepared = tool.prepareArguments ? tool.prepareArguments(rawParams) : rawParams;
		const ctx = makeCtx(ctxOverrides);
		const result = await tool.execute("call-1", prepared, undefined, undefined, ctx);
		const isError = Boolean(result.details?.error);
		await emit("tool_execution_end", { toolName: "todo", result, isError }, ctxOverrides);
		branch.push({
			id: String(++entryId),
			type: "message",
			message: { role: "toolResult", toolName: "todo", details: structuredClone(result.details) },
		});
		return result;
	}

	function renderOverlay(width = 80) {
		const entry = widgets.get("pi-cc-todo");
		if (!entry) return undefined;
		return entry.component.render(width);
	}

	return {
		pi,
		ui,
		tui,
		branch,
		widgets,
		tools,
		commands,
		shortcuts,
		notifications,
		makeCtx,
		emit,
		callTodo,
		renderOverlay,
		setIdle(v) {
			isIdleState = v;
		},
		setSessionId(v) {
			currentSessionId = v;
		},
		setToolsExpanded(v) {
			toolsExpanded = v;
		},
		get renderRequests() {
			return renderRequests;
		},
	};
}
