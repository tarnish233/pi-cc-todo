// ---------------------------------------------------------------------------
// Shared tool identity and task model, independent of the host.
// ---------------------------------------------------------------------------

/**
 * Both hosts use this name when replaying persisted Todo tool calls.
 * Keep it stable across releases.
 */
export const TOOL_NAME = "todo";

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

/** Canonical task state. Hosts decide how to store it and when to reload it. */
export interface TaskState {
	tasks: Task[];
	nextId: number;
}

export const EMPTY_STATE: TaskState = { tasks: [], nextId: 1 };

/** Fresh, non-aliasing `EMPTY_STATE` copy. */
export function freshEmptyState(): TaskState {
	return { tasks: [], nextId: EMPTY_STATE.nextId };
}
