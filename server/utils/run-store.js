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

async function flushNow(run) {
  await fs.mkdir(RUNS_DIR, { recursive: true });
  run.updatedAt = nowISO();
  const file = path.join(RUNS_DIR, `${run.runId}.json`);
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(run, null, 2));
  await fs.rename(tmp, file);
}

async function saveRun(run, { force = false } = {}) {
  // Debounce added in Task 4; for now always flush.
  await flushNow(run);
}

module.exports = { RUNS_DIR, createRun, saveRun, flushNow, _nowISO: nowISO };
