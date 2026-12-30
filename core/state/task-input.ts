import type { CreateTaskStatus, TaskStatus } from "./state.ts";

/** One item in a batch create payload. */
export interface CreateTaskInput {
	reason?: string;
	subject: string;
	description?: string;
	activeForm?: string;
	status?: CreateTaskStatus;
	blockedBy?: number[];
	owner?: string;
	metadata?: Record<string, unknown>;
}

/** One item in a batch update payload. */
export interface UpdateTaskInput {
	reason?: string;
	id: number;
	subject?: string;
	description?: string;
	activeForm?: string;
	status?: TaskStatus;
	addBlockedBy?: number[];
	removeBlockedBy?: number[];
	owner?: string;
	metadata?: Record<string, unknown>;
}

/** Input shared by the reducer and the host-specific tool adapters. */
export interface TaskMutationParams {
	reason?: string;
	[key: string]: unknown;
	subject?: string;
	description?: string;
	activeForm?: string;
	status?: TaskStatus;
	blockedBy?: number[];
	addBlockedBy?: number[];
	removeBlockedBy?: number[];
	owner?: string;
	metadata?: Record<string, unknown>;
	id?: number;
	/** Batch delete IDs. One-of with `id` on `delete`. */
	ids?: number[];
	includeDeleted?: boolean;
	/** Batch create items. One-of with `subject` on `create`. */
	tasks?: CreateTaskInput[];
	/** Batch update items. One-of with `id` on `update`. */
	updates?: UpdateTaskInput[];
}
