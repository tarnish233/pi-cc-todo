/**
 * todo tool + /todos command — thin registration shell.
 *
 * Tool/command identity, schema, types, reducer, store, replay, response
 * envelope, selectors, and view formatters live in the layered modules under
 * `tool/`, `state/`, and `view/`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadConfig, validateGuidanceFields } from "./config.ts";
import { formatStatusLabel, t } from "./state/labels.ts";
import { selectIsBatchCompleted, selectTasksByStatus, selectTodoCounts, selectVisibleTasks } from "./state/selectors.ts";
import { STATE_ENTRY_TYPE, TOOL_NAME } from "./state/state.ts";
import { applyTaskMutation, changesState } from "./state/state-reducer.ts";
import { commitState, getRenderState, getState, sid } from "./state/store.ts";
import { prepareTodoArguments } from "./tool/normalize-params.ts";
import { buildToolResult } from "./tool/response-envelope.ts";
import {
	COMMAND_NAME,
	ERR_REQUIRES_INTERACTIVE,
	MSG_NO_TODOS,
	type TaskMutationParams,
	TOOL_LABEL,
	TodoParamsSchema,
} from "./tool/types.ts";
import { formatCommandTaskLine, renderTodoCall, renderTodoResult } from "./view/format.ts";

// English fallbacks for /todos section headers.
const SECTION_PENDING = "── Pending ──";
const SECTION_IN_PROGRESS = "── In Progress ──";
const SECTION_COMPLETED = "── Completed ──";

// ---------------------------------------------------------------------------
// Public re-exports
// ---------------------------------------------------------------------------

export { isTransitionValid } from "./state/invariants.ts";
export { selectIsBatchCompleted } from "./state/selectors.ts";
export type { Task, TaskAction, TaskDetails, TaskStatus } from "./state/state.ts";
export { TOOL_NAME } from "./state/state.ts";
export { applyTaskMutation, retireCompletedTasks } from "./state/state-reducer.ts";
export { __resetState, getNextId, getTodos, setActiveRenderSession, sid } from "./state/store.ts";
export { deriveBlocks, detectCycle } from "./state/task-graph.ts";

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

export const DEFAULT_PROMPT_SNIPPET =
	"Proactively plan and track multi-step work (3+ phases/steps) in a live task list; skip for quick 1-2 step requests";
export const DEFAULT_PROMPT_GUIDELINES: string[] = [
	"WHEN TO CREATE A LIST: Proactively create a todo list BEFORE starting work whenever the task spans 3+ distinct non-trivial steps or phases (e.g., multi-file changes, investigate → implement → verify, auditing multiple modules and running tests, or several independent requests in one message) — even when the user does not mention todos.",
	"WHEN TO SKIP: Do NOT create a list for conversational/informational questions, single straightforward lookups/edits/commands, or work finishing in 1-2 quick actions. Judge the actual work rather than message length; if borderline, skip the list.",
	"Mark a task in_progress (with a present-continuous activeForm, e.g. 'running package tests') BEFORE starting it, and completed IMMEDIATELY when done — keep at most one task in_progress, and when finishing the final step (such as synthesizing a report), mark it completed BEFORE writing your final response so a finished run never ends with a task stuck in_progress.",
	"Never mark a task completed if tests fail, implementation is partial, or errors remain unresolved — keep it in_progress and add a blocker task instead.",
	"Status transitions are one-way: pending → in_progress → completed (plus deleted as a tombstone; completed cannot return to in_progress). update requires id plus at least one mutable field.",
	"Batch independent tasks via create with tasks: [{subject, ...}] (mutually exclusive with subject). Items in tasks[] cannot blockedBy each other — create prerequisites first, then dependents with blockedBy, or link later via update addBlockedBy / removeBlockedBy.",
	"Use delete only to drop obsolete or superseded tasks; finished lists retire automatically on the next run, so do not manually delete completed tasks.",
	"Keep subject short and imperative (e.g. 'Migrate auth middleware'); put detail in description.",
];

export function registerTodoTool(pi: ExtensionAPI): void {
	const guidance = validateGuidanceFields(loadConfig().guidance);
	pi.registerTool({
		name: TOOL_NAME,
		label: TOOL_LABEL,
		description:
			"Manage a live task list for multi-step work. Actions: create (one task, or several independent tasks at once via tasks[]), update (change status/fields/dependencies), list (all tasks, optionally filtered by status), get (single task details), delete (tombstone), clear (reset all). Status: pending → in_progress → completed, plus deleted tombstone. Create a list up front when work spans 3+ distinct phases or tasks; skip for quick 1-2 step requests.",
		promptSnippet: guidance.promptSnippet ?? DEFAULT_PROMPT_SNIPPET,
		promptGuidelines: guidance.promptGuidelines ?? DEFAULT_PROMPT_GUIDELINES,
		parameters: TodoParamsSchema,
		// Undo a double-encoded tasks[] before Pi validates it (#244 shape).
		prepareArguments: prepareTodoArguments,

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const key = sid(ctx);
			const { state, op } = applyTaskMutation(getState(key), params.action, params as TaskMutationParams);
			commitState(key, state);
			const toolResult = buildToolResult(params.action, params as TaskMutationParams, state, op);
			// Persist on the calling session even for nested tools (which have no standalone
			// toolResult entry). Keep this snapshot independent of transient event metadata.
			if (changesState(op)) pi.appendEntry(STATE_ENTRY_TYPE, toolResult.details);
			if (op.kind !== "update" || !op.changed || op.fromStatus === op.toStatus) return toolResult;
			return {
				...toolResult,
				details: {
					...toolResult.details,
					piCcTodoTransition: {
						version: 1,
						id: op.id,
						fromStatus: op.fromStatus,
						toStatus: op.toStatus,
						batchCompleted: op.toStatus === "completed" && selectIsBatchCompleted(state),
					},
				},
			};
		},

		// renderCall reflects the FOREGROUND slot, not the calling session's. Pi's
		// `ToolRenderContext` carries no session identity (no sessionManager/sessionId),
		// so this ctx-less hook cannot re-key by caller.
		renderCall(args, theme, _context) {
			return renderTodoCall(args as never, theme, getRenderState());
		},

		renderResult(result, _opts, theme, context) {
			return renderTodoResult(result, theme, context?.isError);
		},
	});
}

// ---------------------------------------------------------------------------
// /todos slash command
// ---------------------------------------------------------------------------

export function registerTodosCommand(pi: ExtensionAPI): void {
	pi.registerCommand(COMMAND_NAME, {
		description: "Show all todos on the current branch, grouped by status",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) {
				ctx.ui.notify(t("command.requires_interactive", ERR_REQUIRES_INTERACTIVE), "error");
				return;
			}
			const state = getState(sid(ctx));
			const visible = selectVisibleTasks(state);
			if (visible.length === 0) {
				ctx.ui.notify(t("command.no_todos", MSG_NO_TODOS), "info");
				return;
			}
			const groups = selectTasksByStatus(state);
			const counts = selectTodoCounts(state);

			const header: string[] = [];
			if (counts.completed > 0) header.push(`${counts.completed}/${counts.total} ${formatStatusLabel("completed")}`);
			if (counts.inProgress > 0) header.push(`${counts.inProgress} ${formatStatusLabel("in_progress")}`);
			if (counts.pending > 0) header.push(`${counts.pending} ${formatStatusLabel("pending")}`);

			const lines: string[] = [header.join(" · ")];
			if (groups.pending.length > 0) {
				lines.push(t("command.section.pending", SECTION_PENDING));
				for (const task of groups.pending) lines.push(formatCommandTaskLine(task, "○"));
			}
			if (groups.inProgress.length > 0) {
				lines.push(t("command.section.in_progress", SECTION_IN_PROGRESS));
				for (const task of groups.inProgress) lines.push(formatCommandTaskLine(task, "◐"));
			}
			if (groups.completed.length > 0) {
				lines.push(t("command.section.completed", SECTION_COMPLETED));
				for (const task of groups.completed) lines.push(formatCommandTaskLine(task, "✓"));
			}

			ctx.ui.notify(lines.join("\n"), "info");
		},
	});
}
