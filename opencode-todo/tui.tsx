/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui";
import { createResource, For, onCleanup, Show } from "solid-js";
import { pluginID, TodoRpc, type VisibleTask } from "./rpc.ts";

const markers = { pending: "○", in_progress: "◐", completed: "✓" };

export default Plugin.define({
  id: pluginID,
  setup(context) {
    const api = context.client.rpc(TodoRpc);
    const theme = context.theme;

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
      const tasks = () => {
        const current = plan();
        return current?.sessionID === props.sessionID ? current.tasks : [];
      };
      const completed = () => tasks().filter((item) => item.status === "completed").length;

      return (
        <Show when={tasks().length}>
          <box flexDirection="column">
            <text fg={theme.text.base}><b>Todos ({completed()}/{tasks().length})</b></text>
            <For each={tasks()}>{(item) => (
              <text fg={item.status === "completed" ? theme.text.muted : theme.text.base}>
                {markers[item.status]} #{item.id} {item.status === "in_progress" && item.activeForm ? item.activeForm : item.subject}
              </text>
            )}</For>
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
