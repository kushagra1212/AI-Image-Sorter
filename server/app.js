const express = require('express');
const cors = require('cors');
const { checkHealth } = require('./utils/llama-api');
const store = require('./utils/run-store');

// `deps.startSort(run)` is injected so tests can pass a no-op and the
// real bootstrap can pass the wired sort-runner.
function createApp(deps) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get('/api/health', async (req, res) => {
    res.json(await checkHealth());
  });

  app.get('/api/status', async (req, res) => {
    res.json(await store.getStatusSummary());
  });

  app.get('/api/runs', async (req, res) => {
    res.json(await store.listRuns());
  });

  app.get('/api/runs/:id', async (req, res) => {
    const run = await store.loadRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'run not found' });
    res.json(run);
  });

  app.get('/api/runs/:id/items', async (req, res) => {
    const run = await store.loadRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'run not found' });
    const since = Math.max(0, parseInt(req.query.since, 10) || 0);
    const limit = Math.min(2000, parseInt(req.query.limit, 10) || 500);
    res.json({
      runId: run.runId,
      status: run.status,
      phase: run.phase,
      counts: run.counts,
      passes: run.passes,
      categoryMap: run.categoryMap,
      error: run.error,
      total: run.items.length,
      since,
      items: run.items.slice(since, since + limit),
    });
  });

  app.post('/api/start-sort', async (req, res) => {
    const inputPath = (req.body.inputPath || '').trim();
    const outputPath = (req.body.outputPath || '').trim();
    if (!inputPath || !outputPath) {
      return res.status(400).json({ error: 'inputPath and outputPath required' });
    }
    if (await store.getActiveRun()) {
      return res.status(409).json({ error: 'A sort is already running' });
    }
    const run = store.createRun({ inputPath, outputPath, files: [] });
    await store.saveRun(run, { force: true });
    deps.startSort(run); // fire and forget
    res.status(202).json({ runId: run.runId });
  });

  return app;
}

module.exports = { createApp };
