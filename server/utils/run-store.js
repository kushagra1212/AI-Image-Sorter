const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');

// Env-overridable so the test suite (which rmSync's this dir in afterEach)
// can point at a throwaway temp dir instead of nuking production run state.
const RUNS_DIR =
  process.env.SORT_RUNS_DIR || path.join(__dirname, '..', 'data', 'runs');

function nowISO() {
  return new Date().toISOString();
}

function createRun({ inputPath, outputPath, files }) {
  const runId = String(Date.now());
  const items = files.map((p, i) => ({
    i,
    path: p,
    name: path.basename(p),
    kind: null,
    status: 'pending',
    rawLabel: null,
    canonicalLabel: null,
    dest: null,
    promptTokens: null,
    error: null,
    startedAt: null,
    finishedAt: null,
  }));
  const ts = nowISO();
  return {
    runId,
    inputPath,
    outputPath,
    status: 'processing',
    phase: 'scanning',
    control: 'run', // 'run' | 'pause' | 'stop' — cooperative cancellation
    pauseReason: null, // 'manual' | 'llama-unhealthy' when paused
    startedAt: ts,
    updatedAt: ts,
    finishedAt: null,
    totalFiles: files.length,
    counts: { classified: 0, moved: 0, errors: 0, byCategory: {} },
    passes: {
      classify: { done: 0, total: files.length },
      merge: { status: 'pending' },
      move: { done: 0, total: files.length },
    },
    categoryMap: {},
    error: '',
    items,
  };
}

// WARNING: flushNow has no mutual exclusion. Concurrent forced saveRun(run, {force:true})
// calls for the same run can interleave — writeFile to the shared .tmp then rename — and
// tear a write. Callers must invoke forced saves sequentially (the single sort-runner orchestrator does).
async function flushNow(run) {
  await fs.mkdir(RUNS_DIR, { recursive: true });
  run.updatedAt = nowISO();
  const file = path.join(RUNS_DIR, `${run.runId}.json`);
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(run, null, 2));
  await fs.rename(tmp, file);
}

let DEBOUNCE_MS = 1000;
const timers = new Map(); // runId -> { timer, dirty }

function _setDebounceMs(ms) {
  DEBOUNCE_MS = ms;
}

async function saveRun(run, { force = false } = {}) {
  const id = run.runId;
  let state = timers.get(id);
  if (!state) {
    state = { timer: null, dirty: false };
    timers.set(id, state);
  }
  if (force) {
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    state.dirty = false;
    await flushNow(run);
    return;
  }
  state.dirty = true;
  if (state.timer) return;
  state.timer = setTimeout(async () => {
    state.timer = null;
    if (state.dirty) {
      state.dirty = false;
      try {
        await flushNow(run);
      } catch (e) {
        console.error('saveRun flush failed (will retry on next save):', e.message);
      }
    }
  }, DEBOUNCE_MS);
  if (state.timer.unref) state.timer.unref();
}

async function _readAll() {
  let names;
  try {
    names = await fs.readdir(RUNS_DIR);
  } catch {
    return [];
  }
  const runs = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue; // ignore .tmp and others
    try {
      const raw = await fs.readFile(path.join(RUNS_DIR, n), 'utf8');
      runs.push(JSON.parse(raw));
    } catch {
      console.error(`run-store: skipping unparseable ${n}`);
    }
  }
  runs.sort((a, b) => Number(b.runId) - Number(a.runId)); // newest first
  return runs;
}

async function listRuns() {
  const runs = await _readAll();
  return runs.map((r) => ({
    runId: r.runId,
    status: r.status,
    phase: r.phase,
    inputPath: r.inputPath,
    outputPath: r.outputPath,
    counts: r.counts,
    totalFiles: r.totalFiles,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
  }));
}

async function loadRun(runId) {
  try {
    const raw = await fs.readFile(path.join(RUNS_DIR, `${runId}.json`), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// A paused run is still "active" — its runner loop is alive (or recoverable)
// and a new sort must not be started over it.
const ACTIVE = new Set(['processing', 'paused']);

async function getActiveRun() {
  const runs = await _readAll();
  return runs.find((r) => ACTIVE.has(r.status)) || null;
}

// Items caught mid-flight when a run stops/pauses/crashes must be re-tried,
// not left stuck in a transient state.
function resetInflight(run) {
  for (const it of run.items) {
    if (it.status === 'classifying' || it.status === 'moving') {
      it.status = 'pending';
    }
  }
}

async function getStatusSummary() {
  const runs = await _readAll();
  const active = runs.find((r) => ACTIVE.has(r.status));
  return {
    activeRunId: active ? active.runId : null,
    latestRunId: runs.length ? runs[0].runId : null,
  };
}

async function recoverOnStartup() {
  const runs = await _readAll();
  let recovered = null;
  for (const r of runs) {
    // 'stopped' is terminal — the user explicitly halted it; never auto-resume.
    // 'processing' (crashed mid-run) and 'paused' (process died while paused)
    // are both recoverable.
    if (r.status !== 'processing' && r.status !== 'paused') continue;
    r.status = 'interrupted';
    r.control = 'run';
    r.pauseReason = null;
    resetInflight(r);
    await flushNow(r);
    // Only the newest recoverable run is returned for auto-resume.
    if (!recovered) recovered = r;
  }
  return recovered;
}

module.exports = {
  RUNS_DIR,
  createRun,
  saveRun,
  flushNow,
  _setDebounceMs,
  _nowISO: nowISO,
  listRuns,
  loadRun,
  getActiveRun,
  getStatusSummary,
  recoverOnStartup,
  resetInflight,
};
