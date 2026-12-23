# Changelog

## 0.4.1 - 2026-12-23

- **Clean batch-retirement reset (`core/`)**: When a finished batch retires with `keepCompleted: 0` (default), clear completed tasks and reset `nextId` back to `1` (even if the retired batch had `blockedBy` dependencies), keeping numbering fresh across batches and preventing snapshot bloat in long sessions. When `keepCompleted > 0`, prune older completed items and stale tombstones while preserving monotonic `nextId`.
- **OpenCode UI parity & performance (`@tarnish233/opencode-todo` 0.1.4)**:
  - Hide `#id` in OpenCode Desktop and TUI unless at least one visible task has `blockedBy` dependencies, matching Pi's overlay.
  - Memoize the OpenCode TUI `createResource` source as a primitive string key so unrelated session signal updates do not trigger redundant `api.get` RPC fetches.
  - Deduplicate Desktop `entryFor`/`planFor` cache lookups and guard `mergeMetadata` against non-object values.

## 0.4.0 - 2026-12-23

### Changed

- **Shared core hardening (`core/`)**:
  - Reject mutating `deleted` tombstones, blank `subject` updates, and cross-action parameter misuse (`blockedBy` on `update`, `addBlockedBy`/`removeBlockedBy`/`status` on `create`).
  - Deduplicate `blockedBy` on `create`, normalize `metadata` consistently across `create`/`update` with order-independent equality, strip dangling deleted dependencies on `delete`/`retireCompletedTasks`, fix `detectCycle` when combined with `removeBlockedBy`, ignore deleted tasks in `deriveBlocks`, and skip persisting no-op `clear` on empty state.
  - Consolidate `TASK_ACTIONS`, `TASK_STATUSES`, strict `isTaskState` snapshot validation, and deep `cloneTaskState` in `core/state/state.ts` for both Pi and OpenCode.
- **Pi adapter & TUI (`pi/`)**:
  - Persist session entries before committing in-memory state in `registerTodoTool`, avoiding store/log divergence on stale proxies or write errors.
  - Replace the module-level session store singleton with an instance-scoped `createTodoStore()` so separate in-process sessions cannot interfere on shutdown.
  - Prioritize `in_progress` tasks when truncating the overlay and report accurate overflow counts (`completed`, `in progress`, `pending`); harden `renderTodoCall`/`renderTodoResult` against streaming or malformed tool arguments.
  - Inline single-use `response-envelope.ts`, drop the `t()` passthrough stub in `labels.ts`, and remove unused barrel re-exports.
- **OpenCode adapter (`@tarnish233/opencode-todo` 0.1.3)**:
  - Apply shared strict `isTaskState` validation on storage/fork snapshots, serialize and notify on `fork`, and filter blank/control-only `activeForm`.
  - Fix Desktop GUI `rpc.opencode-todo.updated` filtering by normalizing `event.serverId`, switch the 24-entry cache to LRU while protecting `openEntry` from eviction, extend cold-start `rpc.unavailable` retry to ~4.2 s, and show `activeForm` and `blockedBy` in Desktop GUI and TUI.
  - Preserve previously loaded TUI sidebar tasks across transient RPC errors and add cold-start retry.
  - Collapse `opencode-todo/shared` to a single symlink, flatten `scripts/stage-opencode.mjs` with `plugin.toml` version verification, guard `opencode-todo/package.json` with `prepublishOnly`, and include OpenCode in `npm run typecheck` and CI.

### Removed

- Removed the Pi-only `ask-user-question` timeout configuration (`askUserQuestionTimeout`, `askUserQuestionCountdownSeconds`), bundled patches, patch script, and questionnaire tests so this repository stays focused strictly on Todo across Pi and OpenCode.

## 0.3.1 - 2026-12-21

- Slim `todo` tool description, parameter schema descriptions, and default `promptGuidelines` (8 guidelines consolidated to 3) with automated budget guardrails, reducing permanent prompt footprint by ~49% while preserving proactive multi-step tracking and status invariants.

## 0.3.0 - 2026-12-15

- Add `askUserQuestionTimeout` (`"never"`, `"60s"`, `"5m"`, `"10m"`; default `"5m"`) for untouched terminal questionnaires. Timers are independent and never select an answer on the user's behalf.
- Add `askUserQuestionCountdownSeconds` to control the final countdown window (default `30`; `0` hides it without disabling the timeout).
- Bundle version-checked patches for `@juicesharp/rpiv-ask-user-question@2.16.0` and optional `pi-cc-extensions@1.0.26`, including a distinct **Timed out — no answer** receipt.

## 0.2.0 - 2026-12-02

- Include a versioned `details.piCcTodoTransition` on tool results when an update actually changes a task's status. The payload records the task id, before/after statuses and whether the batch just finished. Snapshot persistence and model-visible output are unchanged.

## 0.1.0

Fork of `@juicesharp/rpiv-todo` 2.16.0 (MIT).

### Changed

- **Completed batches are retired in state on the next run.** Multi-turn batches
  keep full `Todos (done/total)` progress while `pending` or `in_progress` tasks
  remain; once every task in the batch is `completed` and the run settles, the
  next run turns them into tombstones. Configurable via
  `clearCompletedOnNewBatch` and `keepCompleted`.
- **Stateless overlay projection.** Removed upstream's render-layer
  completed-ID mask so `keepCompleted`, `clearCompletedOnNewBatch: false`,
  compaction, `/tree` branch switches, and `/reload` / resume stay consistent.
- **Two-sided prompt guidance.** Replaced the unconditional up-front trigger
  with explicit creation for three or more non-trivial steps and skipping for
  quick requests. The guidelines also align cleanup with automatic retirement.
- **No optional SDK dependencies.** `@juicesharp/rpiv-config` and
  `@juicesharp/rpiv-i18n` removed; the config loader (with sub-second TTL cache
  and warning deduplication) and guidance validator are inlined, and the i18n
  bridge is now `state/labels.ts` (English only).
- **Namespaced config and state entries.** Config directory, widget key, and
  session-entry type are `pi-cc-todo*`, preventing file and session-entry
  cross-contamination with upstream installs.

### Removed

- `locales/` (9 languages, 36K) and `state/i18n-bridge.ts`.
