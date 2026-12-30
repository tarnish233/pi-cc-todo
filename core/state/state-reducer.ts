import type { TaskMutationParams } from "./task-input.ts";
import { isTransitionValid } from "./invariants.ts";
import {
	freshEmptyState,
	isOpen,
	isPaused,
	validReason,
	type CreateTaskStatus,
	type Task,
	type TaskAction,
	type TaskState,
	type TaskStatus,
} from "./state.ts";
import { detectCycle } from "./task-graph.ts";

/**
 * Reducer outcome. Closed tagged union — adding a new action requires extending
 * this union AND `formatContent` (compiler-enforced exhaustive).
 *
 * `error` carries the message in-band so callers can pattern-match on
 * `op.kind === "error"` without a side-channel boolean.
 */
export interface UpdateItemOp {
	id: number;
	fromStatus: TaskStatus;
	toStatus: TaskStatus;
	changed: boolean;
}

export type Op =
	| { kind: "create"; taskIds: number[] }
	| { kind: "update"; updates: UpdateItemOp[]; changed: boolean }
	| { kind: "delete"; deleted: Array<{ id: number; subject: string }> }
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
const BATCH_ITEM_FIELDS = ["reason", "description", "activeForm", "status", "blockedBy", "owner", "metadata"] as const;

/** Per-task update fields: on a batch they belong to each `updates[]` item. */
const BATCH_UPDATE_FIELDS = [
	"reason",
	"subject",
	"description",
	"activeForm",
	"status",
	"blockedBy",
	"addBlockedBy",
	"removeBlockedBy",
	"owner",
	"metadata",
] as const;

function asMutationItem(value: unknown): TaskMutationParams | undefined {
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

const REASON_ERROR = "reason must be 1–200 non-blank characters for blocked/waiting only";

function validateCreateStatus(spec: TaskMutationParams, label?: string): { status: CreateTaskStatus } | { error: string } {
	const { status = "pending" } = spec;
	if (!validReason(status, spec.reason)) return { error: label ? `${label}: ${REASON_ERROR}` : REASON_ERROR };
	if (status === "pending" || status === "in_progress" || isPaused(status)) return { status };
	const prefix = label ? `${label}: ` : "";
	return { error: `${prefix}create status must be pending or in_progress, blocked or waiting (got ${String(status)})` };
}

function buildCreatedTask(id: number, spec: TaskMutationParams, subject: string, status: CreateTaskStatus): Task {
	const newTask: Task = {
		id,
		subject,
		status,
	};
	if (spec.description) newTask.description = spec.description;
	if (spec.reason) newTask.reason = spec.reason.trim();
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
		before.reason !== after.reason ||
		before.description !== after.description ||
		before.activeForm !== after.activeForm ||
		before.owner !== after.owner ||
		!sameNumberList(before.blockedBy, after.blockedBy) ||
		!sameRecord(before.metadata, after.metadata)
	);
}

function buildUpdatedTask(current: Task, spec: TaskMutationParams): Task | string {
	if (spec.blockedBy !== undefined) {
		return "use addBlockedBy or removeBlockedBy on update, not blockedBy";
	}

	const hasMutation =
		spec.subject !== undefined ||
		spec.description !== undefined ||
		spec.activeForm !== undefined ||
		spec.status !== undefined ||
		spec.reason !== undefined ||
		spec.owner !== undefined ||
		spec.metadata !== undefined ||
		(spec.addBlockedBy && spec.addBlockedBy.length > 0) ||
		(spec.removeBlockedBy && spec.removeBlockedBy.length > 0);
	if (!hasMutation) {
		return "update requires at least one mutable field: subject, description, activeForm, status, reason, owner, metadata, addBlockedBy, or removeBlockedBy";
	}

	if (spec.subject !== undefined && (typeof spec.subject !== "string" || !spec.subject.trim())) {
		return "subject must be non-empty";
	}

	let newStatus: TaskStatus = current.status;
	if (spec.status !== undefined) {
		if (!isTransitionValid(current.status, spec.status)) {
			return `illegal transition ${current.status} → ${spec.status}`;
		}
		newStatus = spec.status;
	}

	let newBlockedBy = current.blockedBy ? [...current.blockedBy] : [];
	if (spec.removeBlockedBy?.length) {
		const toRemove = new Set(spec.removeBlockedBy);
		newBlockedBy = newBlockedBy.filter((dep) => !toRemove.has(dep));
	}
	if (spec.addBlockedBy?.length) {
		for (const dep of spec.addBlockedBy) {
			if (!newBlockedBy.includes(dep)) newBlockedBy.push(dep);
		}
	}

	const newMetadata = mergeMetadata(current.metadata, spec.metadata);

	const reason = spec.reason === undefined && current.status === newStatus ? current.reason : spec.reason;
	if (!validReason(newStatus, reason)) return REASON_ERROR;
	const updated: Task = { ...current, status: newStatus };
	if (reason) updated.reason = reason.trim();
	else delete updated.reason;
	if (spec.subject !== undefined) updated.subject = spec.subject;
	if (spec.description !== undefined) {
		if (spec.description) updated.description = spec.description;
		else delete updated.description;
	}
	if (spec.activeForm !== undefined) {
		if (spec.activeForm) updated.activeForm = spec.activeForm;
		else delete updated.activeForm;
	}
	if (spec.owner !== undefined) {
		if (spec.owner) updated.owner = spec.owner;
		else delete updated.owner;
	}
	if (newBlockedBy.length) updated.blockedBy = newBlockedBy;
	else delete updated.blockedBy;
	if (newMetadata === undefined) delete updated.metadata;
	else updated.metadata = newMetadata;

	return updated;
}

function applyTaskUpdates(state: TaskState, params: TaskMutationParams): ApplyResult {
	const batch = params.updates;
	if (batch !== undefined) {
		if (params.id !== undefined) return errorResult(state, "update requires id or updates[], not both");
		const topLevel = BATCH_UPDATE_FIELDS.filter((field) => params[field] !== undefined);
		if (topLevel.length) {
			return errorResult(state, `update with updates[] takes ${topLevel.join(", ")} on each item, not at the top level`);
		}
		if (!Array.isArray(batch) || batch.length === 0) return errorResult(state, "updates[] must be non-empty");
	} else if (params.id === undefined) {
		return errorResult(state, "id or updates[] required for update");
	}

	const specs = batch ?? [params];
	const taskIndexes = new Map(state.tasks.map((task, index) => [task.id, index]));
	const seen = new Set<number>();
	const deletedIds = new Set<number>();
	const updatedIndexes: number[] = [];
	let tasks = [...state.tasks];
	for (let i = 0; i < specs.length; i++) {
		const prefix = batch ? `updates[${i}]: ` : "";
		const spec = asMutationItem(specs[i]);
		if (!spec) return errorResult(state, `${prefix}object with id required`);
		const id = spec.id;
		if (id === undefined) return errorResult(state, `${prefix}id required for update`);
		if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) {
			return errorResult(state, `${prefix}invalid task id: ${String(id)}`);
		}
		if (seen.has(id)) return errorResult(state, `${prefix}duplicate id #${id} in updates[]`);
		seen.add(id);
		const index = taskIndexes.get(id);
		if (index === undefined) return errorResult(state, `${prefix}#${id} not found`);
		const current = state.tasks[index];
		if (current.status === "deleted") return errorResult(state, `${prefix}#${id} is deleted and cannot be updated`);

		const updated = buildUpdatedTask(current, spec);
		if (typeof updated === "string") return errorResult(state, `${prefix}${updated}`);
		tasks[index] = updated;
		updatedIndexes.push(index);
		if (updated.status === "deleted") deletedIds.add(id);
	}

	// Validate against the assembled graph. Stripping deleted edges must not
	// silently erase an explicit addition made by this call.
	const findTask = (id: number): Task | undefined => {
		const index = taskIndexes.get(id);
		return index === undefined ? undefined : tasks[index];
	};
	for (let i = 0; i < specs.length; i++) {
		const deps = specs[i].addBlockedBy;
		if (!deps?.length) continue;
		const prefix = batch ? `updates[${i}]: ` : "";
		const id = tasks[updatedIndexes[i]].id;
		for (const dep of deps) {
			if (dep === id) return errorResult(state, `${prefix}cannot block #${id} on itself`);
			const prerequisite = findTask(dep);
			if (!prerequisite) return errorResult(state, `${prefix}addBlockedBy: #${dep} not found`);
			if (prerequisite.status === "deleted") return errorResult(state, `${prefix}addBlockedBy: #${dep} is deleted`);
		}
		if (detectCycle(id, findTask)) {
			return errorResult(state, `${prefix}addBlockedBy would create a cycle in the blockedBy graph`);
		}
	}

	if (deletedIds.size) tasks = stripDeletedDeps(tasks, deletedIds);
	const updates = updatedIndexes.map((index) => {
		const before = state.tasks[index];
		const after = tasks[index];
		const changed = taskChanged(before, after);
		if (!changed) tasks[index] = before;
		return { id: before.id, fromStatus: before.status, toStatus: after.status, changed };
	});
	const changed = updates.some((item) => item.changed);
	let nextState = state;
	if (changed) {
		const allDeleted = deletedIds.size > 0 && tasks.every((task) => task.status === "deleted");
		nextState = allDeleted ? freshEmptyState() : { tasks, nextId: state.nextId };
	}
	return { state: nextState, op: { kind: "update", updates, changed } };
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
	if (action !== "delete" && params.ids !== undefined) {
		return errorResult(state, "ids[] is only supported on delete; use delete with ids[] to remove specific tasks");
	}
	if (action !== "update" && params.updates !== undefined) return errorResult(state, "updates[] is only supported on update");
	if (action !== "create" && params.tasks !== undefined) return errorResult(state, "tasks[] is only supported on create");

	switch (action) {
		case "create": {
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
				const items: Array<{ spec: TaskMutationParams; subject: string; status: CreateTaskStatus }> = [];
				for (let i = 0; i < batch.length; i++) {
					const spec = asMutationItem(batch[i]);
					const subject = spec?.subject;
					if (!spec || typeof subject !== "string" || !subject.trim()) {
						return errorResult(state, `tasks[${i}]: subject required for create`);
					}
					if (spec.addBlockedBy !== undefined || spec.removeBlockedBy !== undefined) {
						return errorResult(state, `tasks[${i}]: use blockedBy on create, not addBlockedBy/removeBlockedBy`);
					}
					const checkedStatus = validateCreateStatus(spec, `tasks[${i}]`);
					if ("error" in checkedStatus) return errorResult(state, checkedStatus.error);
					items.push({ spec, subject, status: checkedStatus.status });
				}
				const siblingIds = new Set(items.map((_, i) => state.nextId + i));
				for (const item of items) {
					const blockedError = validateCreateBlockedBy(state, item.spec.blockedBy, siblingIds);
					if (blockedError) return errorResult(state, blockedError);
				}
				const created = items.map((item, i) => buildCreatedTask(state.nextId + i, item.spec, item.subject, item.status));
				return {
					state: { tasks: [...state.tasks, ...created], nextId: state.nextId + created.length },
					op: { kind: "create", taskIds: created.map((t) => t.id) },
				};
			}

			if (typeof params.subject !== "string" || !params.subject.trim()) {
				return errorResult(state, "subject required for create");
			}
			const checkedStatus = validateCreateStatus(params);
			if ("error" in checkedStatus) return errorResult(state, checkedStatus.error);
			const blockedError = validateCreateBlockedBy(state, params.blockedBy, new Set());
			if (blockedError) return errorResult(state, blockedError);
			const newTask = buildCreatedTask(state.nextId, params, params.subject, checkedStatus.status);
			return {
				state: { tasks: [...state.tasks, newTask], nextId: state.nextId + 1 },
				op: { kind: "create", taskIds: [newTask.id] },
			};
		}

		case "update":
			return applyTaskUpdates(state, params);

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
			if (params.id !== undefined && params.ids !== undefined) {
				return errorResult(state, "delete requires id or ids[], not both");
			}
			let rawIds: number[];
			if (params.ids !== undefined) {
				if (!Array.isArray(params.ids) || params.ids.length === 0) {
					return errorResult(state, "ids[] must be non-empty");
				}
				rawIds = params.ids;
			} else if (params.id !== undefined) {
				rawIds = [params.id];
			} else {
				return errorResult(state, "id or ids[] required for delete");
			}

			const seen = new Set<number>();
			const targets: Array<{ idx: number; task: Task }> = [];
			for (const targetId of rawIds) {
				if (typeof targetId !== "number" || !Number.isSafeInteger(targetId) || targetId < 1) {
					return errorResult(state, `invalid task id: ${String(targetId)}`);
				}
				if (seen.has(targetId)) continue;
				seen.add(targetId);
				const idx = state.tasks.findIndex((t) => t.id === targetId);
				if (idx === -1) return errorResult(state, `#${targetId} not found`);
				const current = state.tasks[idx];
				if (current.status === "deleted") return errorResult(state, `#${current.id} is already deleted`);
				targets.push({ idx, task: current });
			}

			const newTasks = [...state.tasks];
			for (const { idx, task } of targets) {
				newTasks[idx] = { ...task, status: "deleted" };
				delete newTasks[idx].reason;
			}
			const stripped = stripDeletedDeps(newTasks, seen);
			const hasVisible = stripped.some((t) => t.status !== "deleted");
			return {
				state: hasVisible ? { tasks: stripped, nextId: state.nextId } : freshEmptyState(),
				op: { kind: "delete", deleted: targets.map(({ task }) => ({ id: task.id, subject: task.subject })) },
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

	const hasActive = state.tasks.some(isOpen);
	if (!hasActive && keep === 0) {
		return freshEmptyState();
	}

	const keptCompletedIds = new Set(keep > 0 ? completed.slice(-keep).map((t) => t.id) : []);
	const nextTasks: Task[] = [];
	const prunedIds = new Set<number>();
	for (const task of state.tasks) {
		if (isOpen(task) || keptCompletedIds.has(task.id)) {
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
