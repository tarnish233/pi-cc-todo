# Upstream relationship

Baseline: `@juicesharp/rpiv-todo@2.16.0` (repo `juicesharp/rpiv-mono`,
`packages/rpiv-todo`). MIT.

No PR is planned upstream — state-level batch retirement contradicts upstream's
stated design ("Reloading or compacting the session resets that tracking").
This file records the fork's deltas so a future upstream sync is a mechanical
merge rather than an archaeology exercise.

## Files changed vs upstream

| File | Delta |
| --- | --- |
| `pi/adapter.ts` | i18n registration block deleted; `trySid()` helper extracted; per-session `retirementPending` + `retireCompleted()` + `agent_settled` / idle `session_start` / `session_tree` sync added; render-mask reset calls removed |
| `pi/config.ts` | Rewritten. Inlines the config loader (with 500ms TTL cache + invalid-JSON warning dedup) and guidance validator, drops `@juicesharp/rpiv-config`, floors float `maxWidgetLines`, adds `clearCompletedOnNewBatch` / `keepCompleted`, config path moves to `pi-cc-todo` |
| `pi/tool/register.ts` | `DEFAULT_PROMPT_GUIDELINES` and `DEFAULT_PROMPT_SNIPPET` rewritten for restraint + automatic retirement |
| `pi/tui/todo-overlay.ts` | Uses local English labels; `WIDGET_KEY` → `pi-cc-todo`; render-layer `completedTaskIdsPendingHide` / `hiddenCompletedTaskIds` mask removed (pure projection of `TaskState`) |
| `core/state/state.ts` | Owns the shared `TOOL_NAME`, domain types, `TASK_ACTIONS`/`TASK_STATUSES`, `freshEmptyState()`, and strict `isTaskState()`/`cloneTaskState()` snapshot helpers |
| `core/state/state-reducer.ts` | Adds pure `retireCompletedTasks(state, keepCompleted)` helper and strips dangling deleted dependencies |
| `core/state/selectors.ts` | Adds `selectIsBatchCompleted(state)`; Pi widget layout lives in `pi/tui/overlay-layout.ts` |
| `pi/session/replay.ts` | Owns the `pi-cc-todo-state` persistence key and delegates snapshot validation/cloning to `core/state/state.ts` |
| `pi/session/store.ts` | Instance-scoped `createTodoStore()` factory (no module-level singleton) using the shared domain types |
| `pi/tui/format.ts` | Owns English `STATUS_LABELS` / `formatStatusLabel()` (replacing `state/i18n-bridge.ts`) and hardened tool/overlay formatting |
| `core/tool/format-content.ts`, `pi/tool/register.ts` | Shared tool result text is formatted separately from Pi's tool result envelope; both text and Pi UI use helpers in `core/tool/sanitize.ts` |

`pi/tool/normalize-params.ts` is upstream verbatim and load-bearing: it undoes
double-encoded `tasks[]` from vLLM/LiteLLM-served GLM/Qwen-class tool-call
parsers. Do not drop it when syncing.

## Removed vs upstream

- `locales/` (9 languages, 36K) and `state/i18n-bridge.ts`.
- Dependencies `@juicesharp/rpiv-config` (required) and `@juicesharp/rpiv-i18n`
  (optional peer).
- Render-layer completed-task hiding sets in `todo-overlay.ts`.

## Intentional behaviour differences

1. Multi-turn batches keep full `Todos (done/total)` progress until every task
   in the batch is `completed`; once settled, the next run retires completed
   tasks (`keepCompleted: 0` clears them and resets `nextId` to `1`;
   `keepCompleted > 0` prunes older entries while keeping the last N completed
   tasks and monotonic `nextId`).
2. `TodoOverlay` renders directly from `TaskState`, so compaction, `/tree`
   branch navigation, `/reload`, and session resume never re-flood or mis-hide
   rows.
3. Prompt guidelines default to restraint and rely on automatic retirement
   rather than manual post-completion `delete` calls.

## Deliberately kept from upstream

- Tool name `todo` (persistence key for replay, and every prompt guideline
  refers to it).
- Branch-replay persistence with no disk writes (`pi-cc-todo-state` custom
  entries authoritative over `toolResult` snapshots).
- Strict state machine and pre-mutation dependency validation.
- Overlay glyphs, row budget, collapse key, overflow summary.
