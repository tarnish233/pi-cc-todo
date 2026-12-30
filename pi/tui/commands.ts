import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { selectTasksByStatus } from "../../core/state/selectors.ts";
import type { TaskState } from "../../core/state/state.ts";
import { COLLAPSE_KEY_OFF, resolveCollapseKey } from "../config.ts";
import { formatCommandTaskLine, formatStatusLabel } from "./format.ts";
import type { TodoOverlay } from "./todo-overlay.ts";

export function registerTodosCommand(pi: ExtensionAPI, readState: (ctx: ExtensionContext) => TaskState): void {
	pi.registerCommand("todos", {
		description: "Show all todos on the current branch, grouped by status",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) {
				ctx.ui.notify("/todos requires interactive mode", "error");
				return;
			}
			const groups = selectTasksByStatus(readState(ctx));
			const total = groups.pending.length + groups.inProgress.length + groups.paused.length + groups.completed.length;
			if (total === 0) {
				ctx.ui.notify("No todos yet. Ask the agent to add some!", "info");
				return;
			}

			const header: string[] = [];
			if (groups.paused.length) header.push(`${groups.paused.length} paused`);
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
			if (groups.paused.length) {
				lines.push("── Paused ──");
				for (const task of groups.paused) lines.push(formatCommandTaskLine(task, "Ⅱ"));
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
