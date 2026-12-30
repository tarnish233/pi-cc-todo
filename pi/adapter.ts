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
 *     active (`pending` / `in_progress`) work, and retires the finished batch
 *     when the next run begins (clearing and resetting `nextId` to 1 when
 *     `keepCompleted` is 0, or keeping the last `keepCompleted` completed items).
 *  2. TodoOverlay is a pure projection of TaskState — no separate render-side
 *     hidden-ID sets, so `keepCompleted`, `clearCompletedOnNewBatch: false`,
 *     compaction, and `/tree` branch switches all behave consistently.
 *  3. Prompt guidelines lead with "default to not creating a list" and drop
 *     upstream's "immediately after receiving new instructions" trigger, which
 *     made the model open a list for one-line tasks.
 *  4. English-only UI, no `@juicesharp/rpiv-config` / `rpiv-i18n` dependencies.
 *
 * Config path, widget key, and session-entry type are namespaced to `pi-cc-todo`
 * so installing this fork alongside upstream does not cross-contaminate files or
 * state entries (only one `todo` tool extension should be enabled at a time).
 */

import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { selectHasOpenTasks, selectIsBatchCompleted, selectVisibleTasks } from "../core/state/selectors.ts";
import { TOOL_NAME } from "../core/state/state.ts";
import { retireCompletedTasks } from "../core/state/state-reducer.ts";
import { POST_DISCOVERY_NUDGE, POST_DISCOVERY_NUDGE_TOOL_TURNS } from "../core/tool/guidelines.ts";
import { getClearCompletedOnNewBatch, getKeepCompleted } from "./config.ts";
import { Reconciliation } from "./session/reconcile.ts";
import { replayFromBranch, STATE_ENTRY_TYPE } from "./session/replay.ts";
import { createTodoStore, sid } from "./session/store.ts";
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
	const store = createTodoStore();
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
	// session is resumed/reloaded/switched onto via `/tree`), the next run retires
	// the finished batch (clearing and resetting `nextId` to 1 when `keepCompleted`
	// is 0, or pruning older items when `keepCompleted > 0`).
	//
	// `agent_settled` arms the per-session pending set rather than `agent_end`:
	// Pi auto-retries and auto-compacts between `agent_end` and the real idle
	// point, and `agent.continue()` emits `agent_start` again mid-run.
	const retirementPending = new Set<string>();
	const reconciliation = new Map<string, Reconciliation>();
	const discoveryRuns = new Map<string, { toolTurns: number; sawTodo: boolean; nudged: boolean }>();

	const isPrimarySession = (id: string): boolean => {
		const active = store.getActiveRenderSession();
		return active === "" || id === active;
	};

	const syncIdleRetirement = (id: string, idle: boolean): void => {
		if (idle && selectIsBatchCompleted(store.getState(id))) retirementPending.add(id);
		else retirementPending.delete(id);
	};

	const retireCompleted = (id: string): boolean => {
		if (!getClearCompletedOnNewBatch()) return false;
		const state = store.getState(id);
		if (!selectIsBatchCompleted(state)) return false;
		const next = retireCompletedTasks(state, getKeepCompleted());
		if (next === state) return false;

		// Persist before committing in-memory state so an invalidated runner proxy
		// never leaves store and session log out of sync.
		try {
			pi.appendEntry(STATE_ENTRY_TYPE, {
				action: next.tasks.length === 0 ? "clear" : "delete",
				params: { reason: "retire-completed-on-new-batch" },
				tasks: next.tasks,
				nextId: next.nextId,
			});
		} catch (e) {
			if (!isStaleCtxError(e)) throw e;
			return false;
		}
		store.setState(id, next);
		return true;
	};

	async function updateTodoOverlay(generation = lifecycleGeneration): Promise<void> {
		const hasVisibleTasks = selectVisibleTasks(store.getRenderState()).length > 0;
		if (!uiCtx || (!todoOverlay && !hasVisibleTasks)) return;

		const { TodoOverlay } = await loadTodoOverlay();
		if (generation !== lifecycleGeneration || !uiCtx) return;

		todoOverlay ??= new TodoOverlay(() => store.getRenderState());
		todoOverlay.setUICtx(uiCtx);
		todoOverlay.update();
	}

	registerTodoTool(pi, store, (id, before, after) => {
		reconciliation.get(id)?.touch(before, after, discoveryRuns.has(id));
	});
	registerTodosCommand(pi, (ctx) => store.getState(sid(ctx)));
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
			store.setState(id, replayFromBranch(ctx));
			if (resyncRetirement) {
				reconciliation.delete(id);
				syncIdleRetirement(id, idle);
			}
			isForeground = id === store.getActiveRenderSession();
		} catch (e) {
			if (!isStaleCtxError(e)) throw e;
		}
		if (isForeground) await updateTodoOverlay();
	};

	const prewarmTimer = setTimeout(() => void loadTodoOverlay().catch(() => undefined), PREWARM_DELAY_MS);
	prewarmTimer.unref?.();

	pi.on("session_start", async (_event, ctx) => {
		let id: string;
		let idle = true;
		try {
			id = sid(ctx);
			idle = typeof ctx.isIdle === "function" ? ctx.isIdle() : true;
			// Every session replays into its OWN data slot.
			store.setState(id, replayFromBranch(ctx));
		} catch (e) {
			if (!isStaleCtxError(e)) throw e;
			return;
		}
		// A resumed or `/reload`ed session ends no run, so `agent_settled` will not
		// fire at idle — arm retirement here if the restored branch already finished
		// its batch, and clear any stale flag on `/new`.
		reconciliation.delete(id);
		syncIdleRetirement(id, idle);
		if (!ctx.hasUI) return;
		if (store.getActiveRenderSession() === "") store.setActiveRenderSession(id);
		if (id !== store.getActiveRenderSession()) return;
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
		store.evictSession(s);
		if (s === "") {
			retirementPending.clear();
			reconciliation.clear();
			discoveryRuns.clear();
		} else {
			retirementPending.delete(s);
			reconciliation.delete(s);
			discoveryRuns.delete(s);
		}
		if (s === "" || s === store.getActiveRenderSession()) {
			clearTimeout(prewarmTimer);
			lifecycleGeneration++;
			uiCtx = undefined;
			try {
				todoOverlay?.dispose();
			} finally {
				todoOverlay = undefined;
				store.clearActiveRenderSession();
			}
		}
	});

	// Reads live store state at render time; do NOT call replayFromBranch here
	// (branch is stale — message_end runs after tool_execution_end).
	pi.on("tool_execution_end", async (event, ctx) => {
		if (event.toolName !== TOOL_NAME) return;
		const id = trySid(ctx);
		if (id !== undefined) {
			const run = discoveryRuns.get(id);
			if (run) run.sawTodo = true;
		}
		if (event.isError) return;
		try {
			await updateTodoOverlay();
		} catch (e) {
			if (isStaleOverlayModuleError(e)) throw e;
			console.warn(`[pi-cc-todo] overlay refresh failed (will retry on next update): ${formatError(e)}`);
		}
	});

	pi.on("turn_end", (event, ctx) => {
		const id = trySid(ctx);
		if (id === undefined) return;
		const run = discoveryRuns.get(id);
		if (!run) return;
		if (Array.isArray(event.toolResults) && event.toolResults.length > 0) {
			run.toolTurns++;
		}
	});

	// Consume only on the next run's first request. Never persist this text or
	// append it to a tool result, where it could look like new instructions.
	pi.on("context", (event, ctx) => {
		const id = trySid(ctx);
		if (id === undefined || !discoveryRuns.has(id) || !isPrimarySession(id)) return;
		const last = event.messages.at(-1);
		const reminder = reconciliation.get(id)?.take(
			store.getState(id), ctx.sessionManager,
			() => last?.role === "user" && pi.getActiveTools().includes(TOOL_NAME),
		);
		if (!reminder || last?.role !== "user") return;
		const content = typeof last.content === "string"
			? `${last.content}\n\n${reminder}`
			: [...last.content, { type: "text" as const, text: `\n\n${reminder}` }];
		return { messages: [...event.messages.slice(0, -1), { ...last, content }] };
	});

	// After brief initial discovery (2 tool-using turns) with no todo list yet,
	// attach a one-shot ephemeral reminder to the trailing toolResult so open-ended
	// prompts can still commit concrete milestones without persisting transcript clutter.
	pi.on("context", (event, ctx) => {
		const id = trySid(ctx);
		if (id === undefined) return;
		const run = discoveryRuns.get(id);
		if (!run || run.nudged || run.sawTodo || run.toolTurns < POST_DISCOVERY_NUDGE_TOOL_TURNS) return;
		if (!pi.getActiveTools().includes(TOOL_NAME) || selectHasOpenTasks(store.getState(id))) return;
		if (!Array.isArray(event.messages) || event.messages.length === 0) return;
		const lastIdx = event.messages.length - 1;
		const last = event.messages[lastIdx];
		if (!last || last.role !== "toolResult" || !Array.isArray(last.content)) return;
		run.nudged = true;
		const messages = [...event.messages];
		messages[lastIdx] = {
			...last,
			content: [...last.content, { type: "text", text: `\n\n${POST_DISCOVERY_NUDGE}` }],
		};
		return { messages };
	});

	pi.on("agent_settled", async (event, ctx) => {
		const id = trySid(ctx);
		if (id === undefined) return;
		discoveryRuns.delete(id);
		if (!isPrimarySession(id)) return;
		// Arm retirement only when the ENTIRE batch is finished (`completed` with
		// zero `pending` / `in_progress`), so multi-turn batches keep `Todos (2/4)`.
		syncIdleRetirement(id, true);
		reconciliation.get(id)?.settle(store.getState(id), event.aborted, ctx.sessionManager);
	});

	pi.on("agent_start", async (_event, ctx) => {
		const id = trySid(ctx);
		if (id === undefined) return;
		if (isPrimarySession(id) && retirementPending.delete(id)) {
			if (retireCompleted(id) && id === store.getActiveRenderSession()) {
				await updateTodoOverlay();
			}
		}
		// Low-level retries restart discovery but belong to the same settlement.
		if (isPrimarySession(id) && !reconciliation.has(id)) reconciliation.set(id, new Reconciliation());
		discoveryRuns.set(id, { toolTurns: 0, sawTodo: false, nudged: false });
	});
}
