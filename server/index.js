const { createApp } = require('./app');
const store = require('./utils/run-store');
const { createSortRunner } = require('./sort-runner');
const {
  categorizeImage,
  canonicalizeCategories,
  downscaleImage,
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
  runStore: store,
});

function startSort(run) {
  // fire and forget; progress is read via the run file / API
  runner.runSort(run).catch((e) => console.error('runSort crashed:', e));
}

async function bootstrapResume(deps = { startSort }) {
  const interrupted = await store.recoverOnStartup();
  if (interrupted) {
    console.log(`Resuming interrupted run ${interrupted.runId}`);
    deps.startSort(interrupted);
  }
}

if (require.main === module) {
  const app = createApp({ startSort });
  const PORT = 3001;
  app.listen(PORT, async () => {
    console.log(`Backend running on http://localhost:${PORT}`);
    await bootstrapResume({ startSort });
  });
}

module.exports = { bootstrapResume, startSort };
