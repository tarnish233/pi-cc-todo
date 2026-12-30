import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { selectIsBatchCompleted } from "../../core/state/selectors.ts";
import { TOOL_NAME, type TaskAction, type TaskState } from "../../core/state/state.ts";
import { applyTaskMutation, changesState, type ApplyResult, type Op } from "../../core/state/state-reducer.ts";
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

// Resolve owners after validation and all simultaneous edits. The first reduction
// is only a preview: commit one final snapshot, never intermediate starts.
function switchActive(before: TaskState, params: TaskMutationParams, result: ApplyResult): ApplyResult {
	const { state, op } = result;
	if (op.kind !== "create" && op.kind !== "update") return result;
	const current = new Map(state.tasks.map(t => [t.id, t]));
	const previous = new Map(before.tasks.map(t => [t.id, t]));
	const winners = new Map<string | undefined, number>();
	const ids = op.kind === "create" ? op.taskIds : op.updates.map(u => u.id);
	for (const id of ids) {
		const task = current.get(id);
		const old = previous.get(id);
		if (task?.status === "in_progress" && (old?.status !== "in_progress" || old.owner !== task.owner)) {
			winners.set(task.owner, id);
		}
	}
	const losers = new Set(state.tasks.filter(t =>
		t.status === "in_progress" && winners.has(t.owner) && winners.get(t.owner) !== t.id,
	).map(t => t.id));
	if (!losers.size) return result;
	if (op.kind === "create") {
		const tasks = state.tasks.map(t => losers.has(t.id) ? { ...t, status: "pending" as const } : t);
		return { state: { ...state, tasks }, op };
	}

	// Reuse the reducer to derive accurate net transitions, including no-ops
	// and edits to tasks that lost an earlier start in this same batch.
	const requested = params.updates ?? [{ ...params, id: ids[0] }];
	const updates = requested.map(u => losers.delete(u.id) ? { ...u, status: "pending" as const } : u);
	for (const id of losers) updates.push({ id, status: "pending" });
	return applyTaskMutation(before, "update", { updates });
}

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

export function registerTodoTool(pi: ExtensionAPI, store: TodoStore): void {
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
			const result = applyTaskMutation(before, params.action, params as TaskMutationParams);
			const resolved = loadConfig().singleActivePerOwner === true
				? switchActive(before, params as TaskMutationParams, result)
				: result;
			const { state, op } = resolved;
			const toolResult = buildToolResult(params.action, params as TaskMutationParams, state, op);
			if (resolved !== result && op.kind !== "error") {
				toolResult.content[0].text += "\nSingle-active policy: earlier starts for the same owner resolve to pending.";
			}
			if (changesState(op)) {
				// Persist before committing in-memory state so a failed/stale appendEntry
				// never leaves live readers ahead of the session log. Keep this snapshot
				// independent of transient event metadata.
				pi.appendEntry(STATE_ENTRY_TYPE, toolResult.details);
				store.setState(key, state);
			}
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
