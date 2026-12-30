import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { selectTasksByStatus } from "../../core/state/selectors.ts";
import { sid, type TodoStore } from "../session/store.ts";
import { changeBatch } from "./batches.ts";
import { COLLAPSE_KEY_OFF, resolveCollapseKey } from "../config.ts";
import { formatCommandTaskLine, formatStatusLabel } from "./format.ts";
import type { TodoOverlay } from "./todo-overlay.ts";

const subcommands = [
	{ value: "archive", description: "Save open work and start an empty list" },
	{ value: "unresolved", description: "Show unresolved tasks in archived batches" },
	{ value: "restore", description: "Restore an archived batch into an empty list" },
];

export function registerTodosCommand(
	pi: ExtensionAPI,
	store: TodoStore,
	refresh: () => Promise<void>,
	restoreIds: () => string[],
): void {
	pi.registerCommand("todos", {
		description: "Show todos or manage batches: archive | unresolved | restore <archive-id>",
		getArgumentCompletions(prefix) {
			const args = prefix.trimStart();
			const restore = /^restore\s+(\S*)$/.exec(args);
			// Pi replaces the entire argument prefix, not just the ID.
			const items = restore
				? restoreIds().filter(id => id.startsWith(restore[1])).map(id => ({ value: `restore ${id}`, label: id }))
				: subcommands.filter(item => item.value.startsWith(args)).map(item => ({ ...item, label: item.value }));
			return items.length ? items : null;
		},
		handler: async (args, ctx) => {
			if (!ctx.hasUI) {
				ctx.ui.notify("/todos requires interactive mode", "error");
				return;
			}
			if (args.trim()) {
				if (changeBatch(pi, store, ctx, args.trim())) await refresh();
				return;
			}
			const groups = selectTasksByStatus(store.getState(sid(ctx)));
			const total = groups.pending.length + groups.inProgress.length + groups.completed.length;
			if (total === 0) {
				ctx.ui.notify("No todos yet. Ask the agent to add some!", "info");
				return;
			}

			const header: string[] = [];
			if (groups.completed.length > 0) header.push(`${groups.completed.length}/${total} ${formatStatusLabel("completed")}`);
			if (groups.inProgress.length > 0) header.push(`${groups.inProgress.length} ${formatStatusLabel("in_progress")}`);
			if (groups.pending.length > 0) header.push(`${groups.pending.length} ${formatStatusLabel("pending")}`);

			const lines: string[] = [header.join(" · ")];
			if (groups.pending.length > 0) {
				lines.push("── Pending ──");
				for (const task of groups.pending) lines.push(formatCommandTaskLine(task, "○"));
			}
			if (groups.inProgress.length > 0) {
				lines.push("── In Progress ──");
				for (const task of groups.inProgress) lines.push(formatCommandTaskLine(task, "◐"));
			}
			if (groups.completed.length > 0) {
				lines.push("── Completed ──");
				for (const task of groups.completed) lines.push(formatCommandTaskLine(task, "✓"));
			}

			ctx.ui.notify(lines.join("\n"), "info");
		},
	});
}

export function registerCollapseShortcut(pi: ExtensionAPI, readOverlay: () => TodoOverlay | undefined): void {
	// Resolve the key once at registration; rebinding after a config change needs /reload.
	const collapseKey = resolveCollapseKey();
	if (collapseKey === COLLAPSE_KEY_OFF) return;
	pi.registerShortcut(collapseKey as KeyId, {
		description: "Collapse or expand the todo overlay",
		handler: (ctx) => {
			const overlay = readOverlay();
			if (!ctx.hasUI || !overlay?.isRegistered()) return;
			overlay.toggleCollapse();
		},
	});
}
