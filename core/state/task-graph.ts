import type { Task } from "./state.ts";

/**
 * Detect whether setting `taskId`'s `blockedBy` list to `nextBlockedBy` would
 * create a dependency cycle involving `taskId`.
 *
 * Pure of any module state: replaces `taskId`'s outgoing edges with
 * `nextBlockedBy` (honoring any prior `removeBlockedBy` in the same update)
 * and checks whether `taskId` is reachable from any edge in `nextBlockedBy`.
 */
export function detectCycle(taskList: readonly Task[], taskId: number, nextBlockedBy: readonly number[]): boolean {
	const edges = new Map<number, readonly number[]>();
	for (const t of taskList) {
		if (t.id !== taskId && t.status !== "deleted" && t.blockedBy?.length) {
			edges.set(t.id, t.blockedBy);
		}
	}

	const visited = new Set<number>();
	const reachesTarget = (node: number): boolean => {
		if (node === taskId) return true;
		if (visited.has(node)) return false;
		visited.add(node);
		for (const nb of edges.get(node) ?? []) {
			if (reachesTarget(nb)) return true;
		}
		return false;
	};

	for (const dep of nextBlockedBy) {
		if (reachesTarget(dep)) return true;
	}
	return false;
}

/**
 * Build the inverse adjacency map for non-deleted tasks: for each prerequisite
 * `T`, which live tasks list `T` in their `blockedBy`. Used for the `get`
 * response's "blocks: #x, #y" line.
 */
export function deriveBlocks(taskList: readonly Task[]): Map<number, number[]> {
	const blocks = new Map<number, number[]>();
	for (const t of taskList) {
		if (t.status === "deleted") continue;
		for (const dep of new Set(t.blockedBy ?? [])) {
			const arr = blocks.get(dep) ?? [];
			arr.push(t.id);
			blocks.set(dep, arr);
		}
	}
	return blocks;
}
