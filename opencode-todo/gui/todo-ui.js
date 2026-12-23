// Port of OpenCode Desktop v2.6.7's timeline-extras/src/todos.rs.
// Copyright 2026 Anomaly, MIT.
const ui = require("@opencode/ui");

const ROW_TEXT = Object.freeze({ dir: "auto", size: 13, weight: 440, lineHeight: 20, tracking: -0.04 });
const INSET = 6;
const LINE_HEIGHT = 20;
const GLYPH_SIZE = 16;
const LIST_HEIGHT = 232 - 2 * INSET;
const FILL_BOX = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });
const DISC_RADIUS = 4;
const CLOSE_MS = 400;
const SWEEP_MS = CLOSE_MS * 0.6;
const COMPLETION_MS = 800;
const TAU = 2 * Math.PI;

const STATUS_STYLE = {
  pending: { icon: "todo-pending", iconColor: "icon-weaker", textColor: "text-muted" },
  in_progress: { icon: "todo-in-progress", iconColor: "status-warning", textColor: "text-chrome" },
  completed: { icon: "todo-completed", iconColor: "icon-weak", textColor: "text-faint" },
};

function progressLabel(tasks, i18n) {
  const completed = tasks.filter(({ status }) => status === "completed").length;
  return i18n.T("todos.progress", { completed: i18n.Number(completed), total: i18n.Number(tasks.length) });
}

function statusStyle(status) {
  return STATUS_STYLE[status] ?? STATUS_STYLE.pending;
}

function glyph(status) {
  const { icon, iconColor } = statusStyle(status);
  return ui.icon(`opencode-todo:${icon}`, { size: GLYPH_SIZE, color: iconColor, shrink: false });
}

function todoPill(tasks, i18n) {
  const active = tasks.filter(({ status }) => status === "in_progress");
  const current = active[0] ?? tasks.find(({ status }) => status === "pending") ?? tasks.at(-1);
  if (!current) return null;

  const more = active.length - 1;
  const text = current.status === "in_progress" && current.activeForm ? current.activeForm : current.subject;
  return {
    label: more > 0 ? `${text}  +${i18n.Number(more)}` : text,
    title: progressLabel(tasks, i18n),
    icon: statusStyle(current.status).icon,
    tone: current.status === "in_progress" ? "warning" : undefined,
  };
}

// Close the sector over the first 60% of the 0.4 s sweep, then settle the filled disc.
function completionDisc(from, elapsed) {
  const fill = STATUS_STYLE.completed.iconColor;
  if (elapsed >= SWEEP_MS) {
    const t = (elapsed - SWEEP_MS) / 1000;
    const frequency = TAU / (CLOSE_MS / 1000);
    const damping = 0.6 * frequency;
    const ring = 0.8 * frequency;
    const radius = DISC_RADIUS * (1 + 3.5 / ring * Math.exp(-damping * t) * Math.sin(ring * t));
    return { kind: "circle", center: [8, 8], radius, fill };
  }
  const sweep = 1 - (1 - elapsed / SWEEP_MS) ** 2;
  const half = from === "in_progress";
  const start = half ? Math.PI / 2 : -Math.PI / 2;
  const angle = half ? Math.PI * (1 + sweep) : TAU * sweep;
  if (angle > TAU - 0.12) return { kind: "circle", center: [8, 8], radius: DISC_RADIUS, fill };

  const points = [[8, 8]];
  const steps = Math.max(2, Math.ceil(angle / TAU * 64));
  for (let i = 0; i <= steps; i++) {
    const at = start + angle * i / steps;
    points.push([8 + DISC_RADIUS * Math.cos(at), 8 + DISC_RADIUS * Math.sin(at)]);
  }
  return { kind: "polygon", points, fill };
}

function taskTitle(item, showId) {
  const prefix = showId ? `#${item.id} ` : "";
  const active = item.status === "in_progress" && item.activeForm ? ` (${item.activeForm})` : "";
  const deps = item.blockedBy?.length ? ` ⛓ ${item.blockedBy.map((id) => `#${id}`).join(", ")}` : "";
  return `${prefix}${item.subject}${active}${deps}`;
}

function rowWords(title, status, color, elapsed) {
  if (status === "completed" && elapsed === undefined) {
    return ui.rich([{ text: title, strike: true }], ROW_TEXT, { color, wrap: true, w: "full" });
  }
  const words = ui.text(title, ROW_TEXT, { color, wrap: true, w: "full" });
  const strike = elapsed === undefined ? 0 : Math.min(1, elapsed / CLOSE_MS - 0.5);
  if (strike < 0.005) return words;

  // Clip the strike without changing the text's wrapping as the clip opens.
  return ui.box({ w: "full" }, [words, ui.box({
    pin: { left: 0, top: 0, bottom: 0 }, w: `${strike * 100}%`, clip: true,
  }, [ui.rich([{ text: title, strike: color }], ROW_TEXT, {
    pin: { left: 0, top: 0 }, w: `${100 / strike}%`, wrap: true, color: "#00000000",
  })])]);
}

function todoRow(item, i18n, dark, motion, now, showId) {
  const { textColor } = statusStyle(item.status);
  const title = taskTitle(item, showId);
  const a11yTitle = showId ? `#${item.id} ${item.subject}` : item.subject;
  const stateLabel = i18n.T(`todos.status.${item.status}`);
  const deps = item.blockedBy?.length
    ? i18n.T("todos.blockedBy", { ids: item.blockedBy.map((id) => `#${id}`).join(", ") })
    : undefined;
  const age = motion ? Math.max(0, now - motion.started) : COMPLETION_MS;
  const elapsed = age < COMPLETION_MS ? age : undefined;
  const icon = elapsed === undefined ? glyph(item.status) : ui.box({ w: GLYPH_SIZE, h: GLYPH_SIZE }, [
    ui.icon("opencode-todo:todo-pending", { size: GLYPH_SIZE, color: STATUS_STYLE.completed.iconColor }),
    ui.canvas({ pin: { top: 0, left: 0 }, w: GLYPH_SIZE, h: GLYPH_SIZE, shapes: [completionDisc(motion.from, elapsed)] }),
  ]);

  return ui.row({
    key: `todo-${item.id}`, w: "full", px: 6, py: 4, gap: 8, radius: 6, align: "start",
    fill: item.status === "in_progress" ? (dark ? "#ffffff1a" : "surface-hover") : undefined,
    role: "listitem", label: [a11yTitle, stateLabel, deps].filter(Boolean).join(", "),
  }, [
    ui.box({ w: GLYPH_SIZE, h: LINE_HEIGHT, center: true, shrink: false }, [icon]),
    ui.box({ grow: 1, shrink: true, minW: 0 }, [rowWords(title, item.status, textColor, elapsed)]),
  ]);
}

function todoList(tasks, i18n, { version, dark, fills, now, anchorKey }) {
  const activeIndex = tasks.findIndex(({ status }) => status === "in_progress");
  const showIds = tasks.some(({ blockedBy }) => blockedBy?.length > 0);
  const list = ui.virtualList({
    key: "todo-rows", w: "full", pin: anchorKey ? FILL_BOX : undefined, maxH: anchorKey ? LIST_HEIGHT : 232, role: "list",
    count: tasks.length, estimatedRowHeight: 28, version,
    rowVersions: tasks.map(({ id }) => fills.has(id) ? now : 0),
    scrollToIndex: activeIndex < 0 ? undefined : activeIndex,
    rowKey: (index) => String(tasks[index].id),
    renderRow: (index) => todoRow(tasks[index], i18n, dark, fills.get(tasks[index].id), now, showIds),
  });
  // The standard composer menu already supplies the frame and 4.5 pt of the list inset.
  if (!anchorKey) return ui.col({ w: "full", pad: INSET - 4.5 }, [list]);

  return ui.frame({
    role: "dialog", label: progressLabel(tasks, i18n), focusable: true, focusReturn: anchorKey,
    minW: 240, maxW: 400, pad: INSET, radius: 12, shadow: "floating", fill: "surface-1",
    border: "border-weak", borderWidth: 0.5,
  }, [
    // Let Rune measure the widest title with the same font, without adding a visible row.
    ui.col({ h: 0, clip: true, opacity: 0, px: 18, role: "none" }, tasks.map((item) => (
      ui.text(taskTitle(item, showIds), ROW_TEXT, { noWrap: true, truncate: true, role: "none" })
    ))),
    ui.box({ w: "full", maxH: LIST_HEIGHT, clip: true }, [
      // Give the anchor the wrapped height before the virtual rows are mounted.
      ui.col({ w: "full", opacity: 0, role: "none" }, tasks.map((item) => (
        ui.text(taskTitle(item, showIds), ROW_TEXT, { w: "full", px: 18, py: 4, wrap: true, role: "none" })
      ))),
      list,
    ]),
  ]);
}

module.exports = { COMPLETION_MS, todoPill, todoList };
