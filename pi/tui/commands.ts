import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { selectTasksByStatus, selectTodoCounts, selectVisibleTasks } from "../../core/state/selectors.ts";
import type { TaskState } from "../../core/state/state.ts";
import { COLLAPSE_KEY_OFF, resolveCollapseKey } from "../config.ts";
import { formatCommandTaskLine } from "./format.ts";
import { formatStatusLabel, t } from "./labels.ts";
import type { TodoOverlay } from "./todo-overlay.ts";

const ERR_REQUIRES_INTERACTIVE = "/todos requires interactive mode";
const MSG_NO_TODOS = "No todos yet. Ask the agent to add some!";
const SECTION_PENDING = "── Pending ──";
const SECTION_IN_PROGRESS = "── In Progress ──";
const SECTION_COMPLETED = "── Completed ──";

export function registerTodosCommand(pi: ExtensionAPI, readState: (ctx: ExtensionContext) => TaskState): void {
	pi.registerCommand("todos", {
		description: "Show all todos on the current branch, grouped by status",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) {
				ctx.ui.notify(t("command.requires_interactive", ERR_REQUIRES_INTERACTIVE), "error");
				return;
			}
			const state = readState(ctx);
			const visible = selectVisibleTasks(state);
			if (visible.length === 0) {
				ctx.ui.notify(t("command.no_todos", MSG_NO_TODOS), "info");
				return;
			}
			const groups = selectTasksByStatus(state);
			const counts = selectTodoCounts(state);

			const header: string[] = [];
			if (counts.completed > 0) header.push(`${counts.completed}/${counts.total} ${formatStatusLabel("completed")}`);
			if (counts.inProgress > 0) header.push(`${counts.inProgress} ${formatStatusLabel("in_progress")}`);
			if (counts.pending > 0) header.push(`${counts.pending} ${formatStatusLabel("pending")}`);

			const lines: string[] = [header.join(" · ")];
			if (groups.pending.length > 0) {
				lines.push(t("command.section.pending", SECTION_PENDING));
				for (const task of groups.pending) lines.push(formatCommandTaskLine(task, "○"));
			}
			if (groups.inProgress.length > 0) {
				lines.push(t("command.section.in_progress", SECTION_IN_PROGRESS));
				for (const task of groups.inProgress) lines.push(formatCommandTaskLine(task, "◐"));
			}
			if (groups.completed.length > 0) {
				lines.push(t("command.section.completed", SECTION_COMPLETED));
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
