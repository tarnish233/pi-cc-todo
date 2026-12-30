import { type Static, type TUnsafe, Type } from "typebox";
import { CREATE_TASK_STATUSES, PAUSED_STATUSES, TASK_ACTIONS, TASK_STATUSES } from "../../core/state/state.ts";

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

// ---------------------------------------------------------------------------
// TypeBox parameter schema — every `description` doubles as LLM-facing prompt
// copy.
// ---------------------------------------------------------------------------

const TaskIdSchema = Type.Integer();
const statuses = [...TASK_STATUSES, ...PAUSED_STATUSES] as const;
const reason = Type.Optional(Type.String());

const CreateTaskInputSchema = Type.Object({
	subject: Type.String(),
	description: Type.Optional(Type.String()),
	activeForm: Type.Optional(Type.String()),
	status: Type.Optional(StringEnum([...CREATE_TASK_STATUSES, ...PAUSED_STATUSES] as const)),
	reason,
	blockedBy: Type.Optional(Type.Array(TaskIdSchema, { description: "Existing ids only." })),
	owner: Type.Optional(Type.String()),
	metadata: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

const UpdateTaskInputSchema = Type.Object({
	id: TaskIdSchema,
	subject: Type.Optional(Type.String()),
	description: Type.Optional(Type.String()),
	activeForm: Type.Optional(Type.String()),
	status: Type.Optional(StringEnum(statuses)),
	reason,
	addBlockedBy: Type.Optional(Type.Array(TaskIdSchema)),
	removeBlockedBy: Type.Optional(Type.Array(TaskIdSchema)),
	owner: Type.Optional(Type.String()),
	metadata: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

export const TodoParamsSchema = Type.Object({
	action: StringEnum(TASK_ACTIONS, {
		description: "Required in every call.",
	}),
	subject: Type.Optional(Type.String({ description: "Short imperative title (single create)." })),
	description: Type.Optional(Type.String({ description: "Task details." })),
	activeForm: Type.Optional(Type.String({ description: "Present-continuous label while in_progress." })),
	status: Type.Optional(
		StringEnum(statuses, {
			description: "Create excludes completed/deleted.",
		}),
	),
	reason,
	blockedBy: Type.Optional(Type.Array(TaskIdSchema, { description: "Prerequisite ids (create)." })),
	addBlockedBy: Type.Optional(Type.Array(TaskIdSchema, { description: "Add prerequisite ids (update)." })),
	removeBlockedBy: Type.Optional(Type.Array(TaskIdSchema, { description: "Remove prerequisite ids (update)." })),
	owner: Type.Optional(Type.String({ description: "Owner." })),
	metadata: Type.Optional(
		Type.Record(Type.String(), Type.Unknown(), { description: "Metadata (null deletes key on update)." }),
	),
	id: Type.Optional(Type.Integer({ description: "Task id (update/get/delete)." })),
	ids: Type.Optional(Type.Array(TaskIdSchema, { description: "Batch delete ids (not with id)." })),
	includeDeleted: Type.Optional(Type.Boolean({ description: "Include deleted in list." })),
	tasks: Type.Optional(
		Type.Array(CreateTaskInputSchema, {
			description: "Batch create items (omit top-level subject/fields); add deps via update.",
		}),
	),
	updates: Type.Optional(
		Type.Array(UpdateTaskInputSchema, {
			description: "Batch update items (omit top-level id/fields).",
		}),
	),
});

export type TodoParams = Static<typeof TodoParamsSchema>;
