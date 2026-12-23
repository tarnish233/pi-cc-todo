/** @jsxImportSource @opentui/solid */
// Adapted from OpenCode v2.6.7's feature-plugins/sidebar/todo.tsx and
// component/todo-item.tsx. Copyright 2026 Anomaly, MIT.
import { Plugin } from "@opencode/plugin/tui";
import { createMemo, createResource, For, onCleanup, Show } from "solid-js";
import { pluginID, TodoRpc, type VisibleTask } from "./rpc.ts";

const markers = { pending: "[ ]", in_progress: "[•]", completed: "[✓]" };

function TodoItem(props: { theme: Plugin.Context["theme"]; todo: VisibleTask }) {
  const fg = () => props.todo.status === "in_progress"
    ? props.theme.text.feedback.warning.base
    : props.theme.text.muted;

  return (
    <box flexDirection="row" gap={0}>
      <text flexShrink={0} fg={fg()}>{markers[props.todo.status]}{" "}</text>
      <text flexGrow={1} wrapMode="word" fg={fg()}>
        #{props.todo.id}{" "}{props.todo.status === "in_progress" && props.todo.activeForm
          ? props.todo.activeForm : props.todo.subject}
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
      const [plan, { refetch }] = createResource(() => props.sessionID, async (sessionID) => {
        const location = context.data.session.get(sessionID)?.location;
        try {
          const state = await api.get({ sessionID }, location ? {
            location: { directory: location.directory, workspace: location.workspaceID },
          } : undefined) as { tasks: VisibleTask[] };
          return { sessionID, tasks: state.tasks };
        } catch {
          return { sessionID, tasks: [] };
        }
      });

      onCleanup(api.events.on("updated", (event) => {
        if ((event.data as { sessionID: string }).sessionID === props.sessionID) void refetch();
      }));
      const tasks = createMemo(() => {
        const current = plan();
        return current?.sessionID === props.sessionID ? current.tasks : [];
      });
      const foldable = () => tasks().length > 2;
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
              <For each={tasks()}>{(item) => <TodoItem theme={theme} todo={item} />}</For>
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
