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
| `index.ts` | i18n registration block deleted; `trySid()` helper extracted; per-session `retirementPending` + `retireCompleted()` + `agent_settled` / idle `session_start` / `session_tree` sync added; render-mask reset calls removed |
| `config.ts` | Rewritten. Inlines the config loader (with 500ms TTL cache + invalid-JSON warning dedup) and guidance validator, drops `@juicesharp/rpiv-config`, floors float `maxWidgetLines`, adds `clearCompletedOnNewBatch` / `keepCompleted`, config path moves to `pi-cc-todo` |
| `todo.ts` | `DEFAULT_PROMPT_GUIDELINES` and `DEFAULT_PROMPT_SNIPPET` rewritten for restraint + automatic retirement; imports `state/labels.ts` and `state/state.ts` |
| `todo-overlay.ts` | Imports `state/labels.ts`; `WIDGET_KEY` → `pi-cc-todo`; render-layer `completedTaskIdsPendingHide` / `hiddenCompletedTaskIds` mask removed (pure projection of `TaskState`) |
| `state/state.ts` | Owns zero-dependency persistence constants (`TOOL_NAME`, `STATE_ENTRY_TYPE` → `pi-cc-todo-state`), domain types, and `freshEmptyState()` |
| `state/state-reducer.ts` | Adds pure `retireCompletedTasks(state, keepCompleted)` helper; imports domain types from `state/state.ts` |
| `state/selectors.ts` | Adds `selectIsBatchCompleted(state)`; drops unused `ACTIVE_STATUSES` |
| `state/replay.ts` | Imports `STATE_ENTRY_TYPE` / `TOOL_NAME` / `freshEmptyState` from `state/state.ts` |
| `state/store.ts` | Uses `freshEmptyState` and domain types from `state/state.ts` |
| `state/labels.ts` | New. Replaces `state/i18n-bridge.ts` with an English `t()` passthrough + `STATUS_LABELS` lookup |
| `state/invariants.ts`, `state/task-graph.ts` | Domain type import path → `state/state.ts` |
| `tool/types.ts` | Re-exports domain types and `TOOL_NAME` / `STATE_ENTRY_TYPE` from `state/state.ts` |
| `tool/sanitize.ts`, `tool/response-envelope.ts`, `view/format.ts` | Shared `formatTaskRefs` / `formatActiveForm` helpers in `tool/sanitize.ts` |

`tool/normalize-params.ts` is upstream verbatim and load-bearing: it undoes
double-encoded `tasks[]` from vLLM/LiteLLM-served GLM/Qwen-class tool-call
parsers. Do not drop it when syncing.

## Removed vs upstream

- `locales/` (9 languages, 36K) and `state/i18n-bridge.ts`.
- Dependencies `@juicesharp/rpiv-config` (required) and `@juicesharp/rpiv-i18n`
  (optional peer).
- Render-layer completed-task hiding sets in `todo-overlay.ts`.

## Intentional behaviour differences

1. Multi-turn batches keep full `Todos (done/total)` progress until every task
   in the batch is `completed`; once settled, the next run turns completed tasks
   into tombstones (sparing `keepCompleted`).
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
