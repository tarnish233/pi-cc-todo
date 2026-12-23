import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/**
 * Config for pi-cc-todo — read-only, resolved from
 * `$XDG_CONFIG_HOME/pi-cc-todo/config.json` or `~/.config/pi-cc-todo/config.json`.
 *
 * Forked from rpiv-todo, with three deliberate differences:
 *  - No `@juicesharp/rpiv-config` dependency: the loader and the guidance
 *    validator are inlined below (upstream pulled a whole package for ~40 lines).
 *  - No legacy-path fallback: this package has no pre-XDG history to honour, and
 *    a fallback that reads a *different* product's file is a bug waiting to
 *    happen.
 *  - Config lives under `pi-cc-todo`, never `rpiv-todo`, so installing upstream
 *    alongside this fork cannot cross-contaminate settings.
 *
 * The file is never written by this extension.
 */

export interface GuidanceFields {
	promptSnippet?: string;
	promptGuidelines?: string[];
}

type AskUserQuestionTimeout = "never" | "60s" | "5m" | "10m";

interface TodoConfig {
	guidance?: GuidanceFields;
	/** Time to wait for an untouched ask_user_question dialog. Defaults to "5m". */
	askUserQuestionTimeout?: AskUserQuestionTimeout;
	/** Final seconds in which to show the countdown. 0 hides it; defaults to 30. */
	askUserQuestionCountdownSeconds?: number;
	maxWidgetLines?: number;
	/**
	 * Key spec for the overlay collapse/expand shortcut, in the same format as
	 * pi-coding-agent keybinding ids (`modifier+key`, e.g. `ctrl+shift+t`, `alt+o`).
	 * Defaults to `"ctrl+shift+t"`. Pass `"off"` to disable the collapse shortcut
	 * entirely. Validation happens in `resolveCollapseKey`, not at load.
	 */
	collapseKey?: string;
	/**
	 * Retire tasks completed in a previous work batch once new work starts.
	 * `true` (default) keeps the panel focused without ever deleting something
	 * the user is still reading: completed rows leave only when the next batch
	 * of work begins. `false` keeps them until an explicit `delete` / `clear`.
	 */
	clearCompletedOnNewBatch?: boolean;
	/**
	 * How many of the most recently completed tasks to keep when the sweep runs.
	 * Default `0` (retire all of them). Raise it to keep a short trail of what
	 * just happened.
	 */
	keepCompleted?: number;
}

/** Default content-row budget when the config is missing/invalid. */
export const DEFAULT_MAX_WIDGET_LINES = 12;

/** Key spec for the overlay collapse/expand shortcut, e.g. `"ctrl+shift+t"` or `"alt+o"`. */
export type CollapseKeySpec = string;

/** Default collapse/expand key when `collapseKey` is missing/empty/blank/invalid. */
export const DEFAULT_COLLAPSE_KEY: CollapseKeySpec = "ctrl+shift+t";

/** Sentinel value for `collapseKey` that disables the collapse shortcut entirely. */
export const COLLAPSE_KEY_OFF: CollapseKeySpec = "off";

/** Absolute path of the config file. `XDG_CONFIG_HOME` is honoured only when it
 *  is an absolute path, matching the XDG spec and upstream's behaviour. */
export function configFilePath(): string {
	const xdg = process.env.XDG_CONFIG_HOME;
	const base = xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".config");
	return join(base, "pi-cc-todo", "config.json");
}

/** Short TTL so per-frame TUI renders read memory while file edits still apply live without `/reload`. */
const CONFIG_CACHE_TTL_MS = 500;

let cachedPath: string | undefined;
let cachedAt = 0;
let cachedConfig: TodoConfig | undefined;
let lastWarnedRaw: string | undefined;

/** Clear the short-lived config cache (for tests mutating the same file within one TTL window). */
export function invalidateConfigCache(): void {
	cachedPath = undefined;
	cachedAt = 0;
	cachedConfig = undefined;
}

export function loadConfig(): TodoConfig {
	const file = configFilePath();
	const now = performance.now();
	if (cachedConfig !== undefined && cachedPath === file && now - cachedAt < CONFIG_CACHE_TTL_MS) {
		return cachedConfig;
	}

	const cache = (cfg: TodoConfig): TodoConfig => {
		cachedPath = file;
		cachedAt = now;
		cachedConfig = cfg;
		return cfg;
	};

	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch {
		// Missing file is the normal case: every default applies, silently.
		lastWarnedRaw = undefined;
		return cache({});
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (e) {
		if (lastWarnedRaw !== raw) {
			lastWarnedRaw = raw;
			console.warn(`pi-cc-todo: invalid JSON at ${file} — using defaults (${String(e)})`);
		}
		return cache({});
	}
	lastWarnedRaw = undefined;
	// A JSON array, null, or a scalar is not a config object: treat as empty
	// without a warning, same as upstream.
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return cache({});
	return cache(parsed as TodoConfig);
}

/**
 * Validate the `guidance` block. Both fields are all-or-nothing: a malformed
 * value is dropped (returns `undefined`) so the caller's `?? DEFAULT` wins,
 * rather than merging a half-valid object. LLM-facing prompt copy is the one
 * place where a silent partial application would be worse than ignoring the
 * user's override entirely.
 */
export function validateGuidanceFields(raw: unknown): GuidanceFields {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
	const g = raw as Record<string, unknown>;
	const out: GuidanceFields = {};

	const snippet = g.promptSnippet;
	if (typeof snippet === "string" && snippet.trim() !== "") out.promptSnippet = snippet;

	const guidelines = g.promptGuidelines;
	if (Array.isArray(guidelines) && guidelines.length > 0) {
		const allValid = guidelines.every((v) => typeof v === "string" && v.trim() !== "");
		if (allValid) out.promptGuidelines = guidelines as string[];
	}

	return out;
}

/** Content-row budget for the overlay, read with a sub-second cache (live —
 *  no `/reload`). `0` turns the overlay off; a non-finite number or any value
 *  below the floor of 3 falls back to the default; floats are floored. */
export function getMaxWidgetLines(): number {
	const lines = loadConfig().maxWidgetLines;
	if (lines === 0) return 0; // off
	if (typeof lines !== "number" || !Number.isFinite(lines) || lines < 3) return DEFAULT_MAX_WIDGET_LINES;
	return Math.floor(lines);
}

/** Resolve both timer settings from one config snapshot per new questionnaire. */
export function resolveAskUserQuestionTiming(): { timeoutMs: number | undefined; countdownSeconds: number } {
	const { askUserQuestionTimeout: timeout, askUserQuestionCountdownSeconds: countdown } = loadConfig();
	const countdownSeconds = typeof countdown === "number" && Number.isSafeInteger(countdown) && countdown >= 0 ? countdown : 30;
	switch (timeout) {
		case "never": return { timeoutMs: undefined, countdownSeconds };
		case "60s": return { timeoutMs: 60_000, countdownSeconds };
		case "10m": return { timeoutMs: 600_000, countdownSeconds };
		default: return { timeoutMs: 300_000, countdownSeconds };
	}
}

/** Retire completed tasks when a new work batch starts. Defaults on. */
export function getClearCompletedOnNewBatch(): boolean {
	const v = loadConfig().clearCompletedOnNewBatch;
	return typeof v === "boolean" ? v : true;
}

/** Completed tasks to keep when the batch sweep runs. Default 0. */
export function getKeepCompleted(): number {
	const v = loadConfig().keepCompleted;
	if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return 0;
	return Math.floor(v);
}

// Named keys accepted by pi-tui's `matchesKey` (keys.js switch on the parsed base key).
// parseKeyId lowercases the id before matching, so lowercase spellings are canonical.
const SPECIAL_KEYS = new Set([
	"escape",
	"esc",
	"enter",
	"return",
	"tab",
	"space",
	"backspace",
	"delete",
	"insert",
	"clear",
	"home",
	"end",
	"pageup",
	"pagedown",
	"up",
	"down",
	"left",
	"right",
	...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);

const MODIFIERS = new Set(["ctrl", "shift", "alt", "super"]);

/** Validate a collapse-key spec against pi-tui's KeyId grammar. Exported for unit tests. */
export function isValidCollapseKeySpec(spec: string): boolean {
	// Mirror pi-tui's KeyId grammar strictly: zero or more distinct modifiers, then a
	// base key that is a single printable character or a named special key. A loose
	// check is not enough — pi-tui's `parseKeyId` takes the LAST `+`-part as the key
	// and ignores unknown parts, so a typo like `ctr+]` would silently match every
	// bare `]` keypress (and the raw terminal listener would consume them globally).
	if (!spec) return false;
	if (spec.startsWith("+") || spec.endsWith("+") || spec.includes("++")) return false;
	const parts = spec.split("+");
	const base = parts[parts.length - 1] ?? "";
	const modifiers = parts.slice(0, -1);
	if (modifiers.length !== new Set(modifiers).size) return false;
	if (!modifiers.every((m) => MODIFIERS.has(m))) return false;
	return base.length === 1 ? /[a-z0-9_\-!@#$%^&*()|~`'":;,./<>?[\]{}=\\]/.test(base) : SPECIAL_KEYS.has(base);
}

/** Resolve the collapse/expand key from config, read fresh on every call.
 *  Returns DEFAULT_COLLAPSE_KEY when the field is missing/non-string/empty/blank/
 *  invalid, COLLAPSE_KEY_OFF when set to the sentinel, or the lowercased validated
 *  spec. */
export function resolveCollapseKey(): CollapseKeySpec {
	const configured = loadConfig().collapseKey;
	const raw = typeof configured === "string" ? configured.trim().toLowerCase() : undefined;
	if (raw === undefined || raw === "") return DEFAULT_COLLAPSE_KEY;
	if (raw === COLLAPSE_KEY_OFF) return COLLAPSE_KEY_OFF;
	return isValidCollapseKeySpec(raw) ? raw : DEFAULT_COLLAPSE_KEY;
}
