import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { selectHasOpenTasks, selectVisibleTasks } from "../../core/state/selectors.ts";
import { cloneTaskState, freshEmptyState } from "../../core/state/state.ts";
import { readArchives, STATE_ENTRY_TYPE, type TaskDetails } from "../session/replay.ts";
import { newBatch, sid, type TodoStore } from "../session/store.ts";
import { formatCommandTaskLine } from "./format.ts";

/** Archive history lives in branch entries, not in every subsequent tool result. */
export function changeBatch(pi: ExtensionAPI, store: TodoStore, ctx: ExtensionContext, args: string): boolean {
	const [command, id, extra] = args.split(/\s+/);
	if (command === "unresolved" && !id) {
		const lines: string[] = [];
		for (const [key, state] of readArchives(ctx.sessionManager.getBranch())) {
			lines.push(`/todos restore ${key}`);
			for (const task of selectVisibleTasks(state)) {
				if (task.status !== "completed") lines.push(formatCommandTaskLine(task, `[${task.status}]`));
			}
		}
		ctx.ui.notify(lines.join("\n") || "No archived unresolved todos.", "info");
		return false;
	}
	if (extra || !((command === "archive" && !id) || (command === "restore" && id))) {
		ctx.ui.notify("Usage: /todos [archive | unresolved | restore <archive-id>]", "error");
		return false;
	}
	if (!ctx.isIdle()) {
		ctx.ui.notify("Wait until Pi is idle before changing batches.", "error");
		return false;
	}

	const key = sid(ctx);
	const current = store.getState(key);
	const identity = newBatch();
	let entry: TaskDetails;
	if (command === "archive") {
		if (!selectHasOpenTasks(current)) {
			ctx.ui.notify("No unresolved todos to archive.", "info");
			return false;
		}
		entry = {
			action: "clear", params: { reason: "archive" }, ...freshEmptyState(), ...identity,
			archive: { id: current.batchId ?? randomUUID(), state: cloneTaskState(current) },
		};
	} else {
		const archived = readArchives(ctx.sessionManager.getBranch()).get(id);
		if (!archived || selectVisibleTasks(current).length) {
			ctx.ui.notify(!archived ? "Archive not found." : "Current list is not empty. Archive open work or clear finished tasks first.", "error");
			return false;
		}
		entry = { action: "create", params: { reason: "restore" }, ...archived, ...identity, restored: id };
	}
	// One durable entry both moves the archive and replaces the active snapshot.
	// Never mutate the store on append failure, or reuse a restored write token.
	pi.appendEntry(STATE_ENTRY_TYPE, entry);
	store.setState(key, { ...cloneTaskState(entry), ...identity });
	ctx.ui.notify(entry.archive ? `Archived. /todos restore ${entry.archive.id}` : "Restored todos.", "info");
	return true;
}
