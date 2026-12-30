import type { TaskStatus } from "./state.ts";

/**
 * Allowed forward transitions per source status. `completed` is one-way to
 * `deleted` (never back to `in_progress`); `deleted` is terminal.
 *
 * Idempotent same→same is checked separately in `isTransitionValid` so this
 * table only enumerates actual transitions.
 */
export const VALID_TRANSITIONS: Record<TaskStatus, ReadonlySet<TaskStatus>> = {
	pending: new Set(["in_progress", "blocked", "waiting", "completed", "deleted"]),
	in_progress: new Set(["pending", "blocked", "waiting", "completed", "deleted"]),
	blocked: new Set(["pending", "in_progress", "waiting", "completed", "deleted"]),
	waiting: new Set(["pending", "in_progress", "blocked", "completed", "deleted"]),
	completed: new Set(["deleted"]),
	deleted: new Set(),
};

export function isTransitionValid(from: TaskStatus, to: TaskStatus): boolean {
	if (from === to) return true;
	return VALID_TRANSITIONS[from].has(to);
}
