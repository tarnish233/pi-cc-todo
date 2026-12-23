/** @jsxImportSource @opentui/solid */
// Adapted from OpenCode v2.6.7's feature-plugins/sidebar/todo.tsx and
// component/todo-item.tsx. Copyright 2026 Anomaly, MIT.
import { Plugin } from "@opencode/plugin/tui";
import { createMemo, createResource, For, onCleanup, Show } from "solid-js";
import { pluginID, TodoRpc, type VisibleTask } from "./rpc.ts";

const markers: Record<VisibleTask["status"], string> = { pending: "[ ]", in_progress: "[•]", completed: "[✓]" };
// Cold locations activate plugins asynchronously; retry rpc.unavailable over ~4.2 s.
const COLD_START_DELAYS_MS = [0, 150, 350, 700, 1200, 1800];

function classifyRpcError(error: unknown): { unavailable: boolean; notFound: boolean } {
  const record = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : undefined;
  const data = typeof record?.data === "object" && record.data !== null ? (record.data as Record<string, unknown>) : undefined;
  const type = record?.type ?? data?.type;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return {
    unavailable: type === "rpc.unavailable" || message.includes("rpc.unavailable"),
    notFound: record?.status === 404 || data?.status === 404,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function TodoItem(props: { theme: Plugin.Context["theme"]; todo: VisibleTask; showId: boolean }) {
  const fg = () => props.todo.status === "in_progress"
    ? props.theme.text.feedback.warning.base
    : props.theme.text.muted;
  const marker = () => markers[props.todo.status] ?? "[ ]";
  const prefix = () => props.showId ? `#${props.todo.id} ` : "";
  const deps = () => props.todo.blockedBy?.length
    ? ` ⛓ ${props.todo.blockedBy.map((id) => `#${id}`).join(", ")}`
    : "";

  return (
    <box flexDirection="row" gap={0}>
      <text flexShrink={0} fg={fg()}>{marker()}{" "}</text>
      <text flexGrow={1} wrapMode="word" fg={fg()}>
        {prefix()}{props.todo.status === "in_progress" && props.todo.activeForm
          ? props.todo.activeForm : props.todo.subject}{deps()}
      </text>
    </box>
  );
}

export default Plugin.define({
  id: pluginID,
  setup(context) {
    const api = context.client.rpc(TodoRpc);
    const theme = context.theme;
    const [view, updateView] = context.storage.store("view", { initial: { open: true } });

    function Todos(props: { sessionID: string }) {
      let disposed = false;
      let fetchGeneration = 0;
      let lastKnown: { sessionID: string; tasks: VisibleTask[] } | undefined;
      onCleanup(() => {
        disposed = true;
      });

      // Return a primitive memo key so SolidJS only refetches when sessionID or
      // location actually changes, not on unrelated session signal updates.
      const source = createMemo(() => {
        const location = context.data.session.get(props.sessionID)?.location;
        return JSON.stringify([props.sessionID, location?.directory ?? "", location?.workspaceID ?? ""]);
      });

      const [plan, { refetch }] = createResource(source, async (sourceKey) => {
        const [sessionID, directory, workspace] = JSON.parse(sourceKey) as [string, string, string];
        const generation = ++fetchGeneration;
        const options = directory || workspace
          ? { location: { ...(directory ? { directory } : {}), ...(workspace ? { workspace } : {}) } }
          : undefined;
        for (let i = 0; i < COLD_START_DELAYS_MS.length; i++) {
          const delay = COLD_START_DELAYS_MS[i];
          if (delay > 0) await sleep(delay);
          if (disposed || generation !== fetchGeneration) {
            return lastKnown?.sessionID === sessionID ? lastKnown : { sessionID, tasks: [] };
          }
          try {
            const state = await api.get({ sessionID }, options) as { tasks: VisibleTask[] };
            const tasks = Array.isArray(state?.tasks) ? state.tasks : [];
            lastKnown = { sessionID, tasks };
            return lastKnown;
          } catch (error) {
            const { unavailable, notFound } = classifyRpcError(error);
            if (unavailable && i + 1 < COLD_START_DELAYS_MS.length) continue;
            if (notFound || unavailable) {
              lastKnown = { sessionID, tasks: [] };
              return lastKnown;
            }
            // Keep previously loaded tasks on transient fetch errors instead of clearing the sidebar.
            return lastKnown?.sessionID === sessionID ? lastKnown : { sessionID, tasks: [] };
          }
        }
        return lastKnown?.sessionID === sessionID ? lastKnown : { sessionID, tasks: [] };
      });

      onCleanup(api.events.on("updated", (event) => {
        if ((event.data as { sessionID: string }).sessionID === props.sessionID) void refetch();
      }));
      const tasks = createMemo(() => {
        const current = plan();
        return current?.sessionID === props.sessionID ? current.tasks : [];
      });
      const foldable = () => tasks().length > 2;
      const showIds = createMemo(() => tasks().some((item) => (item.blockedBy?.length ?? 0) > 0));
      const remaining = createMemo(() =>
        tasks().filter((item) => item.status === "pending" || item.status === "in_progress").length,
      );

      return (
        <Show when={tasks().length > 0}>
          <box>
            <box
              flexDirection="row"
              gap={1}
              onMouseDown={() => {
                if (!foldable()) return;
                void updateView((draft) => {
                  draft.open = !draft.open;
                }).catch((error) => console.error("Failed to persist todo sidebar state", error));
              }}
            >
              <Show when={foldable()}>
                <text fg={theme.text.base}>{view.open ? "▼" : "▶"}</text>
              </Show>
              <text fg={theme.text.base}>
                <b>Todo</b>
                <Show when={foldable() && !view.open}>
                  <span style={{ fg: theme.text.muted }}> ({remaining()} remaining)</span>
                </Show>
              </text>
            </box>
            <Show when={!foldable() || view.open}>
              <For each={tasks()}>{(item) => <TodoItem theme={theme} todo={item} showId={showIds()} />}</For>
            </Show>
          </box>
        </Show>
      );
    }

    context.ui.slot({
      append: "sidebar.content",
      render: (props) => <Todos sessionID={props.sessionID} />,
    });
  },
});
