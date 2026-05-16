const express = require('express');
const cors = require('cors');
const { checkHealth } = require('./utils/llama-api');
const store = require('./utils/run-store');
const cleanup = require('./utils/cleanup');

// `deps.startSort(run)` is injected so tests can pass a no-op and the
// real bootstrap can pass the wired sort-runner. `deps.isRunnerActive(id)`
// reports whether a runner loop is alive in-process for that run (used to
// decide whether `resume` must re-dispatch). Defaults keep older tests
// (which only inject startSort) working unchanged.
function createApp(deps) {
  const { startSort, isRunnerActive = () => false } = deps;
  const app = express();
  app.use(cors());
  app.use(express.json());

  // Genuinely-finished runs cannot be controlled; everything else
  // (processing/paused/interrupted/stopped) can.
  const CONTROL_TERMINAL = new Set(['completed', 'error']);

  function sendOpError(res, err) {
    if (err.guard) return res.status(400).json({ error: err.message });
    if (err.code === 'ENOITEM') return res.status(404).json({ error: err.message });
    console.error('operation failed:', err);
    return res.status(500).json({ error: err.message || 'operation failed' });
  }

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
      control: run.control,
      pauseReason: run.pauseReason,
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
    startSort(run); // fire and forget
    res.status(202).json({ runId: run.runId });
  });

  // --- Run control: pause / resume / stop --------------------------------
  app.post('/api/runs/:id/control', async (req, res) => {
    const run = await store.loadRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'run not found' });
    const action = (req.body.action || '').trim();
    if (!['pause', 'resume', 'stop', 'retry'].includes(action)) {
      return res.status(400).json({ error: 'action must be pause | resume | stop | retry' });
    }

    // `retry` is the only action valid on a terminal run: it re-dispatches
    // the runner from where it left off. Classification is preserved (the
    // runner skips classified/done items), so this is a copy-only resume —
    // e.g. recovering an errored move pass after freeing disk space.
    if (action === 'retry') {
      if (!['error', 'completed', 'stopped'].includes(run.status)) {
        return res.status(409).json({ error: `cannot retry a ${run.status} run` });
      }
      run.control = 'run';
      run.error = '';
      run.pauseReason = null;
      store.resetInflight(run);
      run.status = 'processing';
      await store.saveRun(run, { force: true });
      startSort(run);
      return res.json({ ok: true, status: run.status, control: run.control });
    }

    if (CONTROL_TERMINAL.has(run.status)) {
      return res.status(409).json({ error: `run already ${run.status}` });
    }

    const live = isRunnerActive(run.runId);
    if (action === 'pause') {
      run.control = 'pause';
      run.pauseReason = 'manual';
      if (!live) run.status = 'paused'; // no loop to flip it for us
    } else if (action === 'stop') {
      run.control = 'stop';
      if (!live) {
        run.status = 'stopped';
        run.phase = 'stopped';
      }
    } else {
      // resume
      run.control = 'run';
      run.pauseReason = null;
      if (!live) {
        // The loop already exited (stopped / interrupted / paused-dead):
        // re-dispatch it. The live-loop case self-resumes from its wait loop.
        store.resetInflight(run);
        run.status = 'processing';
        await store.saveRun(run, { force: true });
        startSort(run);
        return res.json({ ok: true, status: run.status, control: run.control });
      }
    }
    await store.saveRun(run, { force: true });
    res.json({ ok: true, status: run.status, control: run.control });
  });

  // --- Destination cleanup ----------------------------------------------
  app.delete('/api/runs/:id/items/:i', async (req, res) => {
    const run = await store.loadRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'run not found' });
    try {
      await cleanup.deleteItem(run, parseInt(req.params.i, 10));
      await store.saveRun(run, { force: true });
      res.json({ ok: true, counts: run.counts });
    } catch (err) {
      sendOpError(res, err);
    }
  });

  app.post('/api/runs/:id/items/:i/recategorize', async (req, res) => {
    const run = await store.loadRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'run not found' });
    try {
      await cleanup.recategorize(run, parseInt(req.params.i, 10), req.body.category);
      await store.saveRun(run, { force: true });
      const item = run.items[parseInt(req.params.i, 10)];
      res.json({ ok: true, item, counts: run.counts });
    } catch (err) {
      sendOpError(res, err);
    }
  });

  app.delete('/api/runs/:id/output', async (req, res) => {
    const run = await store.loadRun(req.params.id);
    if (!run) return res.status(404).json({ error: 'run not found' });
    try {
      await cleanup.deleteRunOutput(run);
      await store.saveRun(run, { force: true });
      res.json({ ok: true, counts: run.counts });
    } catch (err) {
      sendOpError(res, err);
    }
  });

  app.delete('/api/destination', async (req, res) => {
    const target = (req.body.path || '').trim();
    if (!target) return res.status(400).json({ error: 'path required' });
    try {
      const runs = await store.listRuns();
      await cleanup.wipeDestination(target, runs);
      res.json({ ok: true });
    } catch (err) {
      sendOpError(res, err);
    }
  });

  return app;
}

module.exports = { createApp };
