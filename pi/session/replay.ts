import {
	cloneTaskState,
	freshEmptyState,
	isTaskState,
	TOOL_NAME,
	type TaskAction,
	type TaskState,
} from "../../core/state/state.ts";
import type { BatchState } from "./store.ts";

/** Custom session-entry key. Keep it stable so existing Pi branches replay. */
export const STATE_ENTRY_TYPE = "pi-cc-todo-state";

/** Snapshot stored in Pi custom entries and tool result details. */
export interface TaskDetails extends BatchState {
	action: TaskAction;
	params: Record<string, unknown>;
	archive?: { id: string; state: TaskState };
	restored?: string;
	error?: string;
}

/**
 * Discriminator for persisted `TaskDetails` snapshots using the shared strict
 * `isTaskState` validator. Corrupt snapshots are skipped whole so replay keeps
 * the last valid one.
 */
export function isTaskDetails(value: unknown): value is TaskDetails {
	if (!isTaskState(value)) return false;
	const { batchId, writeToken, archive, restored } = value as TaskDetails;
	if (batchId === undefined) return writeToken === undefined && archive === undefined && restored === undefined;
	if (!validId(batchId) || !validId(writeToken)) return false;
	if (archive !== undefined) {
		return restored === undefined && validId(archive?.id) && isTaskState(archive?.state) && value.tasks.length === 0;
	}
	return restored === undefined || (validId(restored) && value.tasks.length > 0);
}

function validId(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
}

function activeBatch(details: TaskDetails): BatchState {
	const state = cloneTaskState(details);
	return details.batchId ? { ...state, batchId: details.batchId, writeToken: details.writeToken } : state;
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
export function replayFromBranch(ctx: { sessionManager: { getBranch(): Iterable<unknown> } }): BatchState {
	let fromEntries: BatchState | undefined;
	let fromToolResults: BatchState | undefined;
	for (const entry of ctx.sessionManager.getBranch()) {
		const e = entry as {
			type?: string;
			customType?: string;
			data?: unknown;
			message?: { role?: string; toolName?: string; details?: unknown };
		};
		if (e.type === "custom") {
			if (e.customType !== STATE_ENTRY_TYPE || !isTaskDetails(e.data)) continue;
			fromEntries = activeBatch(e.data);
			continue;
		}
		if (e.type !== "message") continue;
		const msg = e.message;
		if (msg?.role !== "toolResult" || msg.toolName !== TOOL_NAME) continue;
		if (!isTaskDetails(msg.details) || msg.details.error !== undefined) continue;
		fromToolResults = activeBatch(msg.details);
	}
	return fromEntries ?? fromToolResults ?? freshEmptyState();
}

/** Only explicit archive queries need history; normal replay loads the active batch only. */
export function readArchives(branch: Iterable<{ type: string; customType?: string; data?: unknown }>): Map<string, TaskState> {
	const archives = new Map<string, TaskState>();
	for (const entry of branch) {
		if (entry.type !== "custom" || entry.customType !== STATE_ENTRY_TYPE || !isTaskDetails(entry.data)) continue;
		const { archive, restored } = entry.data;
		if (archive) archives.set(archive.id, cloneTaskState(archive.state));
		if (restored) archives.delete(restored);
	}
	return archives;
}
