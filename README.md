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

### Explicit batch handoff in Pi

In Pi's TUI, type `/todos ` to see subcommands and press Tab to complete a
prefix. Type `/todos restore ` to see available archive IDs on the current
branch when idle with an empty list. Bare `/todos` still shows the active list.

In an idle interactive session:

- `/todos archive` saves the current checklist if it has unresolved work and
  starts an empty list. It does not mark anything completed.
- `/todos unresolved` lists only unresolved rows from outstanding archives on
  this branch, with a restore command for each batch.
- `/todos restore <archive-id>` restores a whole batch into an **empty** list
  and consumes that archive. Keeping the original IDs, completed prerequisites,
  dependencies and metadata avoids dangling references. Archive current work
  first rather than overwriting or merging it.

Normal input, retries and background notifications never archive work. Each
handoff is one session entry. Branch replay and compaction preserve archives;
they are not copied into ordinary tool results.

**Write compatibility:** Until the first explicit archive, existing callers
can use numeric IDs as before. From that point, read `todo(action:"list")`
and pass its `writeToken` on every write, including create and clear. Use the
new token returned by each create: branches can allocate the same numeric ID
independently. The `batchId` stays stable across edits and creates. Archive,
restore, clearing the last task or retiring a completed batch issue a new
identity and token. A stale or missing token rejects the whole
write, even if the new batch reuses `#1`. Never retarget a delayed operation
by substituting a fresh token. This is a consistency check, not authorization.
Older versions do not enforce the guard; avoid editing archived sessions with them.

## Development

```sh
PI_TYPESCRIPT_PATH=/path/to/typescript/lib/typescript.js npm run typecheck
npm test
```

## Licence

MIT. Original work © 2026 juicesharp; fork changes © the fork's author.
