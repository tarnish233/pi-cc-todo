import { selectVisibleTasks } from "../../core/state/selectors.ts";
import { isPaused, type Task, type TaskState } from "../../core/state/state.ts";

/** Show row IDs when a visible task references a prerequisite by ID. */
export function selectShowTaskIds(state: TaskState): boolean {
	return selectVisibleTasks(state).some((t) => t.blockedBy && t.blockedBy.length > 0);
}

export interface OverlayLayout {
	visible: readonly Task[];
	hiddenCompleted: number;
	hiddenInProgress: number;
	hiddenPending: number;
	hiddenPaused: number;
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
		return { visible: all, hiddenCompleted: 0, hiddenInProgress: 0, hiddenPending: 0, hiddenPaused: 0, truncatedTail: 0 };
	}
	const innerBudget = Math.max(0, budget - 1);
	const inProgress = all.filter((t) => t.status === "in_progress");
	const pending = all.filter((t) => t.status === "pending");
	const paused = all.filter(t => isPaused(t.status));
	const completed = all.filter((t) => t.status === "completed");

	const kept = new Set<Task>();
	for (const group of [inProgress, pending, paused, completed]) {
		for (const task of group) {
			if (kept.size >= innerBudget) break;
			kept.add(task);
		}
	}

	const visible = all.filter((t) => kept.has(t));
	let hiddenCompleted = 0;
	let hiddenInProgress = 0;
	let hiddenPending = 0;
	let hiddenPaused = 0;
	for (const task of all) {
		if (kept.has(task)) continue;
		if (isPaused(task.status)) hiddenPaused++;
		else if (task.status === "completed") hiddenCompleted++;
		else if (task.status === "in_progress") hiddenInProgress++;
		else if (task.status === "pending") hiddenPending++;
	}
	return {
		visible,
		hiddenCompleted,
		hiddenInProgress,
		hiddenPending,
		hiddenPaused,
		truncatedTail: hiddenInProgress + hiddenPending + hiddenPaused,
	};
}
