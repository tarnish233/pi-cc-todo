import { type Static, type TUnsafe, Type } from "typebox";
import {
	STATE_ENTRY_TYPE,
	TOOL_NAME,
	type Task,
	type TaskAction,
	type TaskDetails,
	type TaskStatus,
} from "../state/state.ts";

export { STATE_ENTRY_TYPE, TOOL_NAME, type Task, type TaskAction, type TaskDetails, type TaskStatus };
export type { CreateTaskInput, TaskMutationParams } from "../state/task-input.ts";

/**
 * A `{ type: "string", enum }` schema, the form Google's API and other providers accept where
 * anyOf/const unions fail. Local rather than pi-ai's `StringEnum`, whose return type changed in
 * Pi 1.5 to one typebox's `Static` reads as `unknown`; the JSON sent is the same on any Pi.
 */
function StringEnum<const T extends readonly string[]>(
	values: T,
	options?: { description?: string },
): TUnsafe<T[number]> {
	return Type.Unsafe<T[number]>({ type: "string", enum: values, ...options });
}

export const TOOL_LABEL = "Todo";
export const COMMAND_NAME = "todos";

// ---------------------------------------------------------------------------
// User-facing strings (kept stable for /todos UX parity).
// ---------------------------------------------------------------------------

export const ERR_REQUIRES_INTERACTIVE = "/todos requires interactive mode";
export const MSG_NO_TODOS = "No todos yet. Ask the agent to add some!";

// ---------------------------------------------------------------------------
// TypeBox parameter schema — every `description` doubles as LLM-facing prompt
// copy. Field order and wording are pinned by registration tests.
// ---------------------------------------------------------------------------

const CreateTaskInputSchema = Type.Object({
	subject: Type.String(),
	description: Type.Optional(Type.String()),
	activeForm: Type.Optional(Type.String()),
	blockedBy: Type.Optional(Type.Array(Type.Number(), { description: "Existing ids only (not same-batch items)." })),
	owner: Type.Optional(Type.String()),
	metadata: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

export const TodoParamsSchema = Type.Object({
	action: StringEnum(["create", "update", "list", "get", "delete", "clear"] as const, {
		description: "Required in every call.",
	}),
	subject: Type.Optional(Type.String({ description: "Short imperative title (single create)." })),
	description: Type.Optional(Type.String({ description: "Task details." })),
	activeForm: Type.Optional(
		Type.String({ description: "Present-continuous label while in_progress (e.g. 'running tests')." }),
	),
	status: Type.Optional(
		StringEnum(["pending", "in_progress", "completed", "deleted"] as const, {
			description: "Status (update: pending→in_progress→completed, or deleted) or list filter.",
		}),
	),
	blockedBy: Type.Optional(Type.Array(Type.Number(), { description: "Prerequisite ids (create)." })),
	addBlockedBy: Type.Optional(Type.Array(Type.Number(), { description: "Add prerequisite ids (update)." })),
	removeBlockedBy: Type.Optional(Type.Array(Type.Number(), { description: "Remove prerequisite ids (update)." })),
	owner: Type.Optional(Type.String({ description: "Owner." })),
	metadata: Type.Optional(
		Type.Record(Type.String(), Type.Unknown(), { description: "Metadata (null deletes key on update)." }),
	),
	id: Type.Optional(Type.Number({ description: "Task id (update/get/delete)." })),
	includeDeleted: Type.Optional(Type.Boolean({ description: "Include deleted in list." })),
	tasks: Type.Optional(
		Type.Array(CreateTaskInputSchema, {
			description: "Batch create independent tasks (mutually exclusive with subject). For dependent steps, create prerequisites first or link via update addBlockedBy.",
		}),
	),
});

export type TodoParams = Static<typeof TodoParamsSchema>;
