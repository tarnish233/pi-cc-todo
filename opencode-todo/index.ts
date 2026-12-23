import { Plugin } from "@opencode/plugin";
import { pluginID, TodoRpc, type VisibleTask } from "./rpc.ts";
import { description, inputSchema, type TodoInput } from "./tool.ts";
import { selectIsBatchCompleted, selectVisibleTasks } from "./shared/state/selectors.ts";
import { cloneTaskState, freshEmptyState, isTaskState, TOOL_NAME, type TaskState } from "./shared/state/state.ts";
import { applyTaskMutation, changesState, retireCompletedTasks } from "./shared/state/state-reducer.ts";
import { formatContent } from "./shared/tool/format-content.ts";
import { sanitizeTerminalText } from "./shared/tool/sanitize.ts";

const snapshotKey = "opencodeTodo";

type Snapshot = {
  version: 1;
  revision: number;
  nextId: number;
  tasks: TaskState["tasks"];
};

type StoredPlan = {
  snapshot: Snapshot;
  receipt?: { messageID: string; calls: Record<string, string> };
};

// The storage namespace is server-wide. Serialize read/modify/write even when
// the same session's location reloads or the model calls todo in parallel.
const pendingWrites = new Map<string, Promise<unknown>>();

async function serial<T>(sessionID: string, operation: () => Promise<T>): Promise<T> {
  const previous = pendingWrites.get(sessionID);
  const work = previous ? previous.then(operation, operation) : Promise.resolve().then(operation);
  pendingWrites.set(sessionID, work);
  try {
    return await work;
  } finally {
    if (pendingWrites.get(sessionID) === work) pendingWrites.delete(sessionID);
  }
}

function snapshot(state: TaskState, revision: number): Snapshot {
  return { version: 1, revision, nextId: state.nextId, tasks: state.tasks };
}

function readSnapshot(value: unknown): Snapshot | undefined {
  if (typeof value !== "object" || value === null) return;
  const candidate = value as Partial<Snapshot>;
  const revision = candidate.revision;
  if (
    candidate.version === 1 &&
    typeof revision === "number" &&
    Number.isSafeInteger(revision) &&
    revision >= 0 &&
    isTaskState(candidate)
  ) {
    const cloned = cloneTaskState(candidate);
    return { version: 1, revision, nextId: cloned.nextId, tasks: cloned.tasks };
  }
}

function transcriptSnapshot(metadata: Readonly<Record<string, unknown>> | undefined): Snapshot | undefined {
  return readSnapshot(metadata?.[snapshotKey]) ?? readSnapshot(metadata?.piCcTodo);
}

export default Plugin.define({
  id: pluginID,
  async setup(ctx) {
    const rawKeep = ctx.options?.keepCompleted;
    const keepCompleted = typeof rawKeep === "number" && Number.isFinite(rawKeep) ? Math.max(0, Math.floor(rawKeep)) : 0;
    const retire = ctx.options?.clearCompletedOnNewBatch !== false;
    const key = (sessionID: string) => `session/${sessionID}`;

    async function load(sessionID: string): Promise<StoredPlan> {
      const value = await ctx.storage.get(key(sessionID)) as StoredPlan | undefined;
      const valid = value ? readSnapshot(value.snapshot) : undefined;
      return valid ? { snapshot: valid, ...(value?.receipt ? { receipt: value.receipt } : {}) } : { snapshot: snapshot(freshEmptyState(), 0) };
    }

    async function save(sessionID: string, plan: StoredPlan) {
      // Tasks may carry arbitrary JSON metadata. Encode once so only JSON is
      // handed to the host, including when the reducer produces optional fields.
      await ctx.storage.set(key(sessionID), JSON.parse(JSON.stringify(plan)));
    }

    function visible(plan: Snapshot): VisibleTask[] {
      return selectVisibleTasks(plan).map(({ id, subject, status, activeForm, blockedBy }) => {
        const cleanActive = activeForm ? sanitizeTerminalText(activeForm).trim() : "";
        return {
          id,
          subject: sanitizeTerminalText(subject),
          status: status as VisibleTask["status"],
          ...(cleanActive ? { activeForm: cleanActive } : {}),
          ...(blockedBy?.length ? { blockedBy } : {}),
        };
      });
    }

    const rpc = await ctx.rpc.register(TodoRpc, {
      async get(input) {
        const { sessionID } = input as { sessionID: string };
        // Check ownership/existence through the same Session API as the host.
        await ctx.session.get({ sessionID });
        return { tasks: visible((await load(sessionID)).snapshot) };
      },
    });

    async function notify(sessionID: string) {
      try {
        await rpc.events.emit("updated", { sessionID });
      } catch (error) {
        // A listener or a reload must not turn a committed write into a failure
        // that the model might retry as a second task creation.
        console.warn("opencode-todo: could not publish an update", error);
      }
    }

    await ctx.session.hook("experimental.step", async ({ sessionID, first, messages }) => {
      if (!retire || !first) return;
      await serial(sessionID, async () => {
        const current = (await load(sessionID)).snapshot;
        if (!selectIsBatchCompleted(current)) return;
        const state = retireCompletedTasks(current, keepCompleted);
        if (state === current) return;
        const next = snapshot(state, current.revision + 1);
        await save(sessionID, { snapshot: next });
        messages.push({ text: "The previous Todo batch has been archived.", metadata: { [snapshotKey]: next } });
        await notify(sessionID);
      });
    });

    await ctx.session.hook("fork", async ({ sessionID }) => {
      // The host copies tool metadata along with the completed history. Replay
      // from the child so tasks created after the fork point do not leak in.
      const messages = await ctx.session.context({ sessionID });
      let latest: Snapshot | undefined;
      for (const message of messages) {
        if (message.type === "synthetic") {
          const candidate = transcriptSnapshot(message.metadata);
          if (candidate && (!latest || latest.revision < candidate.revision)) latest = candidate;
        }
        if (message.type !== "assistant") continue;
        for (const part of message.content) {
          if (part.type !== "tool" || part.name !== TOOL_NAME || part.state.status !== "completed") continue;
          const candidate = transcriptSnapshot(part.state.metadata);
          if (candidate && (!latest || latest.revision < candidate.revision)) latest = candidate;
        }
      }
      if (!latest) return;
      await serial(sessionID, async () => {
        await save(sessionID, { snapshot: latest });
        await notify(sessionID);
      });
    });

    await ctx.tool.transform((editor) => {
      editor.add({
        name: TOOL_NAME,
        description,
        input: inputSchema,
        options: { codemode: false, permission: "todowrite" },
        async execute(value, context) {
          const input = value as TodoInput;
          const { sessionID, messageID, agent, id, signal } = context;
          signal.throwIfAborted();
          await ctx.permission.assert({
            action: "todowrite",
            resources: ["*"],
            save: ["*"],
            sessionID, agent,
            source: { type: "tool", messageID, id },
          });

          return serial(sessionID, async () => {
            const plan = await load(sessionID);
            signal.throwIfAborted();
            const current = plan.snapshot;
            const calls = plan.receipt?.messageID === messageID ? plan.receipt.calls : {};
            if (Object.hasOwn(calls, id)) return { content: calls[id], metadata: { [snapshotKey]: current } };

            const { state, op } = applyTaskMutation(current, input.action, input);
            if (op.kind === "error") throw new Error(op.message);
            const content = formatContent(op, state);
            if (!changesState(op)) return { content };

            const next = snapshot(state, current.revision + 1);
            await save(sessionID, { snapshot: next, receipt: { messageID, calls: { ...calls, [id]: content } } });
            await notify(sessionID);
            return { content, metadata: { [snapshotKey]: next } };
          });
        },
      });
      if (editor.get(TOOL_NAME)) editor.remove("todowrite");
    });
  },
});
