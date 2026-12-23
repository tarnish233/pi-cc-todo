/**
 * UI labels for pi-cc-todo.
 *
 * Upstream rpiv-todo routes every render-time string through an optional
 * `@juicesharp/rpiv-i18n` SDK (64-line bridge + 9 locale files, 36K). This fork
 * ships English only, so the bridge collapses to plain constants.
 *
 * `t(key, fallback)` keeps the upstream call signature at the 9 render sites:
 * the key is ignored and the inline English literal wins, keeping future
 * upstream diffs readable.
 */

import type { TaskStatus } from "../../core/state/state.ts";

/** English-only passthrough. The `key` is intentionally unused. */
export function t(_key: string, fallback: string): string {
	return fallback;
}

const STATUS_LABELS: Record<TaskStatus, string> = {
	pending: "pending",
	in_progress: "in progress",
	completed: "completed",
	deleted: "deleted",
};

/** Single point of formatting for status words: overlay, /todos header and
 *  the tool render-call/result all route through here. */
export function formatStatusLabel(status: TaskStatus): string {
	return STATUS_LABELS[status];
}
