// ---------------------------------------------------------------------------
// Persistence identity & pure domain types — zero runtime dependencies so
// `state/`, `tool/`, and `view/` can all share one source of truth.
// ---------------------------------------------------------------------------

/**
 * Tool name `"todo"` is the persistence key for branch replay (filtering
 * `toolResult.toolName === "todo"`). DO NOT rename.
 */
export const TOOL_NAME = "todo";

/**
 * Custom session-entry type carrying the `details` snapshot of every
 * state-changing `todo` call (and automatic batch retirement). Persistence key
 * for branch replay, like `TOOL_NAME`. DO NOT rename.
 */
export const STATE_ENTRY_TYPE = "pi-cc-todo-state";

export type TaskStatus = "pending" | "in_progress" | "completed" | "deleted";

export type TaskAction = "create" | "update" | "list" | "get" | "delete" | "clear";

export interface Task {
	id: number;
	subject: string;
	description?: string;
	activeForm?: string;
	status: TaskStatus;
	blockedBy?: number[];
	owner?: string;
	metadata?: Record<string, unknown>;
}

/**
 * Persistence + replay snapshot. Every successful `todo` tool call returns this
 * shape under `details`; `state/replay.ts` reads the latest one from the branch
 * to reconstruct module state. Field order and field names are pinned by
 * cross-version replay compatibility.
 */
export interface TaskDetails {
	action: TaskAction;
	params: Record<string, unknown>;
	tasks: Task[];
	nextId: number;
	error?: string;
}

/**
 * Canonical state for the todo tool. Single source of truth — both the reducer
 * (`state/state-reducer.ts`) and the live store cell (`state/store.ts`) read
 * this shape. Replay (`state/replay.ts`) returns a fresh `TaskState`; the
 * lifecycle handlers in `index.ts` write it via `replaceState`.
 *
 * The shape is intentionally minimal — no derived caches or runtime cells.
 * Selectors in `state/selectors.ts` are pure of `TaskState` and own all
 * derivations (visible/grouped/counted/etc).
 */
export interface TaskState {
	tasks: Task[];
	nextId: number;
}

export const EMPTY_STATE: TaskState = { tasks: [], nextId: 1 };

/** Fresh, non-aliasing `EMPTY_STATE` copy. */
export function freshEmptyState(): TaskState {
	return { tasks: [], nextId: EMPTY_STATE.nextId };
}
