/**
 * Regression tests for shared core invariants, Pi adapter hardening,
 * OpenCode Desktop GUI logic, and OpenCode staging/packaging.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createExtensionHarness, extensionDir, loadModule, plainTheme } from "./helpers.mjs";

const stateMod = await loadModule("core/state/state.ts");
const reducer = await loadModule("core/state/state-reducer.ts");
const graph = await loadModule("core/state/task-graph.ts");
const sanitize = await loadModule("core/tool/sanitize.ts");
const replay = await loadModule("pi/session/replay.ts");
const overlayLayout = await loadModule("pi/tui/overlay-layout.ts");
const overlayMod = await loadModule("pi/tui/todo-overlay.ts");
const formatMod = await loadModule("pi/tui/format.ts");
const { default: initExtension } = await loadModule("index.ts");

// ---------------------------------------------------------------------------
// Core state machine & graph invariants
// ---------------------------------------------------------------------------

test("update rejects mutating deleted tombstones and blank subjects", () => {
	const deletedState = {
		tasks: [{ id: 1, subject: "archived", status: "deleted" }],
		nextId: 2,
	};
	const editDeleted = reducer.applyTaskMutation(deletedState, "update", { id: 1, subject: "revived" });
	assert.equal(editDeleted.op.kind, "error");
	assert.match(editDeleted.op.message, /deleted/);

	const statusDeleted = reducer.applyTaskMutation(deletedState, "update", { id: 1, status: "deleted" });
	assert.equal(statusDeleted.op.kind, "error");

	const activeState = {
		tasks: [{ id: 1, subject: "real task", status: "pending" }],
		nextId: 2,
	};
	const blankSubject = reducer.applyTaskMutation(activeState, "update", { id: 1, subject: "   " });
	assert.equal(blankSubject.op.kind, "error");
	assert.match(blankSubject.op.message, /subject must be non-empty/);
});

test("reducer rejects cross-action parameter misuse instead of silently dropping fields", () => {
	const state = {
		tasks: [
			{ id: 1, subject: "first", status: "pending" },
			{ id: 2, subject: "second", status: "pending" },
		],
		nextId: 3,
	};
	const updateWithBlockedBy = reducer.applyTaskMutation(state, "update", {
		id: 2,
		status: "in_progress",
		blockedBy: [1],
	});
	assert.equal(updateWithBlockedBy.op.kind, "error");
	assert.match(updateWithBlockedBy.op.message, /addBlockedBy/);

	const createWithStatus = reducer.applyTaskMutation(state, "create", { subject: "third", status: "in_progress" });
	assert.equal(createWithStatus.op.kind, "error");
	assert.match(createWithStatus.op.message, /status cannot be set on create/);

	const createWithAddBlockedBy = reducer.applyTaskMutation(state, "create", { subject: "third", addBlockedBy: [1] });
	assert.equal(createWithAddBlockedBy.op.kind, "error");
	assert.match(createWithAddBlockedBy.op.message, /use blockedBy on create/);
});

test("create deduplicates blockedBy and normalizes metadata consistently with update", () => {
	const base = { tasks: [{ id: 1, subject: "prereq", status: "pending" }], nextId: 2 };
	const created = reducer.applyTaskMutation(base, "create", {
		subject: "dependent",
		blockedBy: [1, 1],
		metadata: { keep: { b: 2, a: 1 }, drop: null },
	});
	assert.equal(created.op.kind, "create");
	assert.deepEqual(created.state.tasks[1].blockedBy, [1]);
	assert.deepEqual(created.state.tasks[1].metadata, { keep: { b: 2, a: 1 } });

	// Key-order rearranged metadata is a no-op update.
	const noop = reducer.applyTaskMutation(created.state, "update", {
		id: 2,
		metadata: { keep: { a: 1, b: 2 } },
	});
	assert.equal(noop.op.kind, "update");
	assert.equal(noop.op.changed, false);
	assert.equal(noop.state, created.state);

	// Clearing activeForm with "" deletes the field instead of persisting "".
	const withActive = reducer.applyTaskMutation(created.state, "update", { id: 2, activeForm: "running" });
	assert.equal(withActive.state.tasks[1].activeForm, "running");
	const clearedActive = reducer.applyTaskMutation(withActive.state, "update", { id: 2, activeForm: "" });
	assert.equal("activeForm" in clearedActive.state.tasks[1], false);
	const noopClear = reducer.applyTaskMutation(clearedActive.state, "update", { id: 2, activeForm: "" });
	assert.equal(noopClear.op.changed, false);
});

test("detectCycle honors removeBlockedBy in the same update and deriveBlocks skips deleted tasks", () => {
	// Legacy/corrupt cyclic pair 1 <-> 2 plus clean task 3: removing 2 while adding 3 must succeed.
	const cyclicState = {
		tasks: [
			{ id: 1, subject: "one", status: "pending", blockedBy: [2] },
			{ id: 2, subject: "two", status: "pending", blockedBy: [1] },
			{ id: 3, subject: "three", status: "pending" },
		],
		nextId: 4,
	};
	const repaired = reducer.applyTaskMutation(cyclicState, "update", {
		id: 1,
		removeBlockedBy: [2],
		addBlockedBy: [3],
	});
	assert.equal(repaired.op.kind, "update");
	assert.deepEqual(repaired.state.tasks[0].blockedBy, [3]);

	// Deleting a prerequisite strips dangling blockedBy from live dependents and excludes deleted tasks from deriveBlocks.
	const deletedThree = reducer.applyTaskMutation(repaired.state, "delete", { id: 3 });
	assert.equal(deletedThree.op.kind, "delete");
	assert.equal(deletedThree.state.tasks[0].blockedBy, undefined);
	assert.equal(graph.deriveBlocks(deletedThree.state.tasks).get(3), undefined);

	// Retiring completed tasks with keepCompleted > 0 prunes older items and strips dangling deps while preserving nextId.
	const finished = {
		tasks: [
			{ id: 1, subject: "step 1", status: "completed" },
			{ id: 2, subject: "step 2", status: "completed", blockedBy: [1] },
		],
		nextId: 3,
	};
	const retiredKeepOne = reducer.retireCompletedTasks(finished, 1);
	assert.deepEqual(retiredKeepOne, {
		tasks: [{ id: 2, subject: "step 2", status: "completed" }],
		nextId: 3,
	});

	// Retiring completed tasks with keepCompleted === 0 resets cleanly to empty state & nextId = 1 even with prior deps.
	const retiredAll = reducer.retireCompletedTasks(finished, 0);
	assert.deepEqual(retiredAll, { tasks: [], nextId: 1 });
});

test("clear on already empty state does not mark state changed", () => {
	const empty = stateMod.freshEmptyState();
	const cleared = reducer.applyTaskMutation(empty, "clear", {});
	assert.equal(cleared.op.kind, "clear");
	assert.equal(cleared.op.count, 0);
	assert.equal(reducer.changesState(cleared.op), false);
	assert.equal(cleared.state, empty);
});

test("formatActiveForm omits control-only or whitespace-only values", () => {
	assert.equal(sanitize.formatActiveForm({ status: "in_progress", activeForm: "\u001b[31m\n\t" }), undefined);
	assert.equal(sanitize.formatActiveForm({ status: "in_progress", activeForm: " running\t" }), "(running)");
});

test("isTaskState validates strict snapshot invariants and cloneTaskState deep-clones", () => {
	assert.equal(stateMod.isTaskState({ tasks: [{ id: 1, subject: "ok", status: "pending" }], nextId: 2 }), true);
	assert.equal(stateMod.isTaskState({ tasks: [{ id: 0, subject: "bad id", status: "pending" }], nextId: 2 }), false);
	assert.equal(
		stateMod.isTaskState({ tasks: [{ id: 2, subject: "nextId collision", status: "pending" }], nextId: 2 }),
		false,
	);
	assert.equal(
		stateMod.isTaskState({
			tasks: [
				{ id: 1, subject: "dup a", status: "pending" },
				{ id: 1, subject: "dup b", status: "pending" },
			],
			nextId: 3,
		}),
		false,
	);
	assert.equal(
		stateMod.isTaskState({ tasks: [{ id: 1, subject: "bad meta", status: "pending", metadata: [] }], nextId: 2 }),
		false,
	);

	const original = {
		tasks: [{ id: 1, subject: "clone me", status: "pending", blockedBy: [2], metadata: { nested: { a: 1 } } }],
		nextId: 3,
	};
	const cloned = stateMod.cloneTaskState(original);
	cloned.tasks[0].blockedBy.push(99);
	cloned.tasks[0].metadata.nested.a = 42;
	assert.deepEqual(original.tasks[0].blockedBy, [2]);
	assert.equal(original.tasks[0].metadata.nested.a, 1);
});

// ---------------------------------------------------------------------------
// Pi adapter persistence order, isolation, overlay layout & format safety
// ---------------------------------------------------------------------------

test("Pi tool persists before committing in-memory state and ignores error toolResults on legacy replay", async () => {
	const h = createExtensionHarness({ sessionId: "persist-order" });
	initExtension(h.pi, async () => overlayMod);
	await h.emit("session_start", { reason: "startup" });

	const origAppend = h.pi.appendEntry;
	h.pi.appendEntry = () => {
		throw new Error("disk full");
	};
	await assert.rejects(() => h.callTodo({ action: "create", subject: "must not stick" }), /disk full/);
	h.pi.appendEntry = origAppend;

	const listed = await h.callTodo({ action: "list" });
	assert.equal(listed.content[0].text, "No tasks");
	assert.deepEqual(listed.details.tasks, []);

	// Legacy branch replay ignores error toolResult envelopes.
	const replayed = replay.replayFromBranch({
		sessionManager: {
			getBranch: () => [
				{
					type: "message",
					message: {
						role: "toolResult",
						toolName: "todo",
						details: { action: "create", params: {}, tasks: [{ id: 1, subject: "good", status: "pending" }], nextId: 2 },
					},
				},
				{
					type: "message",
					message: {
						role: "toolResult",
						toolName: "todo",
						details: { action: "update", params: {}, tasks: [], nextId: 1, error: "bad call" },
					},
				},
			],
		},
	});
	assert.equal(replayed.tasks.length, 1);
	assert.equal(replayed.tasks[0].subject, "good");
});

test("separate Pi adapter instances are isolated even when a child shuts down with stale ctx", async () => {
	const fg = createExtensionHarness({ sessionId: "fg-session" });
	initExtension(fg.pi, async () => overlayMod);
	await fg.emit("session_start", { reason: "startup" });
	await fg.callTodo({ action: "create", subject: "foreground work" });
	assert.ok(fg.renderOverlay()[0].includes("Todos (0/1)"));

	const child = createExtensionHarness({ sessionId: "child-session" });
	let childShutdown;
	const origOn = child.pi.on.bind(child.pi);
	child.pi.on = (event, handler) => {
		if (event === "session_shutdown") childShutdown = handler;
		return origOn(event, handler);
	};
	initExtension(child.pi, async () => overlayMod);
	await child.emit("session_start", { reason: "startup" }, { hasUI: false });
	// Simulate stale ctx proxy during child shutdown.
	await childShutdown(
		{ type: "session_shutdown" },
		{
			hasUI: false,
			sessionManager: {
				getSessionId() {
					throw new Error("Context is stale after session replacement");
				},
				getBranch: () => [],
			},
		},
	);
	// Foreground overlay must remain completely intact.
	assert.ok(fg.renderOverlay()[0].includes("Todos (0/1)"));
	assert.ok(fg.renderOverlay().some((line) => line.includes("foreground work")));
});

test("Pi overlay prioritizes in_progress tasks during truncation and labels overflow accurately", () => {
	const state = {
		tasks: [
			{ id: 1, subject: "done 1", status: "completed" },
			{ id: 2, subject: "pending 1", status: "pending" },
			{ id: 3, subject: "active 1", status: "in_progress" },
			{ id: 4, subject: "active 2", status: "in_progress" },
			{ id: 5, subject: "pending 2", status: "pending" },
		],
		nextId: 6,
	};
	// Budget 2 -> 1 visible row + 1 overflow summary row: active task #3 wins over pending #2.
	const layout = overlayLayout.selectOverlayLayout(state, 2);
	assert.deepEqual(
		layout.visible.map((t) => t.id),
		[3],
	);
	assert.equal(layout.hiddenCompleted, 1);
	assert.equal(layout.hiddenInProgress, 1);
	assert.equal(layout.hiddenPending, 2);

	const widget = new overlayMod.TodoOverlay(() => state);
	let rendered;
	widget.setUICtx({
		theme: plainTheme,
		setWidget(_key, factory) {
			rendered = factory({ requestRender() {} }, plainTheme).render(80);
		},
	});
	// Override budget via config? Default budget is 12; test with 14 tasks so truncation triggers under default budget.
	const bigState = {
		tasks: [
			{ id: 1, subject: "done", status: "completed" },
			...Array.from({ length: 12 }, (_, i) => ({ id: i + 2, subject: `wait ${i + 1}`, status: "pending" })),
			{ id: 14, subject: "working now", status: "in_progress" },
		],
		nextId: 15,
	};
	const bigOverlay = new overlayMod.TodoOverlay(() => bigState);
	bigOverlay.setUICtx({
		theme: plainTheme,
		setWidget(_key, factory) {
			rendered = factory({ requestRender() {} }, plainTheme).render(100);
		},
	});
	bigOverlay.update();
	assert.ok(rendered.some((line) => line.includes("working now")), "active in_progress task stays visible");
	assert.ok(rendered.some((line) => line.includes("+4 more (1 completed, 3 pending)")), `got: ${rendered.join("\n")}`);
});

test("renderTodoCall and renderTodoResult tolerate streaming and malformed inputs", () => {
	const empty = stateMod.freshEmptyState();
	assert.doesNotThrow(() => formatMod.renderTodoCall(undefined, plainTheme, empty));
	assert.doesNotThrow(() => formatMod.renderTodoCall({ action: "create", subject: 123 }, plainTheme, empty));
	assert.doesNotThrow(() => formatMod.renderTodoCall({ action: "list", status: "in_pr" }, plainTheme, empty));
	assert.doesNotThrow(() => formatMod.renderTodoCall({ action: "crea\u001b[31m" }, plainTheme, empty));
	assert.doesNotThrow(() =>
		formatMod.renderTodoResult({ details: { action: "update", params: null, tasks: [{ id: 1, status: "bogus" }] } }, plainTheme, false),
	);
});

// ---------------------------------------------------------------------------
// OpenCode Desktop GUI & staging script verification
// ---------------------------------------------------------------------------

test("OpenCode Desktop GUI shows activeForm/blockedBy, normalizes event serverId, and protects openEntry from eviction", async () => {
	const i18n = {
		T: (key, vars = {}) => `${key}:${JSON.stringify(vars)}`,
		Number: (n) => String(n),
		Locale: () => ({ id: "en" }),
	};
	const uiStub = {
		icon: (name, props) => ({ kind: "icon", name, props }),
		text: (text, style, props) => ({ kind: "text", text, style, props }),
		rich: (runs, style, props) => ({ kind: "rich", runs, style, props }),
		box: (props, children) => ({ kind: "box", props, children }),
		row: (props, children) => ({ kind: "row", props, children }),
		col: (props, children) => ({ kind: "col", props, children }),
		canvas: (props) => ({ kind: "canvas", props }),
		frame: (props, children) => ({ kind: "frame", props, children }),
		virtualList: (props) => ({ kind: "virtualList", props }),
	};

	const rpcCalls = [];
	let eventListener;
	let pillDef;
	let popoverOpen = false;
	const deferred = [];
	const loadGuiScript = (filePath, deps) => {
		const mod = { exports: {} };
		const sandbox = {
			module: mod,
			exports: mod.exports,
			require: (specifier) => {
				if (Object.hasOwn(deps, specifier)) return deps[specifier];
				throw new Error(`unexpected require: ${specifier}`);
			},
			task: {
				spawn: (fn) => void fn(),
				defer: (fn) => deferred.push(fn),
				wait: async () => {},
			},
			console,
		};
		vm.runInNewContext(fs.readFileSync(filePath, "utf8"), sandbox, { filename: filePath });
		return mod.exports;
	};

	const todoUiPath = path.join(extensionDir, "opencode-todo", "gui", "todo-ui.js");
	const initPath = path.join(extensionDir, "opencode-todo", "gui", "init.js");

	const todoUi = loadGuiScript(todoUiPath, { "@opencode/ui": uiStub });
	const { todoPill, todoList } = todoUi;
	const plainTasks = [
		{ id: 13, subject: "Audit", status: "completed" },
		{ id: 14, subject: "Build", status: "in_progress", activeForm: "Building app" },
	];
	const plainList = todoList(plainTasks, i18n, { version: "1", dark: false, fills: new Map(), now: 0 });
	assert.equal(plainList.children[0].props.renderRow(0).children[1].children[0].runs[0].text, "Audit");
	assert.equal(plainList.children[0].props.renderRow(1).children[1].children[0].text, "Build (Building app)");

	const tasks = [
		{ id: 1, subject: "Build", status: "in_progress", activeForm: "Building app", blockedBy: [9] },
		{ id: 2, subject: "Corrupt", status: "unexpected_status" },
	];
	const pill = todoPill(tasks, i18n);
	assert.equal(pill.label, "Building app");
	const list = todoList(tasks, i18n, { version: "1", dark: false, fills: new Map(), now: 0 });
	const row0 = list.children[0].props.renderRow(0);
	assert.equal(row0.children[1].children[0].text, "#1 Build (Building app) ⛓ #9");
	assert.doesNotThrow(() => list.children[0].props.renderRow(1));

	const initWindow = loadGuiScript(initPath, {
		"@opencode/plugin": { defineWindow: (setup) => setup },
		"./todo-ui.js": todoUi,
	});
	let currentRoute = { kind: "session", server: "sidecar", sessionId: "s-open", directory: "/work" };
	initWindow({
		GetService(name) {
			if (name === "App") return { Version: "2.6.7", Route: () => currentRoute, RouteChanged: { Connect() {} }, ReducedMotion: () => true };
			if (name === "Servers") return { Current: () => "sidecar" };
			if (name === "I18n") return i18n;
			if (name === "System") return { Now: () => 0 };
			if (name === "Popover") {
				return {
					IsOpen: () => popoverOpen,
					Open: () => {
						popoverOpen = true;
					},
					Close: () => {
						popoverOpen = false;
					},
				};
			}
			if (name === "Server") {
				return {
					Connected: { Connect() {} },
					OnEvent: () => ({ Connect: (fn) => { eventListener = fn; } }),
					RpcAsync: async (_rpc, _method, payload) => {
						rpcCalls.push(payload.sessionID);
						return { ok: true, json: { output: { tasks: [{ id: 1, subject: "Live", status: "pending" }] } } };
					},
				};
			}
			throw new Error(`unexpected service ${name}`);
		},
		AddComposerPill(def) {
			pillDef = def;
			return { Refresh() {} };
		},
		AddPopover() {
			return { Refresh() {} };
		},
	});

	// Load s-open and open its popover.
	pillDef.show({ sessionId: "s-open", directory: "/work" });
	while (deferred.length) deferred.shift()();
	await new Promise((resolve) => setImmediate(resolve));
	pillDef.run({ sessionId: "s-open", directory: "/work" });
	assert.equal(popoverOpen, true);

	// Touch 30 other sessions to force cache eviction past 24 entries.
	for (let i = 0; i < 30; i++) {
		currentRoute = { kind: "session", server: "sidecar", sessionId: `other-${i}`, directory: "/work" };
		pillDef.show({ sessionId: `other-${i}`, directory: "/work" });
	}
	rpcCalls.length = 0;

	// Emit update with raw "sidecar" serverId: s-open must still be cached and refreshed!
	eventListener({ serverId: "sidecar", data: { sessionID: "s-open" } });
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(rpcCalls, ["s-open"]);
});

test("stage-opencode produces a flat standalone package without tests or prepublish guard", () => {
	const staged = execFileSync(process.execPath, [path.join(extensionDir, "scripts", "stage-opencode.mjs")], {
		encoding: "utf8",
	}).trim();
	try {
		assert.equal(fs.existsSync(path.join(staged, "index.ts")), true);
		assert.equal(fs.existsSync(path.join(staged, "tui.tsx")), true);
		assert.equal(fs.existsSync(path.join(staged, "gui", "plugin.toml")), true);
		assert.equal(fs.existsSync(path.join(staged, "shared", "state", "state-reducer.ts")), true);
		assert.equal(fs.lstatSync(path.join(staged, "shared")).isSymbolicLink(), false);
		assert.equal(fs.existsSync(path.join(staged, "tests")), false);

		const manifest = JSON.parse(fs.readFileSync(path.join(staged, "package.json"), "utf8"));
		assert.equal(manifest.exports["."], "./index.ts");
		assert.equal(manifest.scripts, undefined);
		assert.ok(manifest.files.includes("shared/"));
	} finally {
		fs.rmSync(staged, { recursive: true, force: true });
	}
});
