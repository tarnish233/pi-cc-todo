import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { selectTaskSubjectById } from "../../core/state/selectors.ts";
import type { Task, TaskAction, TaskState, TaskStatus } from "../../core/state/state.ts";
import type { TaskMutationParams } from "../../core/state/task-input.ts";
import { formatActiveForm, formatTaskRefs, sanitizeTerminalText } from "../../core/tool/sanitize.ts";
import type { TaskDetails } from "../session/replay.ts";

// ---------------------------------------------------------------------------
// Status presentation tables — the single source of truth for glyph/color/label.
// ---------------------------------------------------------------------------

const STATUS_LABELS: Record<TaskStatus, string> = {
	blocked: "blocked",
	waiting: "waiting",
	pending: "pending",
	in_progress: "in progress",
	completed: "completed",
	deleted: "deleted",
};

/** Single point of formatting for status words in overlay, `/todos`, and tool cards. */
export function formatStatusLabel(status: TaskStatus): string {
	return STATUS_LABELS[status];
}

function isKnownStatus(value: unknown): value is TaskStatus {
	return typeof value === "string" && Object.hasOwn(STATUS_LABELS, value);
}

export const STATUS_GLYPH: Record<TaskStatus, string> = {
	blocked: "⊗",
	waiting: "◷",
	pending: "○",
	in_progress: "◐",
	completed: "●",
	deleted: "⊘",
};

/**
 * Color palette for the renderResult status echo. `deleted` uses `muted` so a
 * successful delete is visually distinct from the error branch (which uses
 * `error` + `✗`).
 */
export const STATUS_COLOR: Record<TaskStatus, "dim" | "warning" | "success" | "muted"> = {
	blocked: "warning",
	waiting: "muted",
	pending: "dim",
	in_progress: "warning",
	completed: "success",
	deleted: "muted",
};

/**
 * Per-action prefix glyph for renderCall. `+` create, `→` update, `×` delete,
 * `›` get, `☰` list, `∅` clear.
 */
export const ACTION_GLYPH: Record<TaskAction, string> = {
	create: "+",
	update: "→",
	delete: "×",
	get: "›",
	list: "☰",
	clear: "∅",
};

/**
 * Glyph for the persistent overlay's per-task row. Differs from `STATUS_GLYPH`
 * for `completed` (`✓` vs `●`) and `deleted` (`✗` vs `⊘`) because the
 * overlay caller never renders a `deleted` row but uses `✗` in its
 * error-toned palette.
 */
export function overlayStatusGlyph(status: TaskStatus, theme: Theme): string {
	switch (status) {
		case "blocked":
		case "waiting":
			return theme.fg(STATUS_COLOR[status], STATUS_GLYPH[status]);
		case "pending":
			return theme.fg("dim", "○");
		case "in_progress":
			return theme.fg("warning", "◐");
		case "completed":
			return theme.fg("success", "✓");
		case "deleted":
			return theme.fg("error", "✗");
	}
}

/**
 * Format a single task row for the persistent overlay. The subject color
 * reflects task state while IDs and supporting metadata stay visually quiet.
 */
export function formatOverlayTaskLine(t: Task, theme: Theme, showId: boolean): string {
	const glyph = overlayStatusGlyph(t.status, theme);
	const subjectColor =
		t.status === "in_progress" ? "accent" : t.status === "completed" || t.status === "deleted" ? "muted" : "text";
	let subject = theme.fg(subjectColor, sanitizeTerminalText(t.subject));
	if (t.status === "completed" || t.status === "deleted") {
		subject = theme.strikethrough(subject);
	}
	let line = `${glyph}`;
	if (showId) line += ` ${theme.fg("dim", `#${t.id}`)}`;
	line += ` ${subject}`;
	if (t.reason) line += ` — ${t.status}: ${sanitizeTerminalText(t.reason)}`;
	const active = formatActiveForm(t);
	if (active) line += ` ${theme.fg("muted", active)}`;
	const refs = formatTaskRefs(t.blockedBy);
	if (refs) line += ` ${theme.fg("muted", `⛓ ${refs}`)}`;
	return line;
}

/**
 * Format a single task line for the `/todos` slash command (no glyph color,
 * indented bullet prefix).
 */
export function formatCommandTaskLine(t: Task, glyph: string): string {
	const active = formatActiveForm(t);
	const form = active ? ` ${active}` : "";
	const refs = formatTaskRefs(t.blockedBy);
	const block = refs ? `    ⛓ ${refs}` : "";
	return `  ${glyph} #${t.id} ${sanitizeTerminalText(t.subject)}${form}${block}${t.reason ? ` — ${t.status}: ${sanitizeTerminalText(t.reason)}` : ""}`;
}

// ---------------------------------------------------------------------------
// Tool render hooks.
// ---------------------------------------------------------------------------

/**
 * `renderCall` body. Receives the call's args, the theme, and the live
 * `TaskState`. Args may still be streaming or malformed, so every field is
 * checked at runtime before formatting.
 */
export function renderTodoCall(
	args: (TaskMutationParams & { action?: TaskAction }) | undefined,
	theme: Theme,
	state: TaskState,
): Text {
	let text = theme.fg("toolTitle", theme.bold("todo "));
	if (!args || typeof args !== "object") return new Text(text, 0, 0);

	const action = typeof args.action === "string" ? args.action : undefined;
	if (action) {
		const glyph = Object.hasOwn(ACTION_GLYPH, action) ? ACTION_GLYPH[action as TaskAction] : sanitizeTerminalText(action);
		text += theme.fg("muted", glyph);
	}

	if (action === "create" && typeof args.subject === "string" && args.subject) {
		text += ` ${theme.fg("dim", sanitizeTerminalText(args.subject))}`;
	} else if (action === "create" && Array.isArray(args.tasks)) {
		text += ` ${theme.fg("dim", `${args.tasks.length} tasks`)}`;
	} else if (
		(action === "update" || action === "get" || action === "delete") &&
		typeof args.id === "number" &&
		Number.isFinite(args.id)
	) {
		const subject = selectTaskSubjectById(state, args.id);
		text += ` ${theme.fg("accent", subject ? sanitizeTerminalText(subject) : `#${args.id}`)}`;
	} else if (action === "update" && Array.isArray(args.updates)) {
		const single = args.updates.length === 1 ? args.updates[0] : undefined;
		const firstId =
			single && typeof single === "object" && typeof single.id === "number" && Number.isFinite(single.id)
				? single.id
				: undefined;
		if (firstId !== undefined) {
			const subject = selectTaskSubjectById(state, firstId);
			text += ` ${theme.fg("accent", subject ? sanitizeTerminalText(subject) : `#${firstId}`)}`;
		} else {
			text += ` ${theme.fg("dim", `${args.updates.length} tasks`)}`;
		}
	} else if (action === "delete" && Array.isArray(args.ids)) {
		const validIds = args.ids.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
		if (validIds.length === 1) {
			const subject = selectTaskSubjectById(state, validIds[0]);
			text += ` ${theme.fg("accent", subject ? sanitizeTerminalText(subject) : `#${validIds[0]}`)}`;
		} else {
			text += ` ${theme.fg("dim", `${args.ids.length} tasks`)}`;
		}
	} else if (action === "list" && typeof args.status === "string" && args.status) {
		const label = isKnownStatus(args.status) ? formatStatusLabel(args.status) : sanitizeTerminalText(args.status);
		text += ` ${theme.fg("muted", label)}`;
	}
	return new Text(text, 0, 0);
}

/**
 * `renderResult` body. A failed call renders `✗` with its reason; a successful
 * `create`/`update`/`delete` echoes the task's status; anything else is `✓`.
 */
export function renderTodoResult(result: ToolResultView, theme: Theme, isError = false): Text {
	const failure = failureReason(result, isError);
	if (failure !== undefined) return new Text(theme.fg("error", failure ? `✗ ${failure}` : "✗"), 0, 0);

	const status = echoedStatus(result.details as TaskDetails | undefined);
	if (status) {
		return new Text(theme.fg(STATUS_COLOR[status], `${STATUS_GLYPH[status]} ${formatStatusLabel(status)}`), 0, 0);
	}
	return new Text(theme.fg("success", "✓"), 0, 0);
}

type ToolResultView = { content?: Array<{ type: string; text?: string }>; details?: unknown };

/**
 * First line of the failure message, or `undefined` when the call succeeded.
 * The reducer reports through `details.error`; Pi rejects a call before execute
 * with `isError` and the message as text content.
 */
function failureReason(result: ToolResultView, isError: boolean): string | undefined {
	const reducerError = (result.details as TaskDetails | undefined)?.error;
	if (!isError && !reducerError) return undefined;
	const message =
		typeof reducerError === "string"
			? reducerError
			: result.content?.find((c) => c.type === "text")?.text ?? "";
	return sanitizeTerminalText(message.split("\n")[0]);
}

/** Status the result card echoes: the task the call created, updated or deleted. */
function echoedStatus(details: TaskDetails | undefined): TaskStatus | undefined {
	if (!details || !Array.isArray(details.tasks)) return undefined;
	const params = (details.params && typeof details.params === "object" ? details.params : {}) as TaskMutationParams;
	let candidate: unknown;
	switch (details.action) {
		case "create": {
			const count = Array.isArray(params.tasks) && params.tasks.length > 0 ? params.tasks.length : 1;
			const created = details.tasks.slice(-count);
			candidate = created.some((t) => t.status === "in_progress") ? "in_progress" : created.at(-1)?.status;
			break;
		}
		case "update": {
			if (Array.isArray(params.updates) && params.updates.length > 0) {
				const statuses = new Set<TaskStatus>();
				for (const item of params.updates) {
					if (!item || typeof item !== "object") return undefined;
					const itemStatus = item.status ?? details.tasks.find((t) => t.id === item.id)?.status;
					if (!isKnownStatus(itemStatus)) return undefined;
					statuses.add(itemStatus);
				}
				candidate = statuses.size === 1 ? [...statuses][0] : undefined;
				break;
			}
			candidate = params.status ?? details.tasks.find((t) => t.id === params.id)?.status;
			break;
		}
		case "delete":
			candidate = "deleted";
			break;
		case "list":
		case "get":
		case "clear":
			return undefined;
	}
	return isKnownStatus(candidate) ? candidate : undefined;
}
