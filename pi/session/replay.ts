import {
	cloneTaskState,
	freshEmptyState,
	isTaskState,
	TOOL_NAME,
	type Task,
	type TaskAction,
	type TaskState,
} from "../../core/state/state.ts";

/** Custom session-entry key. Keep it stable so existing Pi branches replay. */
export const STATE_ENTRY_TYPE = "pi-cc-todo-state";

/** Snapshot stored in Pi custom entries and tool result details. */
export interface TaskDetails {
	action: TaskAction;
	params: Record<string, unknown>;
	tasks: Task[];
	nextId: number;
	error?: string;
}

/**
 * Discriminator for persisted `TaskDetails` snapshots using the shared strict
 * `isTaskState` validator. Corrupt snapshots are skipped whole so replay keeps
 * the last valid one.
 */
export function isTaskDetails(value: unknown): value is TaskDetails {
	return isTaskState(value);
}

/**
 * Walk the current branch in chronological order and return the last persisted
 * snapshot (last-write-wins). Two sources carry the same `TaskDetails` shape:
 *
 * - `custom` entries of type `"pi-cc-todo-state"`. Written for EVERY
 *   state-changing call, including calls made through another tool
 *   (`ctx.executeTool`, e.g. codemode) that never land as a `toolResult`.
 * - `toolResult` messages with `toolName === "todo"` — the `details` envelope.
 *
 * Once the branch carries any state entry, state entries are authoritative:
 * they are appended at commit time for every change, so a `toolResult`
 * snapshot can only repeat or predate them. Branches with no state entry
 * (sessions written before entries existed) replay from non-error `toolResult`
 * snapshots. When neither exists, returns a fresh empty state.
 */
export function replayFromBranch(ctx: { sessionManager: { getBranch(): Iterable<unknown> } }): TaskState {
	let fromEntries: TaskState | undefined;
	let fromToolResults: TaskState | undefined;
	for (const entry of ctx.sessionManager.getBranch()) {
		const e = entry as {
			type?: string;
			customType?: string;
			data?: unknown;
			message?: { role?: string; toolName?: string; details?: unknown };
		};
		if (e.type === "custom") {
			if (e.customType === STATE_ENTRY_TYPE && isTaskDetails(e.data)) fromEntries = cloneTaskState(e.data);
			continue;
		}
		if (e.type !== "message") continue;
		const msg = e.message;
		if (msg?.role !== "toolResult" || msg.toolName !== TOOL_NAME) continue;
		if (!isTaskDetails(msg.details) || msg.details.error !== undefined) continue;
		fromToolResults = cloneTaskState(msg.details);
	}
	return fromEntries ?? fromToolResults ?? freshEmptyState();
}
