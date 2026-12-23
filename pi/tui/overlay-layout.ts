import { selectVisibleTasks } from "../../core/state/selectors.ts";
import type { Task, TaskState } from "../../core/state/state.ts";

/** Show row IDs when a visible task references a prerequisite by ID. */
export function selectShowTaskIds(state: TaskState): boolean {
	return selectVisibleTasks(state).some((t) => t.blockedBy && t.blockedBy.length > 0);
}

export interface OverlayLayout {
	visible: readonly Task[];
	hiddenCompleted: number;
	hiddenInProgress: number;
	hiddenPending: number;
	truncatedTail: number;
}

/**
 * Fit the widget's body within `budget` rows, reserving one row for the
 * overflow summary when truncation occurs. Drop completed rows first, then
 * prioritize keeping `in_progress` rows ahead of `pending` rows while
 * preserving original task order in `visible`.
 */
export function selectOverlayLayout(state: TaskState, budget: number): OverlayLayout {
	const all = selectVisibleTasks(state);
	if (all.length <= budget) {
		return { visible: all, hiddenCompleted: 0, hiddenInProgress: 0, hiddenPending: 0, truncatedTail: 0 };
	}
	const innerBudget = Math.max(0, budget - 1);
	const inProgress = all.filter((t) => t.status === "in_progress");
	const pending = all.filter((t) => t.status === "pending");
	const completed = all.filter((t) => t.status === "completed");

	const kept = new Set<Task>();
	for (const group of [inProgress, pending, completed]) {
		for (const task of group) {
			if (kept.size >= innerBudget) break;
			kept.add(task);
		}
	}

	const visible = all.filter((t) => kept.has(t));
	let hiddenCompleted = 0;
	let hiddenInProgress = 0;
	let hiddenPending = 0;
	for (const task of all) {
		if (kept.has(task)) continue;
		if (task.status === "completed") hiddenCompleted++;
		else if (task.status === "in_progress") hiddenInProgress++;
		else if (task.status === "pending") hiddenPending++;
	}
	return {
		visible,
		hiddenCompleted,
		hiddenInProgress,
		hiddenPending,
		truncatedTail: hiddenInProgress + hiddenPending,
	};
}
