import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { selectIsBatchCompleted } from "../../core/state/selectors.ts";
import { TOOL_NAME, type TaskAction, type TaskState } from "../../core/state/state.ts";
import { applyTaskMutation, changesState, type Op } from "../../core/state/state-reducer.ts";
import type { TaskMutationParams } from "../../core/state/task-input.ts";
import { formatContent } from "../../core/tool/format-content.ts";
import { DEFAULT_PROMPT_GUIDELINES, DEFAULT_PROMPT_SNIPPET } from "../../core/tool/guidelines.ts";
import { loadConfig, validateGuidanceFields } from "../config.ts";
import { STATE_ENTRY_TYPE, type TaskDetails } from "../session/replay.ts";
import { sid, type TodoStore } from "../session/store.ts";
import { renderTodoCall, renderTodoResult } from "../tui/format.ts";
import { prepareTodoArguments } from "./normalize-params.ts";
import { TOOL_LABEL, TodoParamsSchema } from "./types.ts";

export { DEFAULT_PROMPT_GUIDELINES, DEFAULT_PROMPT_SNIPPET };

function selectTodoTransition(op: Op, state: TaskState) {
	if (op.kind === "create") {
		const startedId = op.taskIds
			.filter((id) => state.tasks.find((t) => t.id === id)?.status === "in_progress")
			.at(-1);
		if (startedId === undefined) return undefined;
		return {
			version: 1 as const,
			id: startedId,
			fromStatus: "pending" as const,
			toStatus: "in_progress" as const,
			batchCompleted: false,
		};
	}
	if (op.kind !== "update" || !op.changed) return undefined;
	const statusChanges = op.updates.filter((u) => u.changed && u.fromStatus !== u.toStatus);
	if (statusChanges.length === 0) return undefined;
	const completed = statusChanges.filter((u) => u.toStatus === "completed");
	const started = statusChanges.filter((u) => u.fromStatus === "pending" && u.toStatus === "in_progress");
	const chosen = completed.at(-1) ?? started.at(-1) ?? statusChanges.at(-1);
	if (!chosen) return undefined;
	return {
		version: 1 as const,
		id: chosen.id,
		fromStatus: chosen.fromStatus,
		toStatus: chosen.toStatus,
		batchCompleted: chosen.toStatus === "completed" && selectIsBatchCompleted(state),
	};
}

function buildToolResult(
	action: TaskAction,
	params: TaskMutationParams,
	state: TaskState,
	op: Op,
): { content: Array<{ type: "text"; text: string }>; details: TaskDetails } {
	const text = formatContent(op, state);
	const details: TaskDetails = {
		action,
		params: params as Record<string, unknown>,
		tasks: state.tasks,
		nextId: state.nextId,
		...(op.kind === "error" ? { error: op.message } : {}),
	};
	return { content: [{ type: "text", text }], details };
}

export function registerTodoTool(
	pi: ExtensionAPI,
	store: TodoStore,
	onSuccess: (id: string, before: TaskState, after: TaskState) => void,
): void {
	const guidance = validateGuidanceFields(loadConfig().guidance);
	pi.registerTool({
		name: TOOL_NAME,
		label: TOOL_LABEL,
		description:
			"Manage a live task list for multi-step work (3+ phases/steps; skip 1-2 step requests). Actions: create (subject or tasks[]), update (id or updates[]), list, get, delete (id or ids[] for obsolete tasks; finished lists auto-retire), clear.",
		promptSnippet: guidance.promptSnippet ?? DEFAULT_PROMPT_SNIPPET,
		promptGuidelines: guidance.promptGuidelines ?? DEFAULT_PROMPT_GUIDELINES,
		parameters: TodoParamsSchema,
		// Undo a double-encoded tasks[] before Pi validates it (#244 shape).
		prepareArguments: prepareTodoArguments,

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const key = sid(ctx);
			const before = store.getState(key);
			const { state, op } = applyTaskMutation(before, params.action, params as TaskMutationParams);
			const toolResult = buildToolResult(params.action, params as TaskMutationParams, state, op);
			if (changesState(op)) {
				// Persist before committing in-memory state so a failed/stale appendEntry
				// never leaves live readers ahead of the session log. Keep this snapshot
				// independent of transient event metadata.
				pi.appendEntry(STATE_ENTRY_TYPE, toolResult.details);
				store.setState(key, state);
			}
			// Includes nested ctx.executeTool calls, which may not emit a todo toolResult.
			if (op.kind !== "error") onSuccess(key, before, state);
			const piCcTodoTransition = selectTodoTransition(op, state);
			if (!piCcTodoTransition) return toolResult;
			return {
				...toolResult,
				details: {
					...toolResult.details,
					piCcTodoTransition,
				},
			};
		},

		// renderCall reflects the FOREGROUND slot, not the calling session's. Pi's
		// `ToolRenderContext` carries no session identity (no sessionManager/sessionId),
		// so this ctx-less hook cannot re-key by caller.
		renderCall(args, theme, _context) {
			return renderTodoCall(args as never, theme, store.getRenderState());
		},

		renderResult(result, _opts, theme, context) {
			return renderTodoResult(result, theme, context?.isError);
		},
	});
}
