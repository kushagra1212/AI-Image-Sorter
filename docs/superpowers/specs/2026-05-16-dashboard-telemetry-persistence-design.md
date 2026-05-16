# Dashboard Telemetry + Durable, Resumable Run State — Design

Date: 2026-05-16
Status: Approved (pending written-spec review)

## Problem

The AI Image Sorter dashboard exposes almost nothing about what happens
to each image: only a progress bar, a percentage, and the current
filename. Users cannot see which pass a file is in, what label the model
assigned, where a file landed, or why a file failed (e.g. the
`exceed_context_size_error` 400 currently thrown by large images).

State lives only in a single in-memory `sortingState` object on the
server, and only in React `useState` on the client. A browser refresh
loses the view entirely; a server restart loses the run. There is no
history of past runs.

Additionally, large images currently fail classification with HTTP 400:

```
request (4164 tokens) exceeds the available context size (4096 tokens)
type: exceed_context_size_error
```

## Goals

1. **Per-image telemetry in the dashboard** — a live log with one row
   per file: filename, kind, pass/status, raw model label, canonical
   label, destination folder, prompt tokens, and error reason. Plus a
   pass-overview summary panel.
2. **Durable + resumable run state** — run state persisted to disk;
   survives browser refresh and server restart. An interrupted run
   auto-resumes from where it stopped on server startup.
3. **Run history** — every run is saved separately; the dashboard has a
   run picker to browse any past run's full log and results.
4. **Fix the 400 token-overflow bug** — downscale images before sending
   them to the vision model.

## Non-Goals (YAGNI)

- Multi-user / auth / remote access (local single-user tool).
- A database (SQLite/Postgres) — rejected; JSON files are sufficient.
- Real-time push (SSE/WebSocket) — rejected; incremental polling is
  sufficient and matches the existing architecture.
- Pause/cancel controls, run deletion UI, retry-failed-only — not
  requested; deferred.
- Frontend automated test harness — repo has none; UI verified manually.

## Chosen Approach

**Approach A — JSON-file-per-run + incremental polling.** One JSON file
per run on disk. The server mutates an in-memory run object and flushes
it atomically (tmp file → `rename`) on a debounce. The client polls an
incremental tail endpoint with a cursor so the ~4950-row log is not
re-shipped every second. Selected over SQLite (extra native dependency,
overkill for a local tool) and SSE (more moving parts; refresh still
needs a snapshot fetch + cursor anyway). The only new dependency is
`sharp`, already required for the 400 fix.

## Data Model & Storage

Directory: `server/data/runs/` (git-ignored). One file `<runId>.json`
per run. `runId` = epoch-milliseconds string (sortable, filename-safe).
`*.tmp` files are ignored by readers (atomic-write scratch).

### Run file

```jsonc
{
  "runId": "1715881800123",
  "inputPath": "...",
  "outputPath": "...",
  "status": "processing|completed|error|interrupted",
  "phase": "scanning|classifying|merging|moving|done",
  "startedAt": "ISO",
  "updatedAt": "ISO",
  "finishedAt": "ISO|null",
  "totalFiles": 4950,
  "counts": {
    "classified": 0,
    "moved": 0,
    "errors": 0,
    "byCategory": { "screenshot": 12 }
  },
  "passes": {
    "classify": { "done": 0, "total": 4950 },
    "merge":    { "status": "pending|done|skipped|error" },
    "move":     { "done": 0, "total": 4950 }
  },
  "categoryMap": { "app screenshot": "screenshot" },
  "error": "",
  "items": [ /* ItemRecord[] — array index is the stable poll cursor */ ]
}
```

### ItemRecord

```jsonc
{
  "i": 0,
  "path": "/abs/.../20221225_084144.png",
  "name": "20221225_084144.png",
  "kind": "image|video|audio|document|other",
  "status": "pending|classifying|classified|moving|done|error",
  "rawLabel": "app screenshot|null",
  "canonicalLabel": "screenshot|null",
  "dest": "/abs/out/screenshot/...|null",
  "promptTokens": 4164,
  "error": "request (4164 tokens) exceeds...|null",
  "startedAt": "ISO",
  "finishedAt": "ISO|null"
}
```

### Item state machine (drives resume)

`pending → classifying → classified → moving → done`. `error` is
terminal. Non-image files skip classify (assigned a fixed kind bucket)
and go straight toward `moving`.

Resume rule on restart:
- Re-process classify for items where `status ∉ {classified, done, error}`.
- Run pass 2 (merge) if `passes.merge.status ≠ done`.
- Move items where `status = classified`.
- Items already `done` or `error` are skipped.

## Server Changes

### New module `server/utils/run-store.js`

- `createRun({ inputPath, outputPath, files })` — build run object +
  initial `items[]` (all `pending`), write file, return object.
- `saveRun(run)` — **atomic + debounced**. Mutate in memory; a flush
  writes `<runId>.json.tmp` then `rename`s over `<runId>.json`, at most
  once per ~1s while dirty. A **forced immediate flush** runs on phase
  change, completion, error, and process exit. A single write is
  in-flight at a time; a dirty flag coalesces concurrent saves.
- `listRuns()` — meta only (runId, status, paths, counts, startedAt),
  newest first. A `.json` that fails to parse is skipped with a log.
- `loadRun(runId)`, `getActiveRun()` (status `processing`).
- `recoverOnStartup()` — scan dir; any `processing` run → set
  `status:"interrupted"`, reset in-flight items
  (`classifying|moving` → `pending`), save.

### `runSort` refactor (`server/index.js`)

- Operate on a `run` object's `run.items[]` instead of a local array.
- Phases: `scanning → classifying → merging → moving → done`.
- Per item: update `status`, `rawLabel`, `canonicalLabel`, `dest`,
  `error`, `promptTokens`, timestamps; update `run.counts` and
  `run.passes`; call `saveRun(run)`.
- Resume mode honors the item state machine above and recomputes pass
  totals from remaining work.
- Single active run only (existing 409 guard retained).

### Startup auto-resume

On boot: `recoverOnStartup()`. If the newest run is `interrupted`,
automatically re-enter `runSort` in resume mode (no user action). Older
`processing`/`interrupted` files (should not normally exist given the
single-active guard) are marked `interrupted` but not resumed.

### Downscale fix (`server/utils/llama-api.js` / classify path)

Before base64-encoding for classification:

```
sharp(filePath)
  .rotate()                                  // honor EXIF orientation
  .resize({ width: MAX_DIM, height: MAX_DIM,
            fit: 'inside', withoutEnlargement: true })
  .jpeg({ quality: JPEG_Q })
  .toBuffer()
```

Constants: `MAX_DIM = 768`, `JPEG_Q = 80`. Encode the resulting buffer
as base64 with mime `image/jpeg`. Add `sharp` to `package.json`
dependencies.

Token capture: on success store `response.data.usage?.prompt_tokens`;
on a 400 parse `err.response.data.error.n_prompt_tokens` into
`item.promptTokens` and the message into `item.error`.

## API Surface

| Method | Route | Purpose |
|---|---|---|
| GET  | `/api/health` | unchanged |
| POST | `/api/start-sort` | body `{inputPath,outputPath}` (trimmed). Creates run, returns `{runId}`. 409 if a run is `processing`; 400 if paths empty. |
| GET  | `/api/runs` | list all runs (meta only, newest first) — feeds run picker |
| GET  | `/api/runs/:id` | full run object (meta + counts + passes + categoryMap + all items) |
| GET  | `/api/runs/:id/items?since=<n>&limit=<m>` | incremental tail: items with `i >= n` plus current `status/phase/counts/passes`. Default `limit=500`. Hot poll endpoint. |
| GET  | `/api/status` | `{ activeRunId \| null, latestRunId \| null }` so the client knows what to attach to on load |

The previous `/api/status`-returns-full-state shape is replaced; the
client is rewritten to match.

### Polling model

1. Client mounts → `GET /api/status` → `activeRunId` (else
   `latestRunId`).
2. `GET /api/runs/:id` once → full snapshot, paints whole dashboard
   (including existing rows after a refresh).
3. While that run is `processing`: poll
   `/api/runs/:id/items?since=<cursor>` every 1s; append new rows;
   update counts/phase. The client sends `cursor = (highest `i` seen)
   + 1`; the server returns items with `i >= cursor` (no overlap, no
   gap). Initial poll after the snapshot uses
   `cursor = snapshot.items.length`. Stop on
   `completed | error | interrupted`.

## Client / Dashboard UI

`App.js` (currently 197 lines, does everything) is split into focused
units under `client/src/`:

- `api.js` — add `getRuns`, `getRun(id)`, `getRunItems(id, since, limit)`,
  `getStatus`.
- `hooks/useRunPolling.js` — given a `runId`: fetch full snapshot once,
  then poll the `/items?since=cursor` tail every 1s, append rows, track
  cursor, stop on terminal status.
- `components/`: `ServerStatus`, `RunControls` (form + run-picker
  dropdown), `PassOverview`, `ProgressBar`, `ItemLog`.
- `App.js` — orchestration only: on mount `GET /api/status` → attach to
  `activeRunId` (poll) else show `latestRunId` read-only + idle form.

Layout (keeps the current Tailwind card style):

```
Header
ServerStatus card                              (unchanged)
RunControls card: input · output · [Start]
   └ Run picker ▾  (browse any past run)
Run view card (active or picked run):
   status badge [processing|completed|error|interrupted] · input→output
   PassOverview:  Classify 1240/4950 · Merge: pending · Move 0/4950
                  errors: 12 · categories: 8
   ProgressBar  ───────────────  37%
   ItemLog (table):
     name | kind | status | raw → canonical | dest | tokens | error
     filter: [All | Errors only]   ·  "showing last 300 of 4950"
```

`ItemLog` windowing: render only the most-recent 300 rows + a summary
line — no new dependency. Errors (e.g. the 400 token-overflow) show
inline in the `error` column, styled red.

Refresh behavior: reload mid-run → mount fetches snapshot → full log +
counts repaint → polling resumes. Server-restart mid-run → run shows
`interrupted`, then flips back to `processing` as auto-resume runs.

## Error Handling & Edge Cases

- **Per-image classify error** (400 token overflow, model down, sharp
  fail, unreadable): `item.status="error"`, `item.error=reason`,
  `counts.errors++`, file still moved to `uncategorized` (no data loss),
  `dest` recorded, processing continues.
- **sharp fails on a file** (corrupt / mislabeled extension): catch →
  one retry with original bytes → still fail → error item +
  `uncategorized`.
- **Pass-2 canonicalize fails**: `passes.merge.status="error"`,
  identity-map fallback (existing behavior); items keep `rawLabel` as
  `canonicalLabel`.
- **Copy fails**: existing fallback to `others`; recorded in `dest`
  with an error note.
- **saveRun write fails**: log, retry on next debounce tick, never
  crash the run; exit flush is best-effort.
- **Corrupt run file on load**: `.tmp` files ignored (tmp → rename is
  atomic); a `.json` that will not parse is skipped in `listRuns` with
  a log.
- **Guards kept**: 409 if a run is `processing`; 400 if paths empty.
  New run while the previous run is `completed` → new file, old
  preserved.
- **Accepted tradeoff (YAGNI)**: the full `items[]` array is rewritten
  per flush (~1–2 MB, ≤1/s) — acceptable for a local tool. An
  append-only log optimization is deferred unless it proves slow.

## Testing

Repo has no test runner (`package.json` `test` = error). Use the
built-in **`node:test`** (zero new dependency) for the server.

- **Unit**: `run-store` (create / atomic save / list / load /
  `recoverOnStartup`); resume skip-set from mixed item states;
  canonicalize identity fallback; sharp downscale (output ≤ 768px,
  jpeg, non-empty base64); MIME map.
- **Integration** (mock `llama-api`): start-sort writes a run file →
  completes with expected counts/items; injected 400 → `item.error` +
  `counts.errors` + file moved to `uncategorized`; simulated kill
  mid-run + restart → `recoverOnStartup` marks `interrupted`,
  auto-resume processes only the remaining items.
- **API**: `/api/runs`, `/api/runs/:id`, `/items?since` cursor
  pagination, `/api/status` active-vs-latest, 409 guard.
- **Frontend**: manual verification + optional `useRunPolling` cursor
  unit test. UI is not auto-tested (no CRA test setup to rely on).

## Affected Files

- `server/index.js` — `runSort` refactor, new routes, startup recovery.
- `server/utils/run-store.js` — new module.
- `server/utils/llama-api.js` — sharp downscale, token capture.
- `package.json` — add `sharp`; add a `test` script using `node:test`.
- `.gitignore` — add `server/data/`.
- `client/src/api.js` — new endpoints.
- `client/src/App.js` — orchestration-only rewrite.
- `client/src/hooks/useRunPolling.js` — new.
- `client/src/components/{ServerStatus,RunControls,PassOverview,ProgressBar,ItemLog}.js` — new.
- `test/` — server unit + integration tests.
