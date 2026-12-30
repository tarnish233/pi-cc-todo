import { isOpen, isPaused, type Task, type TaskState } from "./state.ts";

/** Tasks excluding deleted tombstones — the canonical "what's visible". */
export function selectVisibleTasks(state: TaskState): readonly Task[] {
	return state.tasks.filter((t) => t.status !== "deleted");
}

/** Whether a plan still has work to do, even when completed tasks stay visible. */
export function selectHasOpenTasks(state: TaskState): boolean {
	return state.tasks.some(isOpen);
}

/** Group visible tasks by status. */
export interface TasksByStatus {
	pending: readonly Task[];
	paused: readonly Task[];
	inProgress: readonly Task[];
	completed: readonly Task[];
}
export function selectTasksByStatus(state: TaskState): TasksByStatus {
	const pending: Task[] = [];
	const paused: Task[] = [];
	const inProgress: Task[] = [];
	const completed: Task[] = [];
	for (const task of state.tasks) {
		if (isPaused(task.status)) paused.push(task);
		else if (task.status === "pending") pending.push(task);
		else if (task.status === "in_progress") inProgress.push(task);
		else if (task.status === "completed") completed.push(task);
	}
	return { pending, inProgress, paused, completed };
}

/** Total counts for the overlay heading (`Todos (n/m)`) and `/todos` header. */
export interface TodoCounts {
	total: number;
	pending: number;
	paused: number;
	inProgress: number;
	completed: number;
}
export function selectTodoCounts(state: TaskState): TodoCounts {
	let pending = 0;
	let paused = 0;
	let inProgress = 0;
	let completed = 0;
	for (const task of state.tasks) {
		if (isPaused(task.status)) paused++;
		else if (task.status === "pending") pending++;
		else if (task.status === "in_progress") inProgress++;
		else if (task.status === "completed") completed++;
	}
	return { total: pending + inProgress + paused + completed, pending, inProgress, paused, completed };
}

/**
 * Resolve a task's subject by id from the live state for renderCall's
 * accent label. `undefined` when the id is unknown — caller falls back to
 * `#id` plain rendering.
 */
export function selectTaskSubjectById(state: TaskState, id: number): string | undefined {
	return state.tasks.find((t) => t.id === id)?.subject;
}

/**
 * True when a work batch has finished: at least one task is `completed`, and
 * no task remains open (including paused work). Multi-turn batches that still
 * have unfinished tasks return `false` so their `Todos (done/total)` progress
 * stays intact until the whole batch completes.
 */
export function selectIsBatchCompleted(state: TaskState): boolean {
	let hasCompleted = false;
	for (const t of state.tasks) {
		if (isOpen(t)) return false;
		if (t.status === "completed") hasCompleted = true;
	}
	return hasCompleted;
}
