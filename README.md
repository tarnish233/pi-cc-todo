# pi-cc-todo

A persistent todo overlay for Pi: one `todo` tool, a live panel above the editor,
and a `/todos` command. Forked from
[`@juicesharp/rpiv-todo`](https://github.com/juicesharp/rpiv-mono/tree/main/packages/rpiv-todo)
2.16.0 (MIT), with four deliberate changes.

This repository also maintains [opencode-todo](opencode-todo/README.md), the
OpenCode V2 plugin. Both adapters use the task model, reducer, dependency checks,
and tool result text in [`core/`](core/). The Pi package installs from the root
via `index.ts`: [`pi/adapter.ts`](pi/adapter.ts) connects Pi's tools and session
lifecycle to the core, and [`pi/tui/`](pi/tui/) handles display and commands.
Each host keeps its own session storage. The OpenCode plugin installs from
`opencode-todo/` in a checkout or from a standalone package staged by
`npm run build:opencode`.

## What the fork changes

**1. Finished batches are retired in state, not masked in the render layer.**
Upstream kept completed tasks in `TaskState` forever and only masked them inside
`TodoOverlay`. Every compaction reset that mask, so a long session kept
re-flooding the panel with its finished backlog. This fork keeps full
`Todos (done/total)` progress across turns while any task in the batch is still
`pending` or `in_progress`; once the whole batch finishes and the run settles,
the next run retires the finished batch (`keepCompleted: 0` clears it and resets
numbering back to `#1` so snapshots stay small; `keepCompleted > 0` keeps only
the last N completed tasks while preserving monotonic IDs). Mid-batch `delete`
still leaves tombstones so IDs are never reused within an active batch.

```json
{ "clearCompletedOnNewBatch": true, "keepCompleted": 0 }
```

`keepCompleted: 2` keeps the last two finished tasks visible as a short trail.

**2. Pure state-driven overlay.**
Because retirement happens in `TaskState`, `TodoOverlay` needs no separate
render-side hidden-ID sets — compaction, `/tree` branch switches, `/reload`, and
session resume all show the exact state of the active branch without re-flooding.

**3. Balanced two-sided prompt trigger.**
Upstream's guideline opened with "immediately after receiving new instructions to
capture requirements", which reliably produced a list for one-line tasks. This
fork pairs an explicit `WHEN TO CREATE A LIST` rule (proactively plan 3+
non-trivial phases/steps up front and mark the final step `completed` before the
final reply) with a `WHEN TO SKIP` boundary (no list for conversational or 1-2
action requests).

**4. No optional SDK dependencies.**
English-only UI. No `@juicesharp/rpiv-config`, no `@juicesharp/rpiv-i18n`, no
bundled locale files.

Everything else — the strict reducer, dependency-cycle rejection, tombstones,
atomic batch creation, branch replay without disk writes, the overlay's glyphs
and row budget — is upstream's design, kept intact.

## Install

Install the tagged release from GitHub:

```sh
pi install git:github.com/tarnish233/pi-cc-todo@v0.4.3
```

For a local checkout, use `pi install ./pi-cc-todo` from its parent directory,
or add the checkout path to `packages` in `~/.pi/agent/settings.json`.
Enable only one extension that registers the `todo` tool at a time.

## Configuration

Read-only, at `$XDG_CONFIG_HOME/pi-cc-todo/config.json` or
`~/.config/pi-cc-todo/config.json`. The extension never writes it. Upstream's
`rpiv-todo` path is deliberately not read so on-disk settings cannot collide
(only one `todo` tool extension should be enabled at a time).

| Key | Default | Effect |
| --- | --- | --- |
| `maxWidgetLines` | `12` | Content rows the overlay may use, heading included. `0` turns the panel off; floor of `3`. Read per render. |
| `collapseKey` | `"ctrl+shift+t"` | Collapse/expand shortcut. `"off"` disables it. Rebind needs `/reload`. |
| `clearCompletedOnNewBatch` | `true` | Retire tasks finished in a previous batch once new work starts. |
| `keepCompleted` | `0` | How many recently completed tasks the sweep spares. |
| `guidance` | — | Replaces the built-in prompt copy. Both fields are all-or-nothing. |

```json
{
  "maxWidgetLines": 8,
  "clearCompletedOnNewBatch": true,
  "keepCompleted": 1
}
```

## Tool

`todo` with actions `create` (one task, or several independent tasks via
`tasks[]`), `update` (single `id` or atomic batch `updates[]`), `list`, `get`,
`delete` (single `id` or batch `ids[]`), `clear`.

Status machine: `pending → in_progress → completed` (new tasks default to
`pending`, or may start directly as `in_progress` on `create`), plus `deleted` as
a terminal tombstone (when deleting the last visible task leaves an empty list,
numbering resets to `#1`). `completed → in_progress` is rejected. `blockedBy`
rejects dangling ids, deleted dependencies, self-blocks, and cycles before
anything is written. Creating tasks while prior open tasks exist echoes those
open tasks so superseded routes are easy to clean up.

### Pi: checking unfinished work

After a non-aborted run successfully uses `todo` (including reads), Pi checks
for tasks still marked `in_progress`. The next run's first request can include
one temporary status-only reminder with task IDs, not task text. This does not
start a request, resume work, change tasks, or prevent parallel work. The
reminder is skipped if `todo` is disabled or the last message is not user input.

Unresolved `blockedBy` dependencies and explicit metadata markers are excluded:
`blocked` or `waiting` set to true or a non-empty reason, or `status` set to
`"blocked"` or `"waiting"`. These are metadata conventions, not new task statuses.
Unchanged tasks are not reminded again, even after compaction. Candidates and
deduplication are in memory only: reload and branch switches discard them.
Restoring a list alone never schedules a reminder.

## Development

```sh
PI_TYPESCRIPT_PATH=/path/to/typescript/lib/typescript.js npm run typecheck
npm test
```

## Licence

MIT. Original work © 2026 juicesharp; fork changes © the fork's author.
