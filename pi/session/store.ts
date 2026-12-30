import { randomUUID } from "node:crypto";
import { freshEmptyState, type TaskState } from "../../core/state/state.ts";

/** Legacy branches stay unguarded until the first explicit archive. */
export interface BatchState extends TaskState {
	batchId?: string;
	writeToken?: string;
}

export function newBatch() {
	return { batchId: randomUUID(), writeToken: randomUUID() };
}

/**
 * Read the Pi session ID without importing the runtime. Use an empty string
 * when Pi has no session ID yet.
 */
export function sid(ctx: { sessionManager: { getSessionId(): string } }): string {
	return ctx.sessionManager.getSessionId() ?? "";
}

export interface TodoStore {
	getState(sessionId: string): BatchState;
	setState(sessionId: string, next: BatchState): void;
	evictSession(sessionId: string): void;
	getRenderState(): TaskState;
	getActiveRenderSession(): string;
	setActiveRenderSession(sessionId: string): void;
	clearActiveRenderSession(): void;
}

/**
 * Instance-scoped per-session live state store.
 *
 * Partitioned by session id so child sessions inside one ExtensionRunner never
 * clobber the foreground slot, and scoped per adapter instance so independent
 * in-process sessions (e.g. parent + subagent) never cross-contaminate each
 * other's slots or foreground render pointer.
 */
export function createTodoStore(): TodoStore {
	const sessions = new Map<string, BatchState>();
	let activeRenderSession = "";

	const slotFor = (sessionId: string): BatchState => sessions.get(sessionId) ?? freshEmptyState();

	return {
		getState: slotFor,
		setState(sessionId: string, next: BatchState): void {
			sessions.set(sessionId, next);
		},
		evictSession(sessionId: string): void {
			sessions.delete(sessionId);
		},
		getRenderState(): TaskState {
			return slotFor(activeRenderSession);
		},
		getActiveRenderSession(): string {
			return activeRenderSession;
		},
		setActiveRenderSession(sessionId: string): void {
			activeRenderSession = sessionId;
		},
		clearActiveRenderSession(): void {
			activeRenderSession = "";
		},
	};
}
