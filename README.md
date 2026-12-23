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
the next run turns those completed tasks into tombstones. History stays
resolvable for `get` lookups while the panel and `list` stay clean.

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
pi install git:github.com/tarnish233/pi-cc-todo@v0.3.1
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
| `askUserQuestionTimeout` | `"5m"` | Skip an untouched terminal questionnaire after `"60s"`, `"5m"`, or `"10m"`. Set `"never"` to always wait. |
| `askUserQuestionCountdownSeconds` | `30` | Show a countdown in the question footer for the final N seconds. A non-negative integer; `0` hides the countdown without disabling the timeout. |
| `guidance` | — | Replaces the built-in prompt copy. Both fields are all-or-nothing. |

```json
{
  "maxWidgetLines": 8,
  "clearCompletedOnNewBatch": true,
  "keepCompleted": 1,
  "askUserQuestionTimeout": "5m",
  "askUserQuestionCountdownSeconds": 30
}
```

### Question timeout

The timeout needs the bundled patch for
[`@juicesharp/rpiv-ask-user-question@2.16.0`](https://www.npmjs.com/package/@juicesharp/rpiv-ask-user-question).
With that package already installed in Pi, apply the patch from this checkout:

```sh
npm run patch:questionnaire
```

The command also patches `pi-cc-extensions@1.0.26` if installed, so both the
native and Claude Code-style transcript show **Timed out — no answer**. It only
applies to these exact npm versions, is safe to rerun, and does not change Pi
settings. Use `npm run patch:questionnaire -- --check` to check without changes,
or `-- --reverse` to undo. Restart Pi after applying. If a package is reinstalled,
reapply its patch; an upgraded npm version needs a matching patch. To replace an
older revision of a local patch, undo it using the earlier checkout (or reinstall
the pinned npm package), then apply the current patch.

`pi-cc-todo` only supplies the setting, read for each new questionnaire. Each
terminal questionnaire owns its timer: touching one does not disarm another.
Once you interact with a questionnaire it waits for you to finish or cancel,
so unfinished selections and notes are not discarded. By default the footer
shows `Closes in 30s` during the final 30 seconds and updates once per second.
If the countdown window exceeds the timeout, it is shown from the start. The
hint disappears when you interact and is never shown for `"never"` or `0`.
An untouched questionnaire times out with **no answer**; it never auto-selects
or treats silence as consent. RPC, headless mode, tool approvals, and unpatched
questionnaires are unchanged.

## Tool

`todo` with actions `create` (one task, or several independent tasks via
`tasks[]`), `update`, `list`, `get`, `delete` (tombstone), `clear`.

Status machine: `pending → in_progress → completed`, plus `deleted` as a
terminal tombstone. `completed → in_progress` is rejected. `blockedBy` rejects
dangling ids, deleted dependencies, self-blocks, and cycles before anything is
written.

## Development

```sh
PI_TYPESCRIPT_PATH=/path/to/typescript/lib/typescript.js npm run typecheck
npm test
# With both supported npm packages installed and patched:
npm run test:questionnaire
```

## Licence

MIT. Original work © 2026 juicesharp; fork changes © the fork's author.
