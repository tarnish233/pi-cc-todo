const plugin = require("@opencode/plugin");
const { todoPill, todoList } = require("./todo-ui.js");

const RPC = "opencode-todo";

module.exports = plugin.defineWindow((ctx) => {
  const App = ctx.GetService("App");
  const Server = ctx.GetService("Server");
  const Servers = ctx.GetService("Servers");
  const I18n = ctx.GetService("I18n");
  const entries = new Map();

  function refresh(entry) {
    entry.dirty = true;
    if (entry.loading) return;
    entry.loading = true;
    task.spawn(async () => {
      try {
        while (entry.dirty && entries.get(entry.key) === entry) {
          entry.dirty = false;
          let response;
          // A cold project can accept RPC requests before its plugins activate.
          for (const delay of [0, 0.2, 0.6]) {
            if (delay) await task.wait(delay);
            if (entries.get(entry.key) !== entry) return;
            response = await Server.RpcAsync(RPC, "get", { sessionID: entry.sessionId }, {
              server: entry.server,
              directory: entry.directory,
              timeout: 5,
            });
            if (response.json?.type !== "rpc.unavailable") break;
          }
          if (entries.get(entry.key) !== entry) return;
          const data = response.json?.output ?? response.json;
          if (response.ok && Array.isArray(data?.tasks)) {
            entry.tasks = data.tasks;
          } else if (response.status === 404 || response.json?.type === "rpc.unavailable") {
            entry.tasks = [];
          }
          entry.version++;
          pill.Refresh();
        }
      } catch {
        // Route changes, reconnects, and task events can refresh this entry.
      } finally {
        entry.loading = false;
        if (entry.dirty && entries.get(entry.key) === entry) refresh(entry);
      }
    });
  }

  function entryFor(server, sessionId, directory) {
    const key = JSON.stringify([server, sessionId, directory]);
    const existing = entries.get(key);
    if (existing) return existing;
    const entry = { key, server, sessionId, directory, tasks: [], version: 0, dirty: false, loading: false };
    if (entries.size >= 24) entries.delete(entries.keys().next().value);
    entries.set(key, entry);
    return entry;
  }

  function planFor({ sessionId, directory }) {
    if (!sessionId || !directory) return null;
    const route = App.Route();
    const server = (route?.sessionId === sessionId ? route.server : Servers.Current()) ?? "local";
    const key = JSON.stringify([server, sessionId, directory]);
    const existing = entries.get(key);
    if (existing) return existing;
    const entry = entryFor(server, sessionId, directory);
    task.defer(() => refresh(entry));
    return entry;
  }

  const pill = ctx.AddComposerPill({
    id: "todos",
    show(props) {
      const plan = planFor(props);
      return plan ? todoPill(plan.tasks, I18n) : null;
    },
    renderMenu(view, props) {
      const plan = planFor(props);
      if (!plan?.tasks.length) return null;
      const version = `${plan.key}:${plan.version}:${I18n.Locale().id}:${view.dark}`;
      return view.Memo("todo-list", version, () => todoList(plan.tasks, I18n, version, view.dark));
    },
  });

  function refreshRoute(route) {
    if (route?.kind !== "session" || !route.sessionId || !route.directory) return;
    refresh(entryFor(route.server ?? "local", route.sessionId, route.directory));
  }

  App.RouteChanged.Connect(refreshRoute);
  Server.Connected.Connect((connected) => {
    if (connected) refreshRoute(App.Route());
  });
  Server.OnEvent(`rpc.${RPC}.updated`, { allServers: true }).Connect((event) => {
    for (const entry of entries.values()) {
      if (entry.server === event.serverId && entry.sessionId === event.data?.sessionID) refresh(entry);
    }
  });
});
