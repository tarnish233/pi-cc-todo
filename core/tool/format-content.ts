import type { Task, TaskState } from "../state/state.ts";
import type { Op } from "../state/state-reducer.ts";
import { deriveBlocks } from "../state/task-graph.ts";
import { formatActiveForm, formatTaskRefs, sanitizeTerminalText } from "./sanitize.ts";

/**
 * Format a single task as a `[status] #id subject [(activeForm)] [⛓ #dep,…]`
 * line in the `list` tool response.
 */
function formatListLine(t: Task): string {
	const refs = formatTaskRefs(t.blockedBy);
	const block = refs ? ` ⛓ ${refs}` : "";
	const active = formatActiveForm(t);
	const form = active ? ` ${active}` : "";
	return `[${t.status}] #${t.id} ${sanitizeTerminalText(t.subject)}${form}${block}${t.reason ? ` — ${sanitizeTerminalText(t.reason)}` : ""}`;
}

/**
 * Multi-line presentation for the `get` action: description, activeForm,
 * blockedBy, blocks, owner.
 */
function formatGetLines(task: Task, state: TaskState): string {
	const blocks = deriveBlocks(state.tasks).get(task.id);
	const blockedByRefs = formatTaskRefs(task.blockedBy, ", ");
	const blocksRefs = formatTaskRefs(blocks, ", ");
	const lines = [`#${task.id} [${task.status}] ${sanitizeTerminalText(task.subject)}`];
	if (task.description) lines.push(`  description: ${sanitizeTerminalText(task.description)}`);
	if (task.reason) lines.push(`  reason: ${sanitizeTerminalText(task.reason)}`);
	if (task.activeForm) lines.push(`  activeForm: ${sanitizeTerminalText(task.activeForm)}`);
	if (blockedByRefs) lines.push(`  blockedBy: ${blockedByRefs}`);
	if (blocksRefs) lines.push(`  blocks: ${blocksRefs}`);
	if (task.owner) lines.push(`  owner: ${sanitizeTerminalText(task.owner)}`);
	return lines.join("\n");
}

/**
 * Pure formatter: `(op, state) → string`. Closed switch on `op.kind` —
 * adding a new `Op` variant fails to compile here until a branch is added.
 */
export function formatContent(op: Op, state: TaskState): string {
	switch (op.kind) {
		case "create": {
			// Defensive — each `op.taskIds` entry resolves on the success path.
			const lines = op.taskIds.map((id) => {
				const created = state.tasks.find((x) => x.id === id);
				if (!created) return `Created #${id}`;
				return `Created #${created.id}: ${sanitizeTerminalText(created.subject)} (${created.status})`;
			});
			const createdIds = new Set(op.taskIds);
			const priorOpen = state.tasks.filter(
				(t) => !createdIds.has(t.id) && t.status !== "completed" && t.status !== "deleted",
			);
			if (priorOpen.length > 0) {
				lines.push(
					"",
					`Existing open tasks (${priorOpen.length}):`,
					...priorOpen.map(formatListLine),
					"If any are superseded by the new plan, delete them (id/ids) rather than leaving them open.",
				);
			}
			return lines.join("\n");
		}
		case "update": {
			const lines = op.updates.map((u) => {
				if (!u.changed) {
					return `No change: #${u.id} already matches the requested values (status: ${u.toStatus})`;
				}
				const transition = u.fromStatus !== u.toStatus ? ` (${u.fromStatus} → ${u.toStatus})` : "";
				return `Updated #${u.id}${transition}`;
			});
			const newlyStarted = op.updates.some(
				(u) => u.changed && u.fromStatus !== "in_progress" && u.toStatus === "in_progress",
			);
			if (newlyStarted) {
				const touchedIds = new Set(op.updates.map((u) => u.id));
				const otherActive = state.tasks.filter((t) => t.status === "in_progress" && !touchedIds.has(t.id));
				if (otherActive.length > 0) {
					const activeList = otherActive.map((t) => `#${t.id} ${sanitizeTerminalText(t.subject)}`).join(", ");
					lines.push(
						`Note: also in_progress: ${activeList} — keep if still running in parallel; otherwise complete, revert to pending, or delete if superseded.`,
					);
				}
			}
			return lines.join("\n");
		}
		case "delete":
			return op.deleted.map((item) => `Deleted #${item.id}: ${sanitizeTerminalText(item.subject)}`).join("\n");
		case "clear":
			return `Cleared ${op.count} tasks`;
		case "list": {
			let view = state.tasks;
			if (!op.includeDeleted) view = view.filter((t) => t.status !== "deleted");
			if (op.statusFilter) view = view.filter((t) => t.status === op.statusFilter);
			return view.length === 0 ? "No tasks" : view.map(formatListLine).join("\n");
		}
		case "get":
			return formatGetLines(op.task, state);
		case "error":
			return `Error: ${op.message}`;
	}
}
