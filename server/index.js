const { createApp } = require('./app');
const store = require('./utils/run-store');
const { createSortRunner } = require('./sort-runner');
const {
  categorizeImage,
  canonicalizeCategories,
  downscaleImage,
  checkHealth,
} = require('./utils/llama-api');
const {
  findAllFiles,
  classifyFile,
  copyFileToCategory,
} = require('./utils/file-utils');

const runner = createSortRunner({
  findAllFiles,
  classifyFile,
  copyFileToCategory,
  downscaleImage,
  categorizeImage,
  canonicalizeCategories,
  checkHealth,
  runStore: store,
});

// Tracks which runs have a runner loop alive in THIS process. Not a source
// of truth for control state (that is the persisted run.control) — only
// used so `resume` knows whether to re-dispatch a dead loop.
const activeRunners = new Set();

function startSort(run) {
  activeRunners.add(String(run.runId));
  runner
    .runSort(run)
    .catch((e) => console.error('runSort crashed:', e))
    .finally(() => activeRunners.delete(String(run.runId)));
}

function isRunnerActive(id) {
  return activeRunners.has(String(id));
}

async function bootstrapResume(deps = { startSort }) {
  const interrupted = await store.recoverOnStartup();
  if (interrupted) {
    console.log(`Resuming interrupted run ${interrupted.runId}`);
    deps.startSort(interrupted);
  }
}

if (require.main === module) {
  const app = createApp({ startSort, isRunnerActive });
  const PORT = 3001;
  app.listen(PORT, async () => {
    console.log(`Backend running on http://localhost:${PORT}`);
    await bootstrapResume({ startSort });
  });
}

module.exports = { bootstrapResume, startSort, isRunnerActive };
