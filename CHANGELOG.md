# Changelog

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
