import assert from "node:assert/strict";
import { homedir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createExtensionHarness, findPiInstall, loadModule, makeJiti, withTodoConfig } from "./helpers.mjs";

const npmRoot = path.join(process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi", "agent"), "npm", "node_modules");
const ask = path.join(npmRoot, "@juicesharp", "rpiv-ask-user-question");
const install = findPiInstall();
const { TuiBase } = await import(pathToFileURL(path.join(install.root, "@earendil-works", "pi-tui", "dist", "tui.js")).href);
const { visibleWidth } = await import(pathToFileURL(install.piTui).href);
const { createEventBus } = await import(pathToFileURL(path.join(install.root, "@earendil-works", "pi-coding-agent", "dist", "core", "event-bus.js")).href);
const jiti = await makeJiti();
const { registerAskUserQuestionTool } = await jiti.import(path.join(ask, "ask-user-question.ts"));
const { renderAskResult } = await jiti.import(path.join(ask, "view", "transcript.ts"));
const { askUserCollapsedLines, askUserExpandedBody } = await jiti.import(path.join(npmRoot, "pi-cc-extensions", "extensions", "renderer", "tool", "ask-user-question.ts"));
const { registerAskUserQuestionTimeoutConfig } = await loadModule("pi/ask-user-question-timeout.ts");

const BLOCKED = "rpiv:ask-user:blocked";
const ANSWER = "rpiv:ask-user:answer";
const ANSWER_RESULT = "rpiv:ask-user:answer-result";
const ESC = "\x1b";
const DOWN = "\x1b[B";
const ENTER = "\r";
const bindings = { "tui.select.cancel": ESC, "tui.select.down": DOWN, "tui.select.confirm": ENTER };
const args = { questions: [{ question: "Which shape?", header: "Shape", options: [
	{ label: "Round (Recommended)", description: "A circle" },
	{ label: "Square", description: "Four sides" },
] }] };

function setup(t, setting, { withProvider = true, countdownSeconds } = {}) {
	withTodoConfig(t, { askUserQuestionTimeout: setting, askUserQuestionCountdownSeconds: countdownSeconds });
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
	t.mock.method(performance, "now", () => Date.now());
	const h = createExtensionHarness();
	h.ui.theme = { ...h.ui.theme, bg: (_slot, text) => text };
	const tui = new TuiBase({ rows: 38, columns: 100, hideCursor() {} });
	let redraws = 0;
	tui.requestRender = () => { redraws++; };
	tui.requestImmediateRender = () => {};
	h.pi.events = createEventBus();
	h.ui.onTerminalInput = (handler) => tui.addInputListener(handler);
	const active = new Set();
	const inbound = [];
	const verdicts = [];
	const mounts = [];
	const calls = [];
	h.pi.events.on(BLOCKED, ({ active: waiting, toolCallId }) => {
		if (waiting) active.add(toolCallId);
		else active.delete(toolCallId);
	});
	h.pi.events.on(ANSWER, (payload) => inbound.push(payload));
	h.pi.events.on(ANSWER_RESULT, (payload) => verdicts.push(payload));
	h.ui.custom = (factory, options) => new Promise((resolve, reject) => {
		const ready = mounts.shift();
		let handle;
		try {
			const keys = { matches: (data, id) => data === bindings[id] };
			const component = factory(tui, h.ui.theme, keys, (result) => {
				if (handle) handle.hide();
				else if (tui.getFocusedComponent() === component) tui.setFocus(null);
				resolve(result);
			});
			if (options.overlay) {
				handle = tui.showOverlay(component);
				options.onHandle?.(handle);
			} else tui.setFocus(component);
			ready.resolve({ component, overlay: options.overlay });
		} catch (error) {
			ready.reject(error);
			reject(error);
		}
	});
	if (withProvider) registerAskUserQuestionTimeoutConfig(h.pi);
	registerAskUserQuestionTool(h.pi);
	const tool = h.tools.get("ask_user_question");

	async function start(id) {
		const ready = Promise.withResolvers();
		mounts.push(ready);
		const result = tool.execute(id, args, undefined, undefined, h.makeCtx());
		calls.push(result);
		const mounted = await Promise.race([
			ready.promise,
			result.then((value) => assert.fail(`Questionnaire ended before mounting: ${JSON.stringify(value)}`)),
		]);
		return { result, ...mounted };
	}

	function answer(toolCallId, optionIndex) {
		h.pi.events.emit(ANSWER, { toolCallId, answers: [{ questionIndex: 0, optionIndexes: [optionIndex] }] });
	}

	t.after(async () => {
		for (const toolCallId of active) h.pi.events.emit(ANSWER, { toolCallId, cancel: true });
		await Promise.allSettled(calls);
	});
	return { h, tui, active, inbound, verdicts, tool, start, answer, redraws: () => redraws };
}

function countdown(questionnaire, width = 100) {
	return questionnaire.component.render(width).find((line) => line.includes("Closes in"))?.trim();
}

test("dismissing the foreground questionnaire does not disarm the untouched inline one", async (t) => {
	const { tui, start, active, inbound } = setup(t, "60s");
	const inline = await start("inline");
	const foreground = await start("foreground");
	assert.equal(inline.overlay, false);
	assert.equal(foreground.overlay, true);
	tui.handleTerminalInput(ESC);
	assert.deepEqual((await foreground.result).details, { answers: [], cancelled: true });
	t.mock.timers.tick(59_999);
	assert.deepEqual([...active], ["inline"]);
	t.mock.timers.tick(1);
	const result = await inline.result;
	assert.deepEqual(result.details, { answers: [], cancelled: false, timedOut: true, timeoutMs: 60_000 });
	assert.deepEqual(inbound, [], "the timer did not send a pretend cancellation");
});

test("separately opened countdowns stay independent and input hides only the active one", async (t) => {
	const { tui, start, active } = setup(t, "60s");
	const inline = await start("inline");
	t.mock.timers.tick(5_000);
	const foreground = await start("foreground");
	t.mock.timers.tick(25_000);
	assert.equal(countdown(inline), "Closes in 30s");
	assert.equal(countdown(foreground), undefined);
	t.mock.timers.tick(5_000);
	assert.equal(countdown(inline), "Closes in 25s");
	assert.equal(countdown(foreground), "Closes in 30s");
	tui.handleTerminalInput(DOWN);
	assert.equal(countdown(foreground), undefined);
	assert.equal(countdown(inline), "Closes in 25s");
	t.mock.timers.tick(25_000);
	assert.equal((await inline.result).details.timedOut, true);
	assert.deepEqual([...active], ["foreground"]);
	tui.handleTerminalInput(ENTER);
	const result = await foreground.result;
	assert.equal(result.details.answers[0].answer, "Square");
	assert.equal(result.details.timedOut, undefined);
});

test("default 5m shows the last 30 seconds, then leaves a distinct receipt in both renderers", async (t) => {
	const { h, tui, start, active, redraws } = setup(t);
	const waiting = await start("default");
	tui.handleTerminalInput("\x1b[O"); // A terminal focus report is not questionnaire activity.
	assert.equal(countdown(waiting), undefined);
	const rows = waiting.component.render(100).length;
	const initialRedraws = redraws();
	t.mock.timers.tick(269_999);
	assert.equal(countdown(waiting), undefined);
	assert.equal(redraws(), initialRedraws, "quiet period did not schedule redraws");
	t.mock.timers.tick(1);
	assert.equal(redraws(), initialRedraws + 1);
	assert.equal(countdown(waiting), "Closes in 30s");
	assert.equal(waiting.component.render(100).length, rows, "footer height stayed stable");
	assert.equal(countdown(waiting, 24), "Closes in 30s");
	assert.ok(waiting.component.render(24).every((line) => visibleWidth(line) <= 24));
	t.mock.timers.tick(2_550); // A late callback still uses the original deadline.
	assert.equal(countdown(waiting), "Closes in 28s");
	t.mock.timers.tick(450);
	assert.equal(countdown(waiting), "Closes in 27s");
	t.mock.timers.tick(26_999);
	assert.equal(countdown(waiting), "Closes in 1s");
	assert.equal(active.has("default"), true);
	t.mock.timers.tick(1);
	const result = await waiting.result;
	assert.deepEqual(result.details, { answers: [], cancelled: false, timedOut: true, timeoutMs: 300_000 });
	assert.match(result.content[0].text, /timed out after 5m\. No answer was recorded\./);
	assert.match(result.content[0].text, /not user approval or a decline/);
	const expected = "Timed out — no answer";
	const theme = h.ui.theme;
	const replayed = JSON.parse(JSON.stringify(result));
	assert.deepEqual(renderAskResult(replayed, args, theme, { expanded: false, isError: false }).render(100), [`– ${expected}`]);
	assert.equal(askUserCollapsedLines({ result: replayed, theme, isError: false, width: 100 }).join("").trim(), expected);
	assert.equal(askUserExpandedBody(replayed), expected);
	assert.equal(askUserExpandedBody({ details: { answers: [], cancelled: true } }), "Declined");
});

test("a custom countdown length starts at its configured boundary", async (t) => {
	const { start } = setup(t, "60s", { countdownSeconds: 12 });
	const waiting = await start("custom");
	t.mock.timers.tick(47_999);
	assert.equal(countdown(waiting), undefined);
	t.mock.timers.tick(1);
	assert.equal(countdown(waiting), "Closes in 12s");
	t.mock.timers.tick(12_000);
	assert.equal((await waiting.result).details.timeoutMs, 60_000);
});

test("zero hides only the countdown and a window longer than the timeout shows from the start", async (t) => {
	for (const [seconds, initial] of [[0, undefined], [90, "Closes in 60s"]]) {
		await t.test(String(seconds), async (subtest) => {
			const { start } = setup(subtest, "60s", { countdownSeconds: seconds });
			const waiting = await start("window");
			assert.equal(countdown(waiting), initial);
			subtest.mock.timers.tick(59_999);
			assert.equal(countdown(waiting), seconds === 0 ? undefined : "Closes in 1s");
			subtest.mock.timers.tick(1);
			assert.equal((await waiting.result).details.timedOut, true);
		});
	}
});

test("never and an absent config provider leave questionnaires untimed", async (t) => {
	for (const withProvider of [true, false]) {
		await t.test(withProvider ? "never" : "no provider", async (subtest) => {
			const { start, answer, active } = setup(subtest, "never", { withProvider });
			const waiting = await start("wait");
			subtest.mock.timers.tick(3_600_000);
			assert.equal(active.has("wait"), true);
			assert.equal(countdown(waiting), undefined);
			answer("wait", 1);
			assert.equal((await waiting.result).details.answers[0].answer, "Square");
		});
	}
});

test("an external answer or the deadline can win once, and shutdown clears outstanding timers", async (t) => {
	const { h, start, active, answer, verdicts } = setup(t, "60s");
	const first = await start("remote-first");
	t.mock.timers.tick(59_999);
	answer("remote-first", 1);
	assert.equal((await first.result).details.answers[0].answer, "Square");
	t.mock.timers.tick(1);

	const second = await start("deadline-first");
	t.mock.timers.tick(60_000);
	answer("deadline-first", 1);
	assert.equal(verdicts.at(-1).code, "not_found");
	assert.equal((await second.result).details.timedOut, true);

	const third = await start("shutdown");
	await h.emit("session_shutdown");
	t.mock.timers.tick(600_000);
	assert.deepEqual([...active], ["shutdown"]);
	answer("shutdown", 1);
	assert.equal((await third.result).details.timedOut, undefined);
});

test("RPC dialogs still await an explicit answer", async (t) => {
	const { h, tool, active } = setup(t, "60s");
	const selection = Promise.withResolvers();
	h.ui.select = () => selection.promise;
	h.ui.input = () => assert.fail("RPC should not open a text input");
	const waiting = tool.execute("rpc", args, undefined, undefined, h.makeCtx({ mode: "rpc" }));
	try {
		t.mock.timers.tick(600_000);
		assert.equal(active.has("rpc"), true);
	} finally {
		selection.resolve("2");
	}
	const result = await waiting;
	assert.equal(result.details.answers[0].answer, "Square");
	assert.equal(result.details.timedOut, undefined);
});
