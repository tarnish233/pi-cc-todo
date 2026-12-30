// ---------------------------------------------------------------------------
// Shared tool identity, task model, and snapshot validation, independent of host.
// ---------------------------------------------------------------------------

/**
 * Both hosts use this name when replaying persisted Todo tool calls.
 * Keep it stable across releases.
 */
export const TOOL_NAME = "todo";

export const TASK_STATUSES = ["pending", "in_progress", "completed", "deleted"] as const;
// Hosts opt in to pause inputs without changing the legacy tool enums.
export const PAUSED_STATUSES = ["blocked", "waiting"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number] | (typeof PAUSED_STATUSES)[number];

export function isPaused(status: unknown): status is (typeof PAUSED_STATUSES)[number] {
	return status === "blocked" || status === "waiting";
}

export function validReason(status: unknown, reason: unknown): boolean {
	return isPaused(status)
		? typeof reason === "string" && reason.trim().length > 0 && reason.length <= 200
		: reason === undefined;
}

export function isOpen(task: Task): boolean {
	return task.status !== "deleted" && task.status !== "completed";
}

export const CREATE_TASK_STATUSES = ["pending", "in_progress"] as const;
export type CreateTaskStatus = (typeof CREATE_TASK_STATUSES)[number] | (typeof PAUSED_STATUSES)[number];

export const TASK_ACTIONS = ["create", "update", "list", "get", "delete", "clear"] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

export interface Task {
	id: number;
	subject: string;
	description?: string;
	activeForm?: string;
	status: TaskStatus;
	reason?: string;
	blockedBy?: number[];
	owner?: string;
	metadata?: Record<string, unknown>;
}

/** Canonical task state. Hosts decide how to store it and when to reload it. */
export interface TaskState {
	tasks: Task[];
	nextId: number;
}

/** Fresh, non-aliasing empty `TaskState`. */
export function freshEmptyState(): TaskState {
	return { tasks: [], nextId: 1 };
}

const TASK_STATUS_SET: ReadonlySet<unknown> = new Set<TaskStatus>([...TASK_STATUSES, ...PAUSED_STATUSES]);

const isPositiveSafeInt = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

const optional = (value: unknown, valid: (v: unknown) => boolean): boolean => value === undefined || valid(value);
const isString = (value: unknown): boolean => typeof value === "string";
const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Strict structural guard for a single persisted `Task`. */
export function isTask(value: unknown): value is Task {
	if (!isPlainRecord(value)) return false;
	return (
		isPositiveSafeInt(value.id) &&
		typeof value.subject === "string" &&
		TASK_STATUS_SET.has(value.status) &&
		validReason(value.status, value.reason) &&
		optional(value.description, isString) &&
		optional(value.activeForm, isString) &&
		optional(value.owner, isString) &&
		optional(value.blockedBy, (v) => Array.isArray(v) && v.every(isPositiveSafeInt)) &&
		optional(value.metadata, isPlainRecord)
	);
}

/**
 * Strict structural guard for a persisted `TaskState` snapshot (shared by Pi
 * branch replay and OpenCode storage/fork replay). Rejects corrupt tasks,
 * duplicate task IDs, and `nextId` values that would collide with existing IDs.
 */
export function isTaskState(value: unknown): value is TaskState {
	if (!isPlainRecord(value)) return false;
	if (!Array.isArray(value.tasks) || !isPositiveSafeInt(value.nextId)) return false;
	const seenIds = new Set<number>();
	let maxId = 0;
	for (const entry of value.tasks) {
		if (!isTask(entry) || seenIds.has(entry.id)) return false;
		seenIds.add(entry.id);
		if (entry.id > maxId) maxId = entry.id;
	}
	return value.nextId > maxId;
}

/** Deep-clone a `Task` so callers never alias persisted/replayed data. */
export function cloneTask(task: Task): Task {
	return {
		...task,
		...(task.blockedBy ? { blockedBy: [...task.blockedBy] } : {}),
		...(task.metadata ? { metadata: structuredClone(task.metadata) } : {}),
	};
}

/** Deep-clone a `TaskState` snapshot. */
export function cloneTaskState(state: TaskState): TaskState {
	return { tasks: state.tasks.map(cloneTask), nextId: state.nextId };
}
