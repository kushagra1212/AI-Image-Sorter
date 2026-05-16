const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');

const RUNS_DIR = path.join(__dirname, '..', 'data', 'runs');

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

module.exports = {
  RUNS_DIR,
  createRun,
  saveRun,
  flushNow,
  _setDebounceMs,
  _nowISO: nowISO,
};
