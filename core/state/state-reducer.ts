import type { TaskMutationParams } from "./task-input.ts";
import { isTransitionValid } from "./invariants.ts";
import { freshEmptyState, type Task, type TaskAction, type TaskState, type TaskStatus } from "./state.ts";
import { detectCycle } from "./task-graph.ts";

/**
 * Reducer outcome. Closed tagged union — adding a new action requires extending
 * this union AND `formatContent` (compiler-enforced exhaustive).
 *
 * `error` carries the message in-band so callers can pattern-match on
 * `op.kind === "error"` without a side-channel boolean.
 */
export type Op =
	| { kind: "create"; taskIds: number[] }
	| { kind: "update"; id: number; fromStatus: TaskStatus; toStatus: TaskStatus; changed: boolean }
	| { kind: "delete"; id: number; subject: string }
	| { kind: "list"; statusFilter?: TaskStatus; includeDeleted: boolean }
	| { kind: "get"; task: Task }
	| { kind: "clear"; count: number; changed: boolean }
	| { kind: "error"; message: string };

export interface ApplyResult {
	state: TaskState;
	op: Op;
}

/**
 * True when `op` changed the task state — the calls whose post-commit snapshot
 * must be persisted for replay. Reads (`list`/`get`), failures, and no-effect
 * updates/clears leave state untouched. Exhaustive over `Op`.
 */
export function changesState(op: Op): boolean {
	switch (op.kind) {
		case "create":
		case "delete":
			return true;
		case "update":
		case "clear":
			return op.changed;
		case "list":
		case "get":
		case "error":
			return false;
	}
}

function errorResult(state: TaskState, message: string): ApplyResult {
	return { state, op: { kind: "error", message } };
}

/** Per-task create fields: on a batch they belong to each `tasks[]` item. */
const BATCH_ITEM_FIELDS = ["description", "activeForm", "blockedBy", "owner", "metadata"] as const;

function asCreateItem(value: unknown): TaskMutationParams | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as TaskMutationParams;
}

function mergeMetadata(
	current: Record<string, unknown> | undefined,
	patch: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
	if (!patch || typeof patch !== "object" || Array.isArray(patch)) return current;
	const merged: Record<string, unknown> = { ...(current ?? {}) };
	for (const [k, v] of Object.entries(patch)) {
		if (v === null || v === undefined) delete merged[k];
		else merged[k] = v;
	}
	return Object.keys(merged).length ? merged : undefined;
}

function buildCreatedTask(id: number, spec: TaskMutationParams, subject: string): Task {
	const newTask: Task = {
		id,
		subject,
		status: "pending",
	};
	if (spec.description) newTask.description = spec.description;
	if (spec.activeForm) newTask.activeForm = spec.activeForm;
	if (spec.blockedBy?.length) newTask.blockedBy = [...new Set(spec.blockedBy)];
	if (spec.owner) newTask.owner = spec.owner;
	const metadata = mergeMetadata(undefined, spec.metadata);
	if (metadata) newTask.metadata = metadata;
	return newTask;
}

function validateCreateBlockedBy(
	state: TaskState,
	blockedBy: number[] | undefined,
	siblingIds: ReadonlySet<number>,
): string | undefined {
	if (!blockedBy?.length) return undefined;
	for (const dep of blockedBy) {
		if (siblingIds.has(dep)) {
			return `blockedBy: #${dep} is another item in this batch; create the prerequisite first, then the dependent with blockedBy`;
		}
		const depTask = state.tasks.find((t) => t.id === dep);
		if (!depTask) return `blockedBy: #${dep} not found`;
		if (depTask.status === "deleted") return `blockedBy: #${dep} is deleted`;
	}
	return undefined;
}

function stripDeletedDeps(tasks: readonly Task[], removedIds: ReadonlySet<number>): Task[] {
	return tasks.map((t) => {
		if (t.status === "deleted" || !t.blockedBy?.some((dep) => removedIds.has(dep))) return t;
		const filtered = t.blockedBy.filter((dep) => !removedIds.has(dep));
		if (filtered.length) return { ...t, blockedBy: filtered };
		const next = { ...t };
		delete next.blockedBy;
		return next;
	});
}

function sameNumberList(a: number[] | undefined, b: number[] | undefined): boolean {
	const x = a ?? [];
	const y = b ?? [];
	return x.length === y.length && x.every((v, i) => v === y[i]);
}

function sameJsonValue(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJsonValue(v, b[i]));
	}
	const ra = a as Record<string, unknown>;
	const rb = b as Record<string, unknown>;
	const keysA = Object.keys(ra);
	const keysB = Object.keys(rb);
	if (keysA.length !== keysB.length) return false;
	return keysA.every((k) => Object.hasOwn(rb, k) && sameJsonValue(ra[k], rb[k]));
}

function sameRecord(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined): boolean {
	return sameJsonValue(a ?? null, b ?? null);
}

/**
 * Did this `update` change anything? Compares the task before/after the params
 * are applied. A no-effect update — `status` set to its current value, or any
 * field re-sent unchanged — returns false, letting the response envelope say
 * "No change" instead of "Updated #N". Without this, a no-op update is
 * indistinguishable from a real mutation, which can drive a model to re-issue
 * the same call in a loop.
 *
 * blockedBy is order-sensitive (the reducer preserves insertion order);
 * metadata uses structural JSON value equality (independent of key order).
 */
function taskChanged(before: Task, after: Task): boolean {
	return (
		before.subject !== after.subject ||
		before.status !== after.status ||
		before.description !== after.description ||
		before.activeForm !== after.activeForm ||
		before.owner !== after.owner ||
		!sameNumberList(before.blockedBy, after.blockedBy) ||
		!sameRecord(before.metadata, after.metadata)
	);
}

/**
 * Pure reducer: (state, action, params) → (state, op). The caller owns
 * persistence and formats the result separately.
 *
 * Validation is in-line: structural guards (`subject required`, `id required`,
 * `at least one mutable field`) plus state-aware checks (transition legality,
 * dangling/deleted blockedBy, self-block, cycles).
 */
export function applyTaskMutation(state: TaskState, action: TaskAction, params: TaskMutationParams): ApplyResult {
	switch (action) {
		case "create": {
			if (params.status !== undefined) {
				return errorResult(state, "status cannot be set on create; new tasks always start as pending");
			}
			if (params.addBlockedBy !== undefined || params.removeBlockedBy !== undefined) {
				return errorResult(state, "use blockedBy on create, not addBlockedBy/removeBlockedBy");
			}

			const batch = params.tasks;

			if (Array.isArray(batch) && params.subject !== undefined) {
				return errorResult(state, "create requires subject or tasks[], not both");
			}

			if (Array.isArray(batch)) {
				// Each item carries its own fields; a top-level one would apply to no item.
				const topLevel = BATCH_ITEM_FIELDS.filter((field) => params[field] !== undefined);
				if (topLevel.length) {
					return errorResult(
						state,
						`create with tasks[] takes ${topLevel.join(", ")} on each item, not at the top level`,
					);
				}
				if (batch.length === 0) {
					return errorResult(state, "tasks[] must be non-empty");
				}
				const items: Array<{ spec: TaskMutationParams; subject: string }> = [];
				for (let i = 0; i < batch.length; i++) {
					const spec = asCreateItem(batch[i]);
					const subject = spec?.subject;
					if (!spec || typeof subject !== "string" || !subject.trim()) {
						return errorResult(state, `tasks[${i}]: subject required for create`);
					}
					items.push({ spec, subject });
				}
				const siblingIds = new Set(items.map((_, i) => state.nextId + i));
				for (const item of items) {
					const blockedError = validateCreateBlockedBy(state, item.spec.blockedBy, siblingIds);
					if (blockedError) return errorResult(state, blockedError);
				}
				const created = items.map((item, i) => buildCreatedTask(state.nextId + i, item.spec, item.subject));
				return {
					state: { tasks: [...state.tasks, ...created], nextId: state.nextId + created.length },
					op: { kind: "create", taskIds: created.map((t) => t.id) },
				};
			}

			if (typeof params.subject !== "string" || !params.subject.trim()) {
				return errorResult(state, "subject required for create");
			}
			const blockedError = validateCreateBlockedBy(state, params.blockedBy, new Set());
			if (blockedError) return errorResult(state, blockedError);
			const newTask = buildCreatedTask(state.nextId, params, params.subject);
			return {
				state: { tasks: [...state.tasks, newTask], nextId: state.nextId + 1 },
				op: { kind: "create", taskIds: [newTask.id] },
			};
		}

		case "update": {
			if (params.id === undefined) return errorResult(state, "id required for update");
			if (params.blockedBy !== undefined) {
				return errorResult(state, "use addBlockedBy or removeBlockedBy on update, not blockedBy");
			}
			const idx = state.tasks.findIndex((t) => t.id === params.id);
			if (idx === -1) return errorResult(state, `#${params.id} not found`);
			const current = state.tasks[idx];
			if (current.status === "deleted") {
				return errorResult(state, `#${current.id} is deleted and cannot be updated`);
			}

			const hasMutation =
				params.subject !== undefined ||
				params.description !== undefined ||
				params.activeForm !== undefined ||
				params.status !== undefined ||
				params.owner !== undefined ||
				params.metadata !== undefined ||
				(params.addBlockedBy && params.addBlockedBy.length > 0) ||
				(params.removeBlockedBy && params.removeBlockedBy.length > 0);
			if (!hasMutation)
				return errorResult(
					state,
					"update requires at least one mutable field: subject, description, activeForm, status, owner, metadata, addBlockedBy, or removeBlockedBy",
				);

			if (params.subject !== undefined && (typeof params.subject !== "string" || !params.subject.trim())) {
				return errorResult(state, "subject must be non-empty");
			}

			let newStatus: TaskStatus = current.status;
			if (params.status !== undefined) {
				if (!isTransitionValid(current.status, params.status)) {
					return errorResult(state, `illegal transition ${current.status} → ${params.status}`);
				}
				newStatus = params.status;
			}

			let newBlockedBy = current.blockedBy ? [...current.blockedBy] : [];
			if (params.removeBlockedBy?.length) {
				const toRemove = new Set(params.removeBlockedBy);
				newBlockedBy = newBlockedBy.filter((dep) => !toRemove.has(dep));
			}
			if (params.addBlockedBy?.length) {
				for (const dep of params.addBlockedBy) {
					if (dep === current.id) return errorResult(state, `cannot block #${current.id} on itself`);
					const depTask = state.tasks.find((t) => t.id === dep);
					if (!depTask) return errorResult(state, `addBlockedBy: #${dep} not found`);
					if (depTask.status === "deleted") return errorResult(state, `addBlockedBy: #${dep} is deleted`);
					if (!newBlockedBy.includes(dep)) newBlockedBy.push(dep);
				}
				if (detectCycle(state.tasks, current.id, newBlockedBy)) {
					return errorResult(state, "addBlockedBy would create a cycle in the blockedBy graph");
				}
			}

			const newMetadata = mergeMetadata(current.metadata, params.metadata);

			const updated: Task = { ...current, status: newStatus };
			if (params.subject !== undefined) updated.subject = params.subject;
			if (params.description !== undefined) {
				if (params.description) updated.description = params.description;
				else delete updated.description;
			}
			if (params.activeForm !== undefined) {
				if (params.activeForm) updated.activeForm = params.activeForm;
				else delete updated.activeForm;
			}
			if (params.owner !== undefined) {
				if (params.owner) updated.owner = params.owner;
				else delete updated.owner;
			}
			if (newBlockedBy.length) updated.blockedBy = newBlockedBy;
			else delete updated.blockedBy;
			if (newMetadata === undefined) delete updated.metadata;
			else updated.metadata = newMetadata;

			let newTasks = [...state.tasks];
			newTasks[idx] = updated;
			if (newStatus === "deleted") {
				newTasks = stripDeletedDeps(newTasks, new Set([updated.id]));
			}
			const changed = taskChanged(current, updated);
			return {
				state: changed ? { tasks: newTasks, nextId: state.nextId } : state,
				op: {
					kind: "update",
					id: updated.id,
					fromStatus: current.status,
					toStatus: newStatus,
					changed,
				},
			};
		}

		case "list": {
			return {
				state,
				op: {
					kind: "list",
					includeDeleted: params.includeDeleted === true,
					...(params.status !== undefined ? { statusFilter: params.status } : {}),
				},
			};
		}

		case "get": {
			if (params.id === undefined) return errorResult(state, "id required for get");
			const task = state.tasks.find((t) => t.id === params.id);
			if (!task) return errorResult(state, `#${params.id} not found`);
			return { state, op: { kind: "get", task } };
		}

		case "delete": {
			if (params.id === undefined) return errorResult(state, "id required for delete");
			const idx = state.tasks.findIndex((t) => t.id === params.id);
			if (idx === -1) return errorResult(state, `#${params.id} not found`);
			const current = state.tasks[idx];
			if (current.status === "deleted") return errorResult(state, `#${current.id} is already deleted`);
			const updated: Task = { ...current, status: "deleted" };
			const newTasks = [...state.tasks];
			newTasks[idx] = updated;
			return {
				state: { tasks: stripDeletedDeps(newTasks, new Set([updated.id])), nextId: state.nextId },
				op: { kind: "delete", id: updated.id, subject: updated.subject },
			};
		}

		case "clear": {
			const count = state.tasks.length;
			const changed = count > 0 || state.nextId !== 1;
			return {
				state: changed ? { tasks: [], nextId: 1 } : state,
				op: { kind: "clear", count, changed },
			};
		}
	}
}

/**
 * Retire finished tasks once a batch has completed:
 * - `keepCompleted === 0` (default) on a settled batch: clear all tasks and
 *   reset `nextId` to `1` so the next batch starts cleanly at `#1` and
 *   persisted snapshots do not grow with old history.
 * - `keepCompleted > 0`: keep only the most recent `keepCompleted` completed
 *   tasks (pruning older completed tasks and stale tombstones, and stripping
 *   dangling `blockedBy` references) while keeping `nextId` monotonic.
 *
 * Pure single-pass transition; returns `state` by reference when nothing changes.
 */
export function retireCompletedTasks(state: TaskState, keepCompleted = 0): TaskState {
	const completed = state.tasks.filter((t) => t.status === "completed");
	const keep = Math.max(0, Math.floor(keepCompleted));
	if (completed.length === 0) return state;

	const hasActive = state.tasks.some((t) => t.status === "pending" || t.status === "in_progress");
	if (!hasActive && keep === 0) {
		return freshEmptyState();
	}

	const keptCompletedIds = new Set(keep > 0 ? completed.slice(-keep).map((t) => t.id) : []);
	const nextTasks: Task[] = [];
	const prunedIds = new Set<number>();
	for (const task of state.tasks) {
		if (task.status === "pending" || task.status === "in_progress" || keptCompletedIds.has(task.id)) {
			nextTasks.push(task);
		} else {
			prunedIds.add(task.id);
		}
	}
	if (prunedIds.size === 0) return state;

	return {
		tasks: stripDeletedDeps(nextTasks, prunedIds),
		nextId: state.nextId,
	};
}
