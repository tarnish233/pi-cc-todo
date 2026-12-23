import assert from "node:assert/strict";
import test from "node:test";
import { createExtensionHarness, loadModule, withTodoConfig } from "./helpers.mjs";

const config = await loadModule("pi/config.ts");
const { ASK_USER_QUESTION_TIMEOUT_CONFIG } = await loadModule("pi/ask-user-question-timeout.ts");
const { default: initTodo } = await loadModule("index.ts");

test("todo supplies timeout settings on demand without registering the questionnaire tool", (t) => {
	const write = withTodoConfig(t);
	const { pi, tools } = createExtensionHarness();
	initTodo(pi);
	assert.deepEqual([...tools.keys()], ["todo"]);
	for (const [value, expected] of [
		[undefined, 300_000],
		["never", undefined],
		["60s", 60_000],
		["5m", 300_000],
		["10m", 600_000],
		["1m", 300_000],
		[300_000, 300_000],
	]) {
		write({ askUserQuestionTimeout: value });
		config.invalidateConfigCache();
		const query = {};
		pi.events.emit(ASK_USER_QUESTION_TIMEOUT_CONFIG, query);
		assert.equal(query.timeoutMs, expected);
		assert.equal(query.countdownSeconds, 30);
	}
});

test("countdown seconds accept non-negative integers and default to 30 for invalid values", (t) => {
	const write = withTodoConfig(t);
	for (const [value, expected] of [[0, 0], [15, 15], [90, 90], [-1, 30], [1.5, 30], ["15s", 30], [null, 30], [Number.MAX_SAFE_INTEGER + 1, 30]]) {
		write({ askUserQuestionCountdownSeconds: value });
		config.invalidateConfigCache();
		assert.deepEqual(config.resolveAskUserQuestionTiming(), { timeoutMs: 300_000, countdownSeconds: expected });
	}
});
