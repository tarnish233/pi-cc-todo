import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { selectIsBatchCompleted } from "../../core/state/selectors.ts";
import { TOOL_NAME } from "../../core/state/state.ts";
import { applyTaskMutation, changesState } from "../../core/state/state-reducer.ts";
import type { TaskMutationParams } from "../../core/state/task-input.ts";
import { loadConfig, validateGuidanceFields } from "../config.ts";
import { STATE_ENTRY_TYPE } from "../session/replay.ts";
import { commitState, getRenderState, getState, sid } from "../session/store.ts";
import { renderTodoCall, renderTodoResult } from "../tui/format.ts";
import { prepareTodoArguments } from "./normalize-params.ts";
import { buildToolResult } from "./response-envelope.ts";
import { TOOL_LABEL, TodoParamsSchema } from "./types.ts";

// ---------------------------------------------------------------------------
// Public re-exports
// ---------------------------------------------------------------------------

export { isTransitionValid } from "../../core/state/invariants.ts";
export { selectIsBatchCompleted } from "../../core/state/selectors.ts";
export { TOOL_NAME, type Task, type TaskAction, type TaskStatus } from "../../core/state/state.ts";
export { applyTaskMutation, retireCompletedTasks } from "../../core/state/state-reducer.ts";
export { deriveBlocks, detectCycle } from "../../core/state/task-graph.ts";
export type { TaskDetails } from "../session/replay.ts";
export { __resetState, getNextId, getTodos, setActiveRenderSession, sid } from "../session/store.ts";

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

export const DEFAULT_PROMPT_SNIPPET =
	"Plan and track multi-step work (3+ phases/steps) in a live task list; skip 1-2 step requests";
export const DEFAULT_PROMPT_GUIDELINES: string[] = [
	"Proactively call todo(action:'create') BEFORE starting work spanning 3+ distinct steps/phases (e.g., multi-file audit/edits, investigate→fix→verify, or multiple requests in one prompt) — even if unasked; skip only for Q&A or 1-2 quick actions.",
	"Mark at most one task in_progress (with present-continuous activeForm) before starting it, and mark it completed immediately when done — always complete the final task before writing your final response.",
	"Never mark a task completed if tests fail, work is partial, or errors remain — keep it in_progress and add a blocker task instead.",
];

export function registerTodoTool(pi: ExtensionAPI): void {
	const guidance = validateGuidanceFields(loadConfig().guidance);
	pi.registerTool({
		name: TOOL_NAME,
		label: TOOL_LABEL,
		description:
			"Manage a live task list for multi-step work (3+ distinct phases/steps; skip 1-2 step requests). Actions: create (single via subject or batch via tasks[]), update (id + field(s)), list, get, delete (obsolete only; finished lists auto-retire), clear.",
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
