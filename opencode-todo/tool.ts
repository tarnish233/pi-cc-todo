import type { TaskAction } from "./shared/state/state.ts";
import type { TaskMutationParams } from "./shared/state/task-input.ts";

const id = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;
const ids = { type: "array", items: id } as const;
const createFields = {
  subject: { type: "string", description: "Short task title." },
  description: { type: "string", description: "Task details." },
  activeForm: { type: "string", description: "Present-continuous label while in progress." },
  blockedBy: { ...ids, description: "Prerequisite IDs that already exist." },
  owner: { type: "string" },
  metadata: { type: "object", additionalProperties: true },
} as const;

export const inputSchema = {
  type: "object",
  required: ["action"],
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: ["create", "update", "list", "get", "delete", "clear"] },
    ...createFields,
    id,
    status: { type: "string", enum: ["pending", "in_progress", "completed", "deleted"] },
    addBlockedBy: ids,
    removeBlockedBy: ids,
    includeDeleted: { type: "boolean" },
    tasks: {
      type: "array",
      description: "Batch create independent tasks; omit the top-level subject.",
      minItems: 1,
      items: { type: "object", required: ["subject"], additionalProperties: false, properties: createFields },
    },
  },
} as const;

export type TodoInput = TaskMutationParams & { action: TaskAction };

export const description = `Track the current session's work. For 3+ distinct steps, multiple requests, or an explicit planning request, start with create; skip for Q&A or quick work. Use subject for one task or tasks[] for a batch. Use list to recover the current tasks and update by id as work changes, keeping at most one task in_progress at a time. Mark a task completed only when done. Keep the completed steps visible until the batch finishes; completed batches are retired when the next run starts. Use get to inspect one task and delete for obsolete tasks.`;
