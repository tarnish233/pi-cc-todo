/**
 * pi-cc-todo — Pi extension. Registers the `todo` tool, `/todos` slash
 * command, and the persistent TodoOverlay widget.
 *
 * Forked from @juicesharp/rpiv-todo 2.16.0 (MIT). Tool name `todo` is kept
 * verbatim: it is the persistence key for branch replay and the name every
 * prompt guideline refers to. Deliberate changes from upstream:
 *
 *  1. Completed tasks are RETIRED in state, not masked in the render layer.
 *     Upstream kept them in TaskState forever and only hid them inside
 *     TodoOverlay, so every compaction reset that mask and re-flooded the panel.
 *     This fork keeps full `Todos (done/total)` progress while a batch still has
 *     active (`pending` / `in_progress`) work, and turns the finished batch into
 *     tombstones when the next run begins (see retireCompleted() below).
 *  2. TodoOverlay is a pure projection of TaskState — no separate render-side
 *     hidden-ID sets, so `keepCompleted`, `clearCompletedOnNewBatch: false`,
 *     compaction, and `/tree` branch switches all behave consistently.
 *  3. Prompt guidelines lead with "default to not creating a list" and drop
 *     upstream's "immediately after receiving new instructions" trigger, which
 *     made the model open a list for one-line tasks.
 *  4. English-only UI, no `@juicesharp/rpiv-config` / `rpiv-i18n` dependencies.
 *     `t(key, fallback)` survives in tui/labels.ts as a plain passthrough so
 *     the render call sites stay diffable against upstream.
 *
 * Config path, widget key, and session-entry type are namespaced to `pi-cc-todo`
 * so installing this fork alongside upstream does not cross-contaminate files or
 * state entries (only one `todo` tool extension should be enabled at a time).
 */

import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { selectIsBatchCompleted, selectVisibleTasks } from "../core/state/selectors.ts";
import { TOOL_NAME } from "../core/state/state.ts";
import { retireCompletedTasks } from "../core/state/state-reducer.ts";
import { registerAskUserQuestionTimeoutConfig } from "./ask-user-question-timeout.ts";
import { getClearCompletedOnNewBatch, getKeepCompleted } from "./config.ts";
import { replayFromBranch, STATE_ENTRY_TYPE } from "./session/replay.ts";
import {
	clearActiveRenderSession,
	commitState,
	evictSession,
	getActiveRenderSession,
	getRenderState,
	getState,
	replaceState,
	setActiveRenderSession,
	sid,
} from "./session/store.ts";
import { registerTodoTool } from "./tool/register.ts";
import { registerCollapseShortcut, registerTodosCommand } from "./tui/commands.ts";
import {
	isStaleOverlayModuleError,
	makeTodoOverlayLoader,
	PREWARM_DELAY_MS,
	type TodoOverlayImporter,
} from "./tui/load-overlay.ts";
import type { TodoOverlay } from "./tui/todo-overlay.ts";

// pi-core's ExtensionRunner throws this exact phrase from an invalidated ctx
// proxy after session replacement/reload. Match the stable substring so genuine
// replay bugs still propagate instead of being silently swallowed.
function isStaleCtxError(e: unknown): boolean {
	return /stale after session replacement/.test(String(e));
}

/** Extract session id, returning `undefined` when `ctx` is an invalidated proxy. */
function trySid(ctx: Parameters<typeof sid>[0]): string | undefined {
	try {
		return sid(ctx);
	} catch (e) {
		if (!isStaleCtxError(e)) throw e;
		return undefined;
	}
}

function formatError(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

export default function (pi: ExtensionAPI, importOverlay?: TodoOverlayImporter) {
	let todoOverlay: TodoOverlay | undefined;
	const loadTodoOverlay = makeTodoOverlayLoader(importOverlay);
	let uiCtx: ExtensionUIContext | undefined;
	let lifecycleGeneration = 0;

	// ── Completed-batch retirement ─────────────────────────────────────────
	// Upstream only ever HID completed rows in the render layer, so they stayed
	// in TaskState forever and reappeared on every compaction. This fork retires
	// them in state at the natural batch boundary: while `pending` / `in_progress`
	// tasks remain, `Todos (done/total)` keeps full progress across turns; once
	// the entire batch is `completed` and the run settles (or an already-settled
	// session is resumed/reloaded/switched onto via `/tree`), the next run turns
	// those finished tasks into tombstones (sparing `keepCompleted`).
	//
	// `agent_settled` arms the per-session pending set rather than `agent_end`:
	// Pi auto-retries and auto-compacts between `agent_end` and the real idle
	// point, and `agent.continue()` emits `agent_start` again mid-run.
	const retirementPending = new Set<string>();

	const isPrimarySession = (id: string): boolean => {
		const active = getActiveRenderSession();
		return active === "" || id === active;
	};

	const syncIdleRetirement = (id: string, idle: boolean): void => {
		if (idle && selectIsBatchCompleted(getState(id))) retirementPending.add(id);
		else retirementPending.delete(id);
	};

	const retireCompleted = (id: string): boolean => {
		if (!getClearCompletedOnNewBatch()) return false;
		const state = getState(id);
		if (!selectIsBatchCompleted(state)) return false;
		const next = retireCompletedTasks(state, getKeepCompleted());
		if (next === state) return false;

		// Persist before committing in-memory state so an invalidated runner proxy
		// never leaves store and session log out of sync.
		try {
			pi.appendEntry(STATE_ENTRY_TYPE, {
				action: "delete",
				params: { reason: "retire-completed-on-new-batch" },
				tasks: next.tasks,
				nextId: next.nextId,
			});
		} catch (e) {
			if (!isStaleCtxError(e)) throw e;
			return false;
		}
		commitState(id, next);
		return true;
	};

	async function updateTodoOverlay(generation = lifecycleGeneration): Promise<void> {
		const hasVisibleTasks = selectVisibleTasks(getRenderState()).length > 0;
		if (!uiCtx || (!todoOverlay && !hasVisibleTasks)) return;

		const { TodoOverlay } = await loadTodoOverlay();
		if (generation !== lifecycleGeneration || !uiCtx) return;

		todoOverlay ??= new TodoOverlay(getRenderState);
		todoOverlay.setUICtx(uiCtx);
		todoOverlay.update();
	}

	registerTodoTool(pi);
	registerTodosCommand(pi, (ctx) => getState(sid(ctx)));
	registerAskUserQuestionTimeoutConfig(pi);
	registerCollapseShortcut(pi, () => todoOverlay);

	// Re-key a session's slot from its branch, then refresh the overlay only when
	// the refreshed session IS the foreground. Shared by session_compact (same
	// branch — preserve current retirement arming) and session_tree (different
	// branch — resync retirement arming to the target branch's state).
	const replayAndRefresh = async (
		ctx: Parameters<typeof sid>[0] & Parameters<typeof replayFromBranch>[0] & { isIdle?: () => boolean },
		resyncRetirement: boolean,
	): Promise<void> => {
		let isForeground = false;
		try {
			const id = sid(ctx);
			const idle = typeof ctx.isIdle === "function" ? ctx.isIdle() : true;
			replaceState(id, replayFromBranch(ctx));
			if (resyncRetirement) syncIdleRetirement(id, idle);
			isForeground = id === getActiveRenderSession();
		} catch (e) {
			if (!isStaleCtxError(e)) throw e;
		}
		if (isForeground) await updateTodoOverlay();
	};

	pi.on("session_start", async (_event, ctx) => {
		let id: string;
		let idle = true;
		try {
			id = sid(ctx);
			idle = typeof ctx.isIdle === "function" ? ctx.isIdle() : true;
			// Every session replays into its OWN data slot.
			replaceState(id, replayFromBranch(ctx));
		} catch (e) {
			if (!isStaleCtxError(e)) throw e;
			return;
		}
		// A resumed or `/reload`ed session ends no run, so `agent_settled` will not
		// fire at idle — arm retirement here if the restored branch already finished
		// its batch, and clear any stale flag on `/new`.
		syncIdleRetirement(id, idle);
		if (!ctx.hasUI) return;
		if (getActiveRenderSession() === "") setActiveRenderSession(id);
		if (id !== getActiveRenderSession()) return;
		const generation = ++lifecycleGeneration;
		uiCtx = ctx.ui;
		await updateTodoOverlay(generation);
	});

	pi.on("session_compact", async (_event, ctx) => {
		await replayAndRefresh(ctx, false);
	});

	pi.on("session_tree", async (_event, ctx) => {
		await replayAndRefresh(ctx, true);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		const s = trySid(ctx) ?? "";
		evictSession(s);
		if (s === "") retirementPending.clear();
		else retirementPending.delete(s);
		if (s === "" || s === getActiveRenderSession()) {
			lifecycleGeneration++;
			uiCtx = undefined;
			try {
				todoOverlay?.dispose();
			} finally {
				todoOverlay = undefined;
				clearActiveRenderSession();
			}
		}
	});

	// Reads live store state at render time; do NOT call replayFromBranch here
	// (branch is stale — message_end runs after tool_execution_end).
	pi.on("tool_execution_end", async (event) => {
		if (event.toolName !== TOOL_NAME || event.isError) return;
		try {
			await updateTodoOverlay();
		} catch (e) {
			if (isStaleOverlayModuleError(e)) throw e;
			console.warn(`[pi-cc-todo] overlay refresh failed (will retry on next update): ${formatError(e)}`);
		}
	});

	const prewarmTimer = setTimeout(() => void loadTodoOverlay().catch(() => undefined), PREWARM_DELAY_MS);
	prewarmTimer.unref?.();

	pi.on("agent_settled", async (_event, ctx) => {
		const id = trySid(ctx);
		if (id === undefined || !isPrimarySession(id)) return;
		// Arm retirement only when the ENTIRE batch is finished (`completed` with
		// zero `pending` / `in_progress`), so multi-turn batches keep `Todos (2/4)`.
		syncIdleRetirement(id, true);
	});

	pi.on("agent_start", async (_event, ctx) => {
		const id = trySid(ctx);
		if (id === undefined || !isPrimarySession(id)) return;
		if (!retirementPending.delete(id)) return;
		if (retireCompleted(id) && id === getActiveRenderSession()) {
			await updateTodoOverlay();
		}
	});
}
