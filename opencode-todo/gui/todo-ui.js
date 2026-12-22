// Port of OpenCode Desktop v2.6.7's timeline-extras/src/todos.rs: current,
// pill_shell, build_panel_content, words and glyph. Copyright 2026 Anomaly, MIT.
const ui = require("@opencode/ui");

const ROW_TEXT = Object.freeze({
  dir: "auto", size: 13, weight: 440, lineHeight: 20, tracking: -0.04,
  wrap: true, grow: 1, shrink: true, minW: 0,
});

const STATUS_STYLE = {
  pending: { icon: "todo-pending", iconColor: "icon-weaker", textColor: "text-muted" },
  in_progress: { icon: "todo-in-progress", iconColor: "status-warning", textColor: "text-chrome" },
  completed: { icon: "todo-completed", iconColor: "icon-weak", textColor: "text-faint" },
};

function todoPill(tasks, i18n) {
  const active = tasks.filter(({ status }) => status === "in_progress");
  const current = active[0] ?? tasks.find(({ status }) => status === "pending") ?? tasks.at(-1);
  if (!current) return null;

  const more = active.length - 1;
  const completed = tasks.filter(({ status }) => status === "completed").length;
  return {
    label: more > 0 ? `${current.subject}  +${i18n.Number(more)}` : current.subject,
    title: i18n.T("todos.progress", { completed: i18n.Number(completed), total: i18n.Number(tasks.length) }),
    icon: STATUS_STYLE[current.status].icon,
    tone: current.status === "in_progress" ? "warning" : undefined,
  };
}

function todoRow(item, i18n, dark) {
  const { icon, iconColor, textColor } = STATUS_STYLE[item.status];
  const displayTitle = `#${item.id} ${item.subject}`;
  const stateLabel = i18n.T(`todos.status.${item.status}`);
  const deps = item.blockedBy?.length
    ? i18n.T("todos.blockedBy", { ids: item.blockedBy.map((id) => `#${id}`).join(", ") })
    : undefined;
  const words = item.status === "completed"
    ? ui.rich([{ text: displayTitle, strike: true }], ROW_TEXT, { color: textColor })
    : ui.text(displayTitle, ROW_TEXT, { color: textColor });

  return ui.row({
    key: `todo-${item.id}`, w: "full", px: 6, py: 4, gap: 8, radius: 6, align: "start",
    fill: item.status === "in_progress" ? (dark ? "#ffffff1a" : "surface-hover") : undefined,
    role: "listitem", label: [displayTitle, stateLabel, deps].filter(Boolean).join(", "),
  }, [
    ui.box({ w: 16, h: 20, center: true }, [ui.icon(`opencode-todo:${icon}`, { size: 16, color: iconColor })]),
    words,
  ]);
}

function todoList(tasks, i18n, version, dark) {
  const activeIndex = tasks.findIndex(({ status }) => status === "in_progress");
  // The composer popover supplies 4.5 pt; add the rest of native LIST.inset.
  return ui.col({ w: "full", pad: 1.5 }, [ui.virtualList({
    key: "todo-rows", w: "full", maxH: 232, role: "list",
    count: tasks.length, estimatedRowHeight: 28, version,
    scrollToIndex: activeIndex < 0 ? undefined : activeIndex,
    rowKey: (index) => String(tasks[index].id),
    renderRow: (index) => todoRow(tasks[index], i18n, dark),
  })]);
}

module.exports = { todoPill, todoList };
