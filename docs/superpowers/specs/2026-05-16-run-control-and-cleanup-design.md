# Design Spec: Run Control & Destination Cleanup

## Overview

Extends the AI Image Sorter with runtime control over an in-flight sort
(pause, resume, stop), automatic pause when the local `llama-server` becomes
unhealthy, and destination-management actions (per-file delete, whole-run
output delete, re-categorize, full destination wipe), plus a clearer
file→category mapping view.

Source files are never modified or deleted by any feature here — the
destination holds *copies*, so every destructive action is recoverable by
re-running the sort.

## Goals

- Manual **Pause / Resume / Stop** of a running sort.
- **Stop** halts after the current file, keeps partial progress, and is
  resumable later (reuses the existing interrupted-resume machinery).
- **Auto-pause** when `llama-server` goes unhealthy mid-run, with **automatic
  resume** once it is healthy again — no silent dumping to `uncategorized`.
- Destination cleanup: per-file delete, delete a whole run's output,
  re-categorize a misclassified file, wipe the entire destination directory.
- Mapping view: category-grouped summary plus full source→destination paths.

## Non-Goals

- No changes to the classification model, prompt, or merge logic.
- No multi-user / concurrent-run support (single-user local tool).
- No undo history beyond "re-run the sort" (sources are preserved).

## Architecture

Single in-process Express backend + React frontend (unchanged topology). The
sort-runner remains fire-and-forget; control is mediated through a **persisted
control field** on the run JSON that the runner checks at each item boundary
(cooperative cancellation).

### Why a persisted control field

The runner runs in-process but the control endpoints load runs from disk as
fresh objects (not the same instance the loop holds). A persisted
`run.control` field is the single source of truth: it survives a process
restart for free, reuses the existing run-store persistence and
interrupted-resume path, and avoids in-memory/disk drift. Reaction latency is
bounded by one in-flight file (one classify call), which is acceptable for a
local tool.

Rejected alternatives: an in-memory active-run registry with
AbortController/emitter (faster but lost on restart, two sources of truth);
a separate worker process with IPC (overkill for a single-user local tool).

## Data Model Changes (run-store)

Added to the run object created by `createRun`:

- `control`: `'run' | 'pause' | 'stop'` — default `'run'`.
- `pauseReason`: `string | null` — e.g. `'manual'`, `'llama-unhealthy'`.

New `status` values: `'paused'`, `'stopped'` (in addition to existing
`processing | completed | error | interrupted`).

`recoverOnStartup` changes:

- `status === 'paused'`: treat like `interrupted` — eligible for auto-resume
  (reset `classifying`/`moving` items to `pending`, resume newest).
- `status === 'stopped'`: terminal — left as-is, never auto-resumed.

Terminal set used by the client poller and `App` becomes
`['completed', 'error', 'interrupted', 'stopped']`. `paused` is **not**
terminal (the poller keeps polling so the UI stays live while paused).

## Control Flow (sort-runner)

A helper `checkControl(run)` is invoked at the top of every iteration of the
classify loop and the move loop:

1. Re-read the run file's `control` (and `status`) from disk.
2. If `control === 'stop'`: set `run.status = 'stopped'`,
   `run.phase = 'stopped'`, force-save, and signal the caller to return
   (the run is resumable later via the interrupted/paused recovery path).
3. If `control === 'pause'`: set `run.status = 'paused'`, force-save, then
   enter a wait loop that, every ~1s:
   - re-reads `control`; if it became `run` → restore `run.status =
     'processing'`, force-save, continue the pass;
   - if it became `stop` → behave as the stop case above;
   - if `pauseReason === 'llama-unhealthy'`, also re-check `/api/health`
     internally and, when healthy again, auto-flip `control` back to `run`
     and clear `pauseReason` (auto-resume).
4. Otherwise (`control === 'run'`): inline **throttled health check** — at
   most once per ~5s — and if `llama-server` is unhealthy, set
   `control = 'pause'`, `pauseReason = 'llama-unhealthy'`, force-save, and
   fall into the pause path. This prevents the current failure mode where a
   dead server silently routes every image to `uncategorized`.

The health watchdog is folded into this loop (no separate timer), keeping
timer-lifecycle bugs out and remaining restart-safe.

## API

### Control

- `POST /api/runs/:id/control` — body `{ "action": "pause" | "resume" | "stop" }`.
  - `pause` → set `control='pause'`, `pauseReason='manual'`.
  - `resume` → set `control='run'`, clear `pauseReason`.
  - `stop` → set `control='stop'`.
  - 404 if run not found; 409 if the run is already terminal.

### Destructive Operations

All paths below are validated by a shared **safety guard** (see Safety).

- `DELETE /api/runs/:id/items/:i` — unlink `item.dest`; set
  `item.deleted = true` (row kept for history); decrement
  `counts.byCategory[item.canonicalLabel]` and `counts.moved`.
- `POST /api/runs/:id/items/:i/recategorize` — body `{ "category": "string" }`.
  Sanitize category, compute a non-clobbering target path under
  `outputPath/<sanitized>/`, move the existing copy, update
  `item.canonicalLabel`, `item.dest`, and `counts.byCategory`.
- `DELETE /api/runs/:id/output` — for every item with a `dest` inside
  `outputPath`, unlink the file and mark `item.deleted = true`; prune now-empty
  category directories. The run record itself is kept (history preserved).
- `DELETE /api/destination` — body `{ "path": "string" }`. Remove the contents
  of the given output directory. Broadest action; requires explicit
  confirmation client-side.

## Safety

A single guard module validates every destructive target:

- Resolve both the target and the run's `outputPath` with `path.resolve`; the
  target must be **contained within** the resolved `outputPath`
  (`resolved.startsWith(outputPath + path.sep)`), defeating `../` traversal.
- Refuse if the output/destination path resolves to filesystem root `/`, the
  user's home directory, or a path that equals or contains the run's
  `inputPath` (never touch sources).
- `DELETE /api/destination` and `DELETE /api/runs/:id/output` require an
  explicit client confirmation step before the request is sent.

Guard failures return HTTP 400 with a descriptive `error`; no filesystem
action is taken.

## Frontend

- **`api.js`**: add `runControl(id, action)`, `deleteItem(id, i)`,
  `recategorizeItem(id, i, category)`, `deleteRunOutput(id)`,
  `wipeDestination(path)`.
- **`ServerStatus`**: poll `/api/health` every ~3s (currently a one-shot on
  mount) so server state and the pause reason stay live.
- **`RunActions`** (new): state-aware Pause / Resume / Stop buttons; a status
  badge that surfaces `pauseReason`
  (e.g. "Paused — llama-server unhealthy, auto-resuming…").
- **`ItemLog`**: each row gains a Delete button and an inline Re-categorize
  input/select; show full source path (`it.path`) and full destination
  (`it.dest`) with copy-to-clipboard; rows with `deleted` are dimmed and
  non-actionable.
- **`CategorySummary`** (new): collapsible groups derived from
  `counts.byCategory` / items (`invoices (12)`, `receipts (5)`, …); expanding
  a group lists its files. Hosts the "Delete this run's output" and "Wipe
  destination" buttons, each behind a confirmation modal (wipe requires typed
  confirmation of the path).

## Error Handling

- Control endpoint on a terminal run → 409, surfaced inline in `RunActions`.
- Guard rejection → 400 with reason, surfaced where the action was triggered.
- A delete/recategorize whose `dest` no longer exists on disk → treat as
  already-gone success (idempotent), still update counts/flags.
- Auto-pause path: if the health re-check itself errors (network), treat as
  unhealthy (stay paused) rather than resuming into a broken server.

## Testing Plan

**Unit**

- Safety guard: containment pass/fail, `../` traversal rejected, `/`/home/
  inputPath-containing paths rejected.
- Recategorize target-path math (non-clobbering, sanitized folder).
- run-store control-state transitions and `recoverOnStartup` handling of
  `paused` (resumes) vs `stopped` (stays terminal).

**Integration (mocked runner deps)**

- Stop at an item boundary → run becomes `stopped`, partial progress kept,
  then resumable via recovery.
- Manual pause → `paused`; resume → continues from the same item.
- Mocked health goes unhealthy mid-run → auto `paused` with
  `pauseReason='llama-unhealthy'`; health restored → auto-resumes; no items
  routed to `uncategorized` due to the outage.
- Delete / recategorize / whole-run-output endpoints: filesystem effect plus
  `counts.byCategory` correctness; traversal-attempt inputs rejected with 400.

**Manual**

- Small mixed image set: pause/resume/stop from the UI; kill `llama-server`
  mid-run and confirm auto-pause then auto-resume on restart; delete and
  re-categorize a file from the log; delete a run's output; wipe destination
  behind the confirmation modal.
