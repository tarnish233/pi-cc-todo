import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TaskState } from "../../core/state/state.ts";
import { STATE_ENTRY_TYPE } from "./replay.ts";

type Session = ExtensionContext["sessionManager"];

function paused(value: unknown): boolean {
	return value === true || (typeof value === "string" && value.trim().length > 0);
}

function activeClaims(state: TaskState): number[] {
	const completed = new Set(state.tasks.filter(t => t.status === "completed").map(t => t.id));
	return state.tasks.filter(({ status, blockedBy, metadata }) =>
		status === "in_progress" && !blockedBy?.some(id => !completed.has(id)) &&
		!paused(metadata?.blocked) && !paused(metadata?.waiting) &&
		metadata?.status !== "blocked" && metadata?.status !== "waiting",
	).map(t => t.id);
}

/** Volatile, scoped to one session/branch. Never writes tasks or requests a turn. */
export class Reconciliation {
	private touched = false;
	private pending?: { leaf: string; ids: number[] };
	private reminded = new Set<number>();

	touch(before: TaskState, after: TaskState, running: boolean): void {
		if (running) this.touched = true;
		if (before === after) return;
		this.pending = undefined;
		// The reducer shares unchanged tasks (including no-op updates). Compare
		// only within this mutation: replay during compaction clones every task.
		if (!this.reminded.size) return;
		const previous = new Set(before.tasks);
		this.reminded = new Set(after.tasks.filter(t => previous.has(t) && this.reminded.has(t.id)).map(t => t.id));
	}

	settle(state: TaskState, aborted: boolean, session: Session): void {
		const touched = this.touched;
		this.touched = false;
		this.pending = undefined;
		if (aborted || !touched) return;
		const ids = activeClaims(state).filter(id => !this.reminded.has(id));
		if (!ids.length) return;
		const leaf = session.getLeafId();
		if (leaf) this.pending = { leaf, ids };
	}

	take(state: TaskState, session: Session, enabled: () => boolean): string | undefined {
		const pending = this.pending;
		this.pending = undefined;
		if (!pending || !enabled()) return undefined;
		// New input and compaction can advance the leaf. A different ancestry or
		// a newer snapshot (even identical #1 after clear) invalidates the claim.
		const entries = session.getBranch();
		const anchor = entries.findLastIndex(entry => entry.id === pending.leaf);
		if (anchor < 0) return undefined;
		const newer = entries.slice(anchor + 1);
		if (newer.some(e => e.type === "custom" && e.customType === STATE_ENTRY_TYPE)) return undefined;
		const current = new Set(activeClaims(state));
		const ids = pending.ids.filter(id => current.has(id));
		if (!ids.length) return undefined;
		for (const id of ids) this.reminded.add(id);
		const refs = ids.slice(0, 8).map(id => `#${id}`).join(", ");
		return `<system-reminder>Check todo status only: ${refs}${ids.length > 8 ? " and others" : ""} still in_progress. Update only if supported by evidence. Do not resume work.</system-reminder>`;
	}
}
