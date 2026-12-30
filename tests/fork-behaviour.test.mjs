/**
 * Behavioural & lifecycle tests for pi-cc-todo:
 *  - multi-turn unfinished batches keep full `Todos (done/total)` progress
 *  - completed batches retire into tombstones on the next run (sparing `keepCompleted`)
 *  - `clearCompletedOnNewBatch: false` preserves completed rows until delete/clear
 *  - compaction, `/tree` branch switches, and `/reload` / resume keep state & retirement consistent
 *  - config caching, warning deduplication, float flooring, and keybinding grammar validation
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { beforeEach } from "node:test";
import { createExtensionHarness, findPiInstall, loadModule } from "./helpers.mjs";

const reducer = await loadModule("core/state/state-reducer.ts");
const selectors = await loadModule("core/state/selectors.ts");
const replay = await loadModule("pi/session/replay.ts");
const config = await loadModule("pi/config.ts");
const normalize = await loadModule("pi/tool/normalize-params.ts");
const overlayLayout = await loadModule("pi/tui/overlay-layout.ts");
const overlayMod = await loadModule("pi/tui/todo-overlay.ts");
const extMod = await loadModule("index.ts");
const initExtension = extMod.default;

beforeEach(() => {
	config.invalidateConfigCache();
});

/** Temp XDG config fixture; returns a cleanup callback. */
function withConfig(overrides = {}) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-cc-todo-cfg-"));
	const file = path.join(dir, "pi-cc-todo", "config.json");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(overrides));
	const prev = process.env.XDG_CONFIG_HOME;
	process.env.XDG_CONFIG_HOME = dir;
	config.invalidateConfigCache();
	return {
		file,
		restore() {
			if (prev === undefined) delete process.env.XDG_CONFIG_HOME;
			else process.env.XDG_CONFIG_HOME = prev;
			config.invalidateConfigCache();
			fs.rmSync(dir, { recursive: true, force: true });
		},
	};
}

const stateWith = (tasks) => ({
	tasks: tasks.map((t, i) => ({ id: i + 1, subject: `task ${i + 1}`, status: "pending", ...t })),
	nextId: tasks.length + 1,
});

// ---------------------------------------------------------------------------
// Config, caching & key validation
// ---------------------------------------------------------------------------

test("config path is namespaced to pi-cc-todo", () => {
	assert.match(config.configFilePath(), /pi-cc-todo[/\\]config\.json$/);
});

test("clearCompletedOnNewBatch defaults on, keepCompleted defaults 0", () => {
	const { restore } = withConfig({});
	try {
		assert.equal(config.getClearCompletedOnNewBatch(), true);
		assert.equal(config.getKeepCompleted(), 0);
	} finally {
		restore();
	}
});

test("clearCompletedOnNewBatch can be disabled and keepCompleted floors junk", () => {
	const { file, restore } = withConfig({ clearCompletedOnNewBatch: false, keepCompleted: -3 });
	try {
		assert.equal(config.getClearCompletedOnNewBatch(), false);
		assert.equal(config.getKeepCompleted(), 0);

		fs.writeFileSync(file, JSON.stringify({ keepCompleted: 2.9 }));
		config.invalidateConfigCache();
		assert.equal(config.getKeepCompleted(), 2);
	} finally {
		restore();
	}
});

test("getMaxWidgetLines floors floats and rejects non-finite or <3 values", () => {
	const { file, restore } = withConfig({ maxWidgetLines: 4.7 });
	try {
		assert.equal(config.getMaxWidgetLines(), 4);

		// Ensure float config never leaks fractional counts into selectOverlayLayout.
		const layout = overlayLayout.selectOverlayLayout(
			stateWith([{}, {}, {}, {}, {}]),
			config.getMaxWidgetLines() - 1,
		);
		assert.equal(Number.isInteger(layout.truncatedTail), true);
		assert.equal(layout.truncatedTail, 3);

		fs.writeFileSync(file, JSON.stringify({ maxWidgetLines: 0 }));
		config.invalidateConfigCache();
		assert.equal(config.getMaxWidgetLines(), 0);

		fs.writeFileSync(file, JSON.stringify({ maxWidgetLines: 2 }));
		config.invalidateConfigCache();
		assert.equal(config.getMaxWidgetLines(), config.DEFAULT_MAX_WIDGET_LINES);
	} finally {
		restore();
	}
});

test("loadConfig caches within TTL and deduplicates invalid-JSON warnings", () => {
	const { file, restore } = withConfig({ maxWidgetLines: 6 });
	const warnings = [];
	const origWarn = console.warn;
	console.warn = (msg) => warnings.push(String(msg));
	try {
		const first = config.loadConfig();
		const second = config.loadConfig();
		assert.equal(first, second, "same cached object within TTL");

		fs.writeFileSync(file, "{bad json");
		config.invalidateConfigCache();
		config.loadConfig();
		config.invalidateConfigCache();
		config.loadConfig();
		assert.equal(warnings.length, 1, "identical invalid JSON warns only once");

		fs.writeFileSync(file, "{other bad json");
		config.invalidateConfigCache();
		config.loadConfig();
		assert.equal(warnings.length, 2, "distinct invalid JSON warns again");
	} finally {
		console.warn = origWarn;
		restore();
	}
});

test("isValidCollapseKeySpec and resolveCollapseKey enforce pi-tui KeyId grammar", () => {
	assert.equal(config.isValidCollapseKeySpec("ctrl+shift+t"), true);
	assert.equal(config.isValidCollapseKeySpec("alt+f12"), true);
	assert.equal(config.isValidCollapseKeySpec("ctrl+]"), true);
	assert.equal(config.isValidCollapseKeySpec("ctr+]"), false);
	assert.equal(config.isValidCollapseKeySpec("ctrl+ctrl+t"), false);
	assert.equal(config.isValidCollapseKeySpec("ctrl++t"), false);
	assert.equal(config.isValidCollapseKeySpec(""), false);

	const { file, restore } = withConfig({ collapseKey: " OFF " });
	try {
		assert.equal(config.resolveCollapseKey(), "off");
		fs.writeFileSync(file, JSON.stringify({ collapseKey: "ctr+]" }));
		config.invalidateConfigCache();
		assert.equal(config.resolveCollapseKey(), config.DEFAULT_COLLAPSE_KEY);
	} finally {
		restore();
	}
});

test("guidance is all-or-nothing per field", () => {
	assert.deepEqual(config.validateGuidanceFields(undefined), {});
	assert.deepEqual(config.validateGuidanceFields({ promptSnippet: "  " }), {});
	assert.deepEqual(config.validateGuidanceFields({ promptGuidelines: [] }), {});
	assert.deepEqual(config.validateGuidanceFields({ promptGuidelines: ["a", ""] }), {});
	assert.deepEqual(config.validateGuidanceFields({ promptGuidelines: ["a", "b"] }), {
		promptGuidelines: ["a", "b"],
	});
});

// ---------------------------------------------------------------------------
// Pure reducer, selectors & double-encoded params
// ---------------------------------------------------------------------------

test("selectIsBatchCompleted requires >=1 completed and zero active tasks", () => {
	assert.equal(selectors.selectIsBatchCompleted(stateWith([])), false);
	assert.equal(selectors.selectIsBatchCompleted(stateWith([{ status: "deleted" }])), false);
	assert.equal(
		selectors.selectIsBatchCompleted(stateWith([{ status: "completed" }, { status: "pending" }])),
		false,
	);
	assert.equal(
		selectors.selectIsBatchCompleted(stateWith([{ status: "completed" }, { status: "in_progress" }])),
		false,
	);
	assert.equal(
		selectors.selectIsBatchCompleted(stateWith([{ status: "deleted" }, { status: "completed" }])),
		true,
	);
});

test("retireCompletedTasks resets numbering on full sweep and prunes older items when keepCompleted > 0", () => {
	const state = stateWith([
		{ status: "completed", subject: "one" },
		{ status: "completed", subject: "two" },
		{ status: "completed", subject: "three" },
	]);
	const keptTwo = reducer.retireCompletedTasks(state, 2);
	assert.deepEqual(
		keptTwo.tasks.map((t) => ({ id: t.id, status: t.status })),
		[
			{ id: 2, status: "completed" },
			{ id: 3, status: "completed" },
		],
	);
	assert.equal(keptTwo.nextId, 4);
	assert.equal(reducer.retireCompletedTasks(keptTwo, 2), keptTwo, "no-op returns same reference");

	const sweptAll = reducer.retireCompletedTasks(state, 0);
	assert.deepEqual(sweptAll, { tasks: [], nextId: 1 });
	assert.equal(reducer.retireCompletedTasks(sweptAll, 0), sweptAll, "already empty returns same reference");
});

test("reducer enforces state transitions and prepareTodoArguments decodes stringified arrays", () => {
	const state = stateWith([{ status: "completed" }]);
	const rejected = reducer.applyTaskMutation(state, "update", { id: 1, status: "in_progress" });
	assert.equal(rejected.op.kind, "error");
	assert.match(rejected.op.message, /illegal transition completed/);

	const decoded = normalize.prepareTodoArguments({
		action: "create",
		tasks: JSON.stringify([JSON.stringify({ subject: "from string" })]),
	});
	assert.deepEqual(decoded.tasks, [{ subject: "from string" }]);

	const decodedUpdates = normalize.prepareTodoArguments({
		action: "update",
		updates: JSON.stringify([JSON.stringify({ id: 1, status: "in_progress" })]),
	});
	assert.deepEqual(decodedUpdates.updates, [{ id: 1, status: "in_progress" }]);

	const decodedIds = normalize.prepareTodoArguments({
		action: "delete",
		ids: JSON.stringify([1, 2]),
	});
	assert.deepEqual(decodedIds.ids, [1, 2]);
});

test("replayFromBranch prefers pi-cc-todo-state custom entries over stale toolResult messages", () => {
	const oldSnapshot = {
		action: "create",
		params: {},
		tasks: [{ id: 1, subject: "old", status: "pending" }],
		nextId: 2,
	};
	const authoritative = {
		action: "update",
		params: {},
		tasks: [{ id: 1, subject: "old", status: "completed" }],
		nextId: 2,
	};
	// Parallel tool batches can append a read-only toolResult message_end AFTER
	// a codemode custom entry; custom entries must still win.
	const replayed = replay.replayFromBranch({
		sessionManager: {
			getBranch: () => [
				{ type: "custom", customType: "pi-cc-todo-state", data: authoritative },
				{ type: "message", message: { role: "toolResult", toolName: "todo", details: oldSnapshot } },
			],
		},
	});
	assert.equal(replayed.tasks[0].status, "completed");
});

// ---------------------------------------------------------------------------
// End-to-end lifecycle tests (`index.ts` + `TodoOverlay`)
// ---------------------------------------------------------------------------

async function setupExtension() {
	const h = createExtensionHarness();
	initExtension(h.pi, async () => overlayMod);
	await h.emit("session_start", { reason: "startup" });
	return h;
}

async function todos(h, args) {
	await h.commands.get("todos").handler(args, h.makeCtx());
	return h.notifications.at(-1).message;
}

test("/todos completes subcommands via Pi without running the command", async () => {
	const h = await setupExtension();
	const { CombinedAutocompleteProvider } = await import(findPiInstall().piTui);
	const provider = new CombinedAutocompleteProvider([{ name: "todos", ...h.commands.get("todos") }], process.cwd());
	const suggest = line => provider.getSuggestions([line], 0, line.length, { signal: new AbortController().signal });
	const all = await suggest("/todos ");
	assert.ok(all, "expected /todos subcommand suggestions");
	assert.deepEqual(all.items.map(i => i.value), ["archive", "unresolved", "restore"]);
	assert.ok(all.items.every(i => i.description && i.label === i.value));
	const line = "/todos ar";
	const match = await suggest(line);
	assert.deepEqual(match.items.map(i => i.value), ["archive"]);
	assert.deepEqual(provider.applyCompletion([line], 0, line.length, match.items[0], match.prefix).lines, ["/todos archive"]);
	assert.equal(await suggest("/todos unknown"), null);
	assert.equal(await suggest("/todos archive "), null);
	assert.equal(await suggest("/todos restore "), null);
	assert.deepEqual(h.branch, []);
	assert.deepEqual(h.notifications, []);
	assert.match(await todos(h, ""), /No todos/);
});

test("restore completion reads only outstanding IDs on the live, restorable branch", async () => {
	const h = await setupExtension();
	const complete = h.commands.get("todos").getArgumentCompletions;
	await h.callTodo({ action: "create", subject: "private task" });
	const restore = (await todos(h, "archive")).match(/restore [\w-]+/)[0];
	const archived = structuredClone(h.branch);
	const items = await complete("restore ");
	assert.deepEqual(items.map(i => i.value), [restore]);
	assert.doesNotMatch(JSON.stringify(items), /private task/);
	assert.deepEqual(await complete(restore.slice(0, 15)), items);
	assert.equal(await complete("restore invalid"), null);
	assert.equal(await complete(`${restore} extra`), null);
	assert.deepEqual(h.branch, archived);
	h.setIdle(false);
	assert.equal(await complete("restore "), null);
	h.setIdle(true);
	h.branch.length = 0; // An empty sibling branch must not inherit the previous IDs.
	await h.emit("session_tree");
	assert.equal(await complete("restore "), null);
	h.branch.splice(0, h.branch.length, ...archived);
	await h.emit("session_tree");
	assert.deepEqual(await complete("restore "), items);
	await todos(h, restore);
	assert.equal(await complete("restore "), null);
	await todos(h, "archive");
	const next = await complete("restore ");
	assert.equal(next.length, 1);
	assert.notEqual(next[0].value, restore);
	const { writeToken } = (await h.callTodo({ action: "list" })).details;
	await h.callTodo({ action: "create", subject: "active", writeToken });
	assert.equal(await complete("restore "), null);
});

test("restore suggestions fail closed without a valid foreground session", async () => {
	const h = createExtensionHarness();
	let manager;
	h.pi.on("session_start", (_event, ctx) => { manager = ctx.sessionManager; });
	initExtension(h.pi, async () => overlayMod);
	const complete = h.commands.get("todos").getArgumentCompletions;
	assert.equal(await complete("restore "), null);
	await h.emit("session_start");
	await h.callTodo({ action: "create", subject: "private" });
	await todos(h, "archive");
	assert.equal((await complete("restore ")).length, 1);
	await h.emit("session_start", {}, { sid: "other-ui" });
	assert.equal(await complete("restore "), null);
	await h.emit("session_start", { reason: "reload" });
	assert.equal((await complete("restore ")).length, 1);
	const original = manager.getSessionId;
	manager.getSessionId = () => "another-session";
	assert.equal(await complete("restore "), null);
	manager.getSessionId = original;
	manager.getBranch = () => { throw new Error("stale after session replacement"); };
	assert.equal(await complete("restore "), null);
	await h.emit("session_shutdown");
	assert.equal(await complete("restore "), null);
	await h.emit("session_start", {}, { hasUI: false, sid: "child" });
	assert.equal(await complete("restore "), null);
	assert.equal((await complete("un"))[0].value, "unresolved");
});

test("archive is explicit, branch-local and restores the entire dependency graph exactly once", async () => {
	const h = await setupExtension();
	await h.callTodo({ action: "create", subject: "approval", metadata: { blocked: "sign-off" } });
	await h.callTodo({ action: "create", subject: "ship", blockedBy: [1], owner: "ops" });
	await h.callTodo({ action: "create", subject: "finished" });
	const original = await h.callTodo({ action: "update", id: 3, status: "completed" });
	const before = structuredClone(h.branch);
	await h.emit("agent_settled", { aborted: false });
	await h.emit("agent_start");
	assert.deepEqual(h.branch, before);
	assert.match(await todos(h, "archive"), /archived/i);
	assert.deepEqual((await h.callTodo({ action: "list" })).details.tasks, []);
	const archived = structuredClone(h.branch);
	h.branch.splice(0, h.branch.length, ...before);
	await h.emit("session_tree");
	assert.match(await todos(h, "unresolved"), /no archived/i);
	h.branch.splice(0, h.branch.length, ...archived);
	await h.emit("session_tree");
	await h.emit("session_compact");
	await h.emit("session_start", { reason: "reload" });
	const summary = await todos(h, "unresolved");
	assert.match(summary, /approval[\s\S]*ship/);
	assert.doesNotMatch(summary, /finished/);
	const restore = summary.match(/restore [\w-]+/)[0];
	assert.match(await todos(h, restore), /restored/i);
	assert.deepEqual((await h.callTodo({ action: "list" })).details.tasks, original.details.tasks);
	await h.emit("session_compact");
	assert.match(await todos(h, "unresolved"), /no archived/i);
	assert.match(await todos(h, restore), /not found|not empty/i);
});

test("guarded batches reject late and unscoped writes even after restore and ID reuse", async () => {
	const h = await setupExtension();
	await h.callTodo({ action: "create", subject: "old" });
	await todos(h, "archive");
	const list = () => h.callTodo({ action: "list" });
	const first = (await list()).details;
	assert.ok(first.batchId && first.writeToken);
	const made = await h.callTodo({ action: "create", subject: "middle", writeToken: first.writeToken });
	assert.equal(made.details.tasks[0].id, 1);
	assert.equal(made.details.batchId, first.batchId);
	const restore = (await todos(h, "unresolved")).match(/restore [\w-]+/)[0];
	assert.match(await todos(h, restore), /not empty/i);
	await todos(h, "archive");
	const current = (await list()).details;
	assert.notEqual(current.batchId, first.batchId);
	const created = await h.callTodo({ action: "create", subject: "new", writeToken: current.writeToken });
	await h.emit("session_start", { reason: "reload" });
	const count = () => h.branch.filter(e => e.type === "custom").length;
	const before = count();
	for (const mutation of [
		{ action: "update", id: 1, status: "completed" }, { action: "delete", ids: [1] },
		{ action: "update", updates: [{ id: 1, subject: "wrong" }] }, { action: "clear" },
		{ action: "create", subject: "late" },
	]) {
		for (const writeToken of [undefined, made.details.writeToken, current.writeToken]) {
			const rejected = await h.callTodo({ ...mutation, writeToken });
			assert.match(rejected.details.error, /writeToken/);
		}
	}
	assert.equal(count(), before);
	assert.equal((await list()).details.tasks[0].subject, "new");
	await h.callTodo({ action: "clear", writeToken: created.details.writeToken });
	assert.notEqual((await list()).details.batchId, current.batchId);
	await todos(h, restore);
	const restored = await list();
	assert.equal(restored.details.tasks[0].subject, "old");
	assert.notEqual(restored.details.batchId, first.batchId);
	assert.match(restored.content[0].text, new RegExp(restored.details.writeToken));
	const done = await h.callTodo({ action: "update", id: 1, status: "completed", writeToken: restored.details.writeToken });
	assert.equal(done.details.tasks[0].status, "completed");
	await h.emit("agent_settled", { aborted: false });
	await h.emit("agent_start");
	const retired = await list();
	assert.deepEqual(retired.details.tasks, []);
	assert.ok(retired.details.batchId && retired.details.batchId !== restored.details.batchId);
	assert.match(await todos(h, "unresolved"), /middle/);
});

test("divergent branches cannot apply a delayed delete to a different task with the same ID", async () => {
	const h = await setupExtension();
	await h.callTodo({ action: "create", subject: "initial" });
	await todos(h, "archive");
	const base = structuredClone(h.branch);
	const empty = (await h.callTodo({ action: "list" })).details;
	const create = subject => h.callTodo({ action: "create", subject, writeToken: empty.writeToken });
	const a = await create("branch A");
	h.branch.splice(0, h.branch.length, ...base);
	await h.emit("session_tree");
	const b = await create("branch B");
	assert.equal(a.details.tasks[0].id, b.details.tasks[0].id);
	assert.equal(a.details.batchId, b.details.batchId);
	assert.notEqual(a.details.writeToken, b.details.writeToken);
	const late = await h.callTodo({ action: "delete", id: 1, writeToken: a.details.writeToken });
	assert.match(late.details.error, /writeToken/);
	assert.equal((await h.callTodo({ action: "list" })).details.tasks[0].subject, "branch B");
});

test("archive rejects busy sessions and failed persistence never clears active work", async () => {
	const h = await setupExtension();
	await h.callTodo({ action: "create", subject: "keep" });
	h.setIdle(false);
	assert.match(await todos(h, "archive"), /idle/i);
	h.setIdle(true);
	h.pi.appendEntry = () => { throw new Error("disk full"); };
	await assert.rejects(todos(h, "archive"), /disk full/);
	assert.equal((await h.callTodo({ action: "list" })).details.tasks[0].subject, "keep");
	assert.match(await todos(h, "unresolved"), /no archived/i);
});

test("only the call that commits a status change returns a transient integration receipt", async () => {
	const h = await setupExtension();
	const cue = result => result.details.piCcTodoTransition;
	await h.callTodo({ action: "create", tasks: [{ subject: "one" }, { subject: "two" }] });
	const started = await h.callTodo({ action: "update", id: 1, status: "in_progress" });
	assert.deepEqual(cue(started), { version: 1, id: 1, fromStatus: "pending", toStatus: "in_progress", batchCompleted: false });
	assert.equal(cue(await h.callTodo({ action: "update", id: 1, status: "in_progress" })), undefined);
	assert.equal(cue(await h.callTodo({ action: "update", id: 1, subject: "new name" })), undefined);
	assert.equal(cue(await h.callTodo({ action: "list" })), undefined);
	const first = await h.callTodo({ action: "update", id: 1, status: "completed" });
	assert.deepEqual(cue(first), { version: 1, id: 1, fromStatus: "in_progress", toStatus: "completed", batchCompleted: false });
	const finished = await h.callTodo({ action: "update", id: 2, status: "completed" });
	assert.deepEqual(cue(finished), { version: 1, id: 2, fromStatus: "pending", toStatus: "completed", batchCompleted: true });
	assert.equal(cue(await h.callTodo({ action: "update", id: 2, status: "completed" })), undefined);
	assert.equal(cue(await h.callTodo({ action: "update", id: 2, status: "in_progress" })), undefined);

	// Batch updates[] emits one v1 receipt prioritizing completion over start, and batchCompleted when finishing all.
	await h.callTodo({ action: "clear" });
	await h.callTodo({ action: "create", tasks: [{ subject: "a" }, { subject: "b" }, { subject: "c" }] });
	const batchStart = await h.callTodo({
		action: "update",
		updates: [
			{ id: 1, status: "in_progress" },
			{ id: 2, status: "in_progress" },
		],
	});
	assert.deepEqual(cue(batchStart), { version: 1, id: 2, fromStatus: "pending", toStatus: "in_progress", batchCompleted: false });
	const batchSwitch = await h.callTodo({
		action: "update",
		updates: [
			{ id: 1, status: "completed" },
			{ id: 3, status: "in_progress" },
		],
	});
	assert.deepEqual(cue(batchSwitch), { version: 1, id: 1, fromStatus: "in_progress", toStatus: "completed", batchCompleted: false });
	assert.equal(cue(await h.callTodo({ action: "update", updates: [{ id: 2, activeForm: "working" }] })), undefined);
	const batchFinish = await h.callTodo({
		action: "update",
		updates: [
			{ id: 2, status: "completed" },
			{ id: 3, status: "completed" },
		],
	});
	assert.deepEqual(cue(batchFinish), { version: 1, id: 3, fromStatus: "in_progress", toStatus: "completed", batchCompleted: true });

	// Creating tasks with initial status "in_progress" emits a pending→in_progress start receipt; pending-only emits undefined.
	await h.callTodo({ action: "clear" });
	const createdPendingOnly = await h.callTodo({ action: "create", tasks: [{ subject: "wait" }] });
	assert.equal(cue(createdPendingOnly), undefined);
	await h.callTodo({ action: "clear" });
	const createdActive = await h.callTodo({
		action: "create",
		tasks: [{ subject: "start now", status: "in_progress" }, { subject: "next" }],
	});
	assert.deepEqual(cue(createdActive), { version: 1, id: 1, fromStatus: "pending", toStatus: "in_progress", batchCompleted: false });
	await h.callTodo({
		action: "update",
		updates: [
			{ id: 1, status: "completed" },
			{ id: 2, status: "completed" },
		],
	});

	const snapshots = h.branch.filter(entry => entry.type === "custom" && entry.customType === "pi-cc-todo-state");
	assert(snapshots.length > 0 && snapshots.every(entry => entry.data.piCcTodoTransition === undefined));
	assert.deepEqual(snapshots.at(-1).data.tasks.map(task => task.status), ["completed", "completed"]);
});

test("unfinished multi-turn batch keeps full Todos (2/4) progress across runs", async () => {
	const { restore } = withConfig({ clearCompletedOnNewBatch: true, keepCompleted: 0 });
	try {
		const h = await setupExtension();
		await h.emit("agent_start");
		await h.callTodo({
			action: "create",
			tasks: [{ subject: "step 1" }, { subject: "step 2" }, { subject: "step 3" }, { subject: "step 4" }],
		});
		await h.callTodo({ action: "update", id: 1, status: "completed" });
		await h.callTodo({ action: "update", id: 2, status: "completed" });
		await h.callTodo({ action: "update", id: 3, status: "in_progress", activeForm: "coding step 3" });
		await h.emit("agent_settled", { aborted: false });

		// Run 2 begins while steps 3 & 4 are still unfinished: 2/4 MUST stay intact.
		await h.emit("agent_start");
		const lines = h.renderOverlay();
		assert.ok(lines[0].includes("Todos (2/4)"), `expected Todos (2/4), got: ${lines[0]}`);

		// #2 is still completed (not deleted), so linking #4 blockedBy #2 succeeds.
		const link = await h.callTodo({ action: "update", id: 4, addBlockedBy: [2] });
		assert.equal(link.details.error, undefined);

		// Finishing #3 and #4 completes the batch (4/4 stays on screen once settled).
		await h.callTodo({ action: "update", id: 3, status: "completed" });
		await h.callTodo({ action: "update", id: 4, status: "completed" });
		await h.emit("agent_settled", { aborted: false });
		assert.ok(h.renderOverlay()[0].includes("Todos (4/4)"));

		// Run 3 begins: NOW the finished batch (even with blockedBy deps) clears cleanly and resets nextId to 1.
		await h.emit("agent_start");
		assert.equal(h.renderOverlay(), undefined);
		const listed = await h.callTodo({ action: "list", includeDeleted: true });
		assert.deepEqual(listed.details.tasks, []);
		assert.equal(listed.details.nextId, 1);

		const fresh = await h.callTodo({ action: "create", subject: "fresh batch task" });
		assert.equal(fresh.details.tasks[0].id, 1);
	} finally {
		restore();
	}
});

test("keepCompleted: 2 keeps the last two finished tasks visible on the overlay", async () => {
	const { restore } = withConfig({ clearCompletedOnNewBatch: true, keepCompleted: 2 });
	try {
		const h = await setupExtension();
		await h.emit("agent_start");
		await h.callTodo({
			action: "create",
			tasks: [{ subject: "first" }, { subject: "second" }, { subject: "third" }],
		});
		await h.callTodo({ action: "update", id: 1, status: "completed" });
		await h.callTodo({ action: "update", id: 2, status: "completed" });
		await h.callTodo({ action: "update", id: 3, status: "completed" });
		await h.emit("agent_settled", { aborted: false });

		await h.emit("agent_start");
		const lines = h.renderOverlay();
		assert.ok(lines, "overlay stays registered for the 2-task trail");
		assert.ok(lines[0].includes("Todos (2/2)"), `expected Todos (2/2), got: ${lines[0]}`);
		assert.equal(lines.some((l) => l.includes("first")), false);
		assert.equal(lines.some((l) => l.includes("second")), true);
		assert.equal(lines.some((l) => l.includes("third")), true);
	} finally {
		restore();
	}
});

test("clearCompletedOnNewBatch: false keeps completed tasks on the overlay across runs", async () => {
	const { restore } = withConfig({ clearCompletedOnNewBatch: false });
	try {
		const h = await setupExtension();
		await h.emit("agent_start");
		await h.callTodo({ action: "create", subject: "keep me" });
		await h.callTodo({ action: "update", id: 1, status: "completed" });
		await h.emit("agent_settled", { aborted: false });

		await h.emit("agent_start");
		const lines = h.renderOverlay();
		assert.ok(lines?.[0].includes("Todos (1/1)"));
	} finally {
		restore();
	}
});

test("session_compact never resurrects retired tasks and preserves in-progress batches", async () => {
	const { restore } = withConfig({ clearCompletedOnNewBatch: true, keepCompleted: 0 });
	try {
		const h = await setupExtension();
		await h.emit("agent_start");
		await h.callTodo({ action: "create", subject: "batch 1" });
		await h.callTodo({ action: "update", id: 1, status: "completed" });
		await h.emit("agent_settled", { aborted: false });

		// Next run retires batch 1 (resetting nextId to 1) and starts batch 2 (1/2 completed).
		await h.emit("agent_start");
		const batch2 = await h.callTodo({ action: "create", tasks: [{ subject: "b2-1" }, { subject: "b2-2" }] });
		assert.deepEqual(
			batch2.details.tasks.map((t) => t.id),
			[1, 2],
		);
		await h.callTodo({ action: "update", id: 1, status: "completed" });
		await h.emit("session_compact");

		const lines = h.renderOverlay();
		assert.ok(lines[0].includes("Todos (1/2)"));
		assert.equal(lines.some((l) => l.includes("batch 1")), false);
	} finally {
		restore();
	}
});

test("session_tree and idle reload resync retirementPending to the active branch", async () => {
	const { restore } = withConfig({ clearCompletedOnNewBatch: true, keepCompleted: 0 });
	try {
		const h = await setupExtension();
		// Branch A finishes a batch -> retirementPending is armed.
		await h.emit("agent_start");
		await h.callTodo({ action: "create", subject: "branch A done" });
		await h.callTodo({ action: "update", id: 1, status: "completed" });
		await h.emit("agent_settled", { aborted: false });

		// Switch via /tree to Branch B where #1 is completed and #2 is still pending (1/2).
		h.branch.length = 0;
		h.branch.push({
			type: "custom",
			customType: "pi-cc-todo-state",
			data: {
				action: "update",
				params: {},
				tasks: [
					{ id: 1, subject: "branch B done", status: "completed" },
					{ id: 2, subject: "branch B todo", status: "pending" },
				],
				nextId: 3,
			},
		});
		await h.emit("session_tree");
		assert.ok(h.renderOverlay()[0].includes("Todos (1/2)"));
		assert.equal(h.renderOverlay().some((l) => l.includes("branch B done")), true);

		// Starting a run on Branch B must NOT sweep #1 (retirementPending was cleared on /tree).
		await h.emit("agent_start");
		assert.ok(h.renderOverlay()[0].includes("Todos (1/2)"));

		// A background child session does not hijack the foreground overlay.
		await h.emit("session_start", { reason: "startup" }, { sid: "child-session" });
		assert.ok(h.renderOverlay()[0].includes("Todos (1/2)"));

		// Shutting down the foreground releases ownership so `/reload` or `pi -c`
		// resume onto an already-finished branch claims the overlay and arms
		// retirement at idle for the next `agent_start`.
		await h.emit("session_shutdown");
		assert.equal(h.renderOverlay(), undefined);

		const resumed = createExtensionHarness({ sessionId: "resumed-session", idle: true });
		resumed.branch.push({
			type: "custom",
			customType: "pi-cc-todo-state",
			data: {
				action: "update",
				params: {},
				tasks: [{ id: 1, subject: "finished yesterday", status: "completed" }],
				nextId: 2,
			},
		});
		initExtension(resumed.pi, async () => overlayMod);
		await resumed.emit("session_start", { reason: "resume" });
		assert.ok(resumed.renderOverlay()[0].includes("Todos (1/1)"));

		await resumed.emit("agent_start");
		assert.equal(resumed.renderOverlay(), undefined);
		const afterRetire = await resumed.callTodo({ action: "list", includeDeleted: true });
		assert.deepEqual(afterRetire.details.tasks, []);
		assert.equal(afterRetire.details.nextId, 1);
	} finally {
		restore();
	}
});

test("post-discovery nudge fires once after two non-todo tool turns and stays silent otherwise", async () => {
	const h = await setupExtension();
	const makeMessages = () => [
		{ role: "user", content: [{ type: "text", text: "analyze repo" }] },
		{ role: "toolResult", toolName: "read", content: [{ type: "text", text: "file body" }], isError: false },
	];

	await h.emit("agent_start");
	// Turn 1 & Turn 2 (toolTurns 0 -> 1): no nudge yet.
	assert.equal(await h.emit("context", { messages: makeMessages() }), undefined);
	await h.emit("turn_end", { turnIndex: 0, toolResults: [{ role: "toolResult" }] });
	assert.equal(await h.emit("context", { messages: makeMessages() }), undefined);
	await h.emit("turn_end", { turnIndex: 1, toolResults: [{ role: "toolResult" }] });

	// Turn 3 (toolTurns === 2): fires once ephemerally without mutating input array.
	const turn3Input = makeMessages();
	const nudged = await h.emit("context", { messages: turn3Input });
	assert.ok(nudged?.messages, "expected ephemeral nudge on turn 3");
	assert.equal(turn3Input[1].content.length, 1, "original message array untouched");
	assert.match(nudged.messages[1].content.at(-1).text, /<system-reminder>[\s\S]*todo\(action:"create"\)/);

	// Turn 4: never repeats in the same run.
	await h.emit("turn_end", { turnIndex: 2, toolResults: [{ role: "toolResult" }] });
	assert.equal(await h.emit("context", { messages: makeMessages() }), undefined);
	await h.emit("agent_settled", { aborted: false });

	// Next run: calling todo on turn 1 suppresses the turn-3 nudge completely.
	await h.emit("agent_start");
	await h.callTodo({ action: "create", subject: "already planned" });
	await h.emit("turn_end", { turnIndex: 0, toolResults: [{ role: "toolResult" }] });
	await h.emit("turn_end", { turnIndex: 1, toolResults: [{ role: "toolResult" }] });
	assert.equal(await h.emit("context", { messages: makeMessages() }), undefined);
});

test("post-discovery nudge ignores retained completed tasks and respects Pi's active tools", async () => {
	const { restore } = withConfig({ keepCompleted: 1 });
	try {
		const h = await setupExtension();
		const toolResults = [{ role: "toolResult", toolName: "read", content: [{ type: "text", text: "file body" }] }];
		const discover = async () => {
			for (const turnIndex of [0, 1]) await h.emit("turn_end", { turnIndex, toolResults });
		};

		await h.emit("agent_start");
		await h.callTodo({ action: "create", subject: "Previous request" });
		await h.callTodo({ action: "update", id: 1, status: "completed" });
		await h.emit("agent_settled", { aborted: false });

		await h.emit("agent_start");
		await discover();
		h.pi.getActiveTools = () => ["read"];
		assert.equal(await h.emit("context", { messages: toolResults }), undefined);
		h.pi.getActiveTools = () => ["read", "todo"];
		const nudged = await h.emit("context", { messages: toolResults });
		assert.match(nudged?.messages[0].content.at(-1).text, /todo\(action:"create"\)/);
		assert.ok(h.renderOverlay()[0].includes("Todos (1/1)"));

		await h.callTodo({ action: "create", subject: "Unfinished request" });
		await h.emit("agent_settled", { aborted: false });
		await h.emit("agent_start");
		await discover();
		assert.equal(await h.emit("context", { messages: toolResults }), undefined);
	} finally {
		restore();
	}
});

test("todo tool metadata and default guidelines stay within a minimalist Pi token budget", () => {
	const { restore } = withConfig({});
	try {
		const h = createExtensionHarness({ sessionId: "budget-check", idle: true });
		initExtension(h.pi, async () => overlayMod);
		const tool = h.tools.get("todo");
		const catalogSize = JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }).length;
		const guidelinesSize = (tool.promptGuidelines ?? []).join("\n").length;
		assert.ok(catalogSize <= 2700, `todo tool catalog too large: ${catalogSize} chars`);
		assert.ok(guidelinesSize <= 600, `todo promptGuidelines too large: ${guidelinesSize} chars`);
		assert.equal(tool.promptGuidelines.length, 3);
	} finally {
		restore();
	}
});
