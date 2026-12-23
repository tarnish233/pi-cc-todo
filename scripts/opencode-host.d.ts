// Minimal ambient declarations for OpenCode V2 runtime modules used only by
// `scripts/typecheck.mjs` so changes in `core/` are typechecked against
// `opencode-todo/` without requiring OpenCode's host packages in npm.

declare module "@opencode/plugin/rpc" {
	export interface RpcDefinition {
		id: string;
		methods?: Record<string, { input?: unknown; output?: unknown }>;
		events?: Record<string, { schema?: unknown }>;
	}
	export const Rpc: {
		define<T extends RpcDefinition>(def: T): T;
	};
}

declare module "@opencode/plugin" {
	export interface PluginToolContext {
		sessionID: string;
		messageID: string;
		agent: string;
		id: string;
		signal: AbortSignal;
	}
	export interface PluginToolSpec {
		name: string;
		description: string;
		input: unknown;
		options?: Record<string, unknown>;
		execute(
			value: unknown,
			context: PluginToolContext,
		): Promise<{ content: string; metadata?: Record<string, unknown> }>;
	}
	export interface PluginToolEditor {
		add(spec: PluginToolSpec): void;
		get(name: string): unknown;
		remove(name: string): void;
	}
	export interface SyntheticMessage {
		type: "synthetic";
		metadata?: Readonly<Record<string, unknown>>;
	}
	export interface AssistantToolPart {
		type: "tool";
		name: string;
		state: { status: string; metadata?: Readonly<Record<string, unknown>> };
	}
	export interface AssistantMessage {
		type: "assistant";
		content: Array<AssistantToolPart | { type: "text" | "reasoning" }>;
	}
	export interface OtherMessage {
		type: "user" | "system";
	}
	export type ContextMessage = SyntheticMessage | AssistantMessage | OtherMessage;
	export interface PluginSetupContext {
		options: Record<string, unknown>;
		storage: {
			get(key: string): Promise<unknown>;
			set(key: string, value: unknown): Promise<void>;
		};
		rpc: {
			register(
				def: unknown,
				handlers: Record<string, (input: unknown) => Promise<unknown>>,
			): Promise<{
				events: { emit(event: string, data: unknown): Promise<void> };
			}>;
		};
		session: {
			get(input: { sessionID: string }): Promise<unknown>;
			context(input: { sessionID: string }): Promise<ContextMessage[]>;
			hook(
				name: "experimental.step",
				handler: (event: {
					sessionID: string;
					first: boolean;
					messages: Array<{ text: string; metadata?: Record<string, unknown> }>;
				}) => Promise<void>,
			): Promise<void>;
			hook(name: "fork", handler: (event: { sessionID: string }) => Promise<void>): Promise<void>;
		};
		tool: {
			transform(handler: (editor: PluginToolEditor) => void): Promise<void>;
		};
		permission: {
			assert(input: Record<string, unknown>): Promise<void>;
		};
	}
	export const Plugin: {
		define<T extends { id: string; setup(ctx: PluginSetupContext): Promise<void> }>(def: T): T;
	};
}

declare module "@opencode/plugin/tui" {
	export namespace Plugin {
		export interface Context {
			client: {
				rpc(def: unknown): {
					get(
						input: Record<string, unknown>,
						options?: { location?: { directory?: string; workspace?: string } },
					): Promise<unknown>;
					events: {
						on(event: string, handler: (event: { data: unknown }) => void): () => void;
					};
				};
			};
			theme: {
				text: {
					base: string;
					muted: string;
					feedback: { warning: { base: string } };
				};
			};
			storage: {
				store<T extends Record<string, unknown>>(
					key: string,
					options: { initial: T },
				): [T, (updater: (draft: T) => void) => Promise<void>];
			};
			data: {
				session: {
					get(sessionID: string): { location?: { directory?: string; workspaceID?: string } } | undefined;
				};
			};
			ui: {
				slot(spec: { append: string; render: (props: { sessionID: string }) => unknown }): void;
			};
		}
	}
	export const Plugin: {
		define<T extends { id: string; setup(context: Plugin.Context): void }>(def: T): T;
	};
}

declare module "solid-js" {
	export function createMemo<T>(fn: () => T): () => T;
	export function createResource<T, S>(
		source: () => S,
		fetcher: (source: S) => Promise<T>,
	): [() => T | undefined, { refetch: () => Promise<T | undefined> | T | undefined }];
	export function onCleanup(fn: () => void): void;
	export function Show(props: { when: unknown; children: unknown }): unknown;
	export function For<T>(props: { each: readonly T[]; children: (item: T) => unknown }): unknown;
}

declare module "@opentui/solid/jsx-runtime" {
	export namespace JSX {
		export interface ElementChildrenAttribute {
			children: {};
		}
		export interface IntrinsicElements {
			[elemName: string]: Record<string, unknown>;
		}
	}
}
