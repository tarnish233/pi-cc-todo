const plugin = require("@opencode/plugin");
const { COMPLETION_MS, todoPill, todoList } = require("./todo-ui.js");

const RPC = "opencode-todo";
const MENU = "todos";

function normalizeServerKey(server) {
  return server === "sidecar" ? "local" : server ?? "local";
}

module.exports = plugin.defineWindow((ctx) => {
  const App = ctx.GetService("App");
  const Server = ctx.GetService("Server");
  const Servers = ctx.GetService("Servers");
  const I18n = ctx.GetService("I18n");
  const Popover = ctx.GetService("Popover");
  const System = ctx.GetService("System");
  // Desktop 2.6.7 uses this stable within-release key for the host-owned pill.
  // Other builds use their own anchored renderMenu rather than guessing the key.
  const useAdaptiveMenu = App.Version === "2.6.7";
  const entries = new Map();
  const noFills = new Map();
  let openEntry;

  function pillAnchor(entry) {
    return `plugin-pill-${entry.sessionId}-${RPC}.${MENU}`;
  }

  function isOpen(entry) {
    return openEntry === entry && Popover.IsOpen(MENU);
  }

  function closeMenu() {
    if (!openEntry) return;
    openEntry.fills.clear();
    openEntry = undefined;
    if (Popover.IsOpen(MENU)) Popover.Close();
  }

  function toggleMenu(entry) {
    if (isOpen(entry)) {
      closeMenu();
      return;
    }
    if (entries.get(entry.key) !== entry || !entry.tasks.length) return;
    entry.fills.clear();
    openEntry = entry;
    const anchor = pillAnchor(entry);
    Popover.Open({ id: MENU, anchorKey: anchor, triggerKey: anchor, side: "top", align: "start", gap: 8 });
  }

  function animate(entry) {
    if (entry.animating || !entry.fills.size) return;
    entry.animating = true;
    task.spawn(async () => {
      try {
        while (isOpen(entry) && !App.ReducedMotion() && entry.fills.size) {
          await task.wait(1 / 60);
          const now = System.Now();
          for (const [id, fill] of entry.fills) {
            if (now - fill.started >= COMPLETION_MS) entry.fills.delete(id);
          }
          if (isOpen(entry)) popover.Refresh();
        }
      } finally {
        entry.fills.clear();
        entry.animating = false;
        if (isOpen(entry)) popover.Refresh();
      }
    });
  }

  function setTasks(entry, tasks) {
    const fills = new Map();
    if (isOpen(entry) && !App.ReducedMotion()) {
      const previous = new Map(entry.tasks.map((item) => [item.id, item]));
      const started = System.Now();
      for (const item of tasks) {
        const before = previous.get(item.id);
        if (item.status !== "completed" || before?.subject !== item.subject) continue;
        if (before.status !== "completed") fills.set(item.id, { from: before.status, started });
        else if (entry.fills.has(item.id)) fills.set(item.id, entry.fills.get(item.id));
      }
    }
    entry.fills = fills;
    entry.tasks = tasks;
    entry.version++;
    if (isOpen(entry)) {
      if (!tasks.length) closeMenu();
      else {
        popover.Refresh();
        animate(entry);
      }
    }
    pill.Refresh();
  }

  function refresh(entry) {
    entry.dirty = true;
    if (entry.loading) return;
    entry.loading = true;
    task.spawn(async () => {
      try {
        while (entry.dirty && entries.get(entry.key) === entry) {
          entry.dirty = false;
          let response;
          // A cold project can accept RPC requests before its plugins activate (~4.2 s window).
          for (const delay of [0, 0.15, 0.35, 0.7, 1.2, 1.8]) {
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
            setTasks(entry, data.tasks);
          } else if (response.status === 404 || response.json?.type === "rpc.unavailable") {
            setTasks(entry, []);
          }
        }
      } catch {
        // Route changes, reconnects, and task events can refresh this entry.
      } finally {
        entry.loading = false;
        if (entry.dirty && entries.get(entry.key) === entry) refresh(entry);
      }
    });
  }

  function touchEntry(key, entry) {
    entries.delete(key);
    entries.set(key, entry);
    return entry;
  }

  function evictOldestIdle() {
    for (const [candidateKey, candidate] of entries) {
      if (candidate !== openEntry) {
        entries.delete(candidateKey);
        return;
      }
    }
  }

  function entryFor(server, sessionId, directory) {
    const key = JSON.stringify([server, sessionId, directory]);
    const existing = entries.get(key);
    if (existing) return touchEntry(key, existing);
    const entry = {
      key, server, sessionId, directory, tasks: [], version: 0, dirty: false, loading: false,
      fills: new Map(), animating: false,
    };
    if (entries.size >= 24) evictOldestIdle();
    entries.set(key, entry);
    return entry;
  }

  function planFor({ sessionId, directory }) {
    if (!sessionId || !directory) return null;
    const route = App.Route();
    const target = normalizeServerKey(route?.sessionId === sessionId ? route.server : Servers.Current());
    const key = JSON.stringify([target, sessionId, directory]);
    const existing = entries.get(key);
    if (existing) return touchEntry(key, existing);
    const entry = entryFor(target, sessionId, directory);
    task.defer(() => refresh(entry));
    return entry;
  }

  function renderList(view, plan, anchorKey) {
    if (!plan?.tasks.length) return null;
    const version = `${plan.key}:${plan.version}:${I18n.Locale().id}:${view.dark}`;
    const fills = view.reducedMotion ? noFills : plan.fills;
    const now = fills.size ? System.Now() : 0;
    return view.Memo("todo-list", `${version}:${now}`, () => todoList(plan.tasks, I18n, {
      version, dark: view.dark, fills, now, anchorKey,
    }));
  }

  const pill = ctx.AddComposerPill({
    id: MENU,
    show(props) {
      const plan = planFor(props);
      return plan ? todoPill(plan.tasks, I18n) : null;
    },
    ...(useAdaptiveMenu ? {
      run(props) {
        const plan = planFor(props);
        if (plan) toggleMenu(plan);
      },
    } : {
      renderMenu(view, props) {
        return renderList(view, planFor(props));
      },
    }),
  });

  const popover = useAdaptiveMenu ? ctx.AddPopover({
    id: MENU,
    render: (view) => openEntry ? renderList(view, openEntry, pillAnchor(openEntry)) : null,
  }) : null;

  function refreshRoute(route) {
    const plan = route?.kind === "session" && route.sessionId && route.directory
      ? entryFor(normalizeServerKey(route.server), route.sessionId, route.directory) : null;
    if (openEntry && openEntry !== plan) closeMenu();
    if (plan) refresh(plan);
  }

  App.RouteChanged.Connect(refreshRoute);
  Server.Connected.Connect((connected) => {
    if (connected) refreshRoute(App.Route());
  });
  // Desktop scopes remote plugins to their origin and local plugins to the active server.
  Server.OnEvent(`rpc.${RPC}.updated`).Connect((event) => {
    const eventServer = normalizeServerKey(event.serverId);
    for (const entry of entries.values()) {
      if (entry.server === eventServer && entry.sessionId === event.data?.sessionID) refresh(entry);
    }
  });
});
