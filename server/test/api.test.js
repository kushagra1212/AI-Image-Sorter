const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const store = require('../utils/run-store');
const { createApp } = require('../app');

afterEach(() => fs.rmSync(store.RUNS_DIR, { recursive: true, force: true }));

async function withServer(fn) {
  const app = createApp({ startSort: async () => {} }); // no-op runner
  const srv = app.listen(0);
  await new Promise((r) => srv.once('listening', r));
  const base = `http://localhost:${srv.address().port}`;
  try {
    await fn(base);
  } finally {
    srv.close();
  }
}

test('start-sort returns runId; second call 409; runs/status endpoints', async () => {
  await withServer(async (base) => {
    let res = await fetch(`${base}/api/start-sort`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputPath: ' /in ', outputPath: '/out' }),
    });
    assert.strictEqual(res.status, 202);
    const { runId } = await res.json();
    assert.match(runId, /^\d+$/);

    res = await fetch(`${base}/api/start-sort`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputPath: '/in', outputPath: '/out' }),
    });
    assert.strictEqual(res.status, 409);

    res = await fetch(`${base}/api/start-sort`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputPath: '', outputPath: '' }),
    });
    assert.strictEqual(res.status, 400);

    const runs = await (await fetch(`${base}/api/runs`)).json();
    assert.strictEqual(runs[0].runId, runId);
    assert.strictEqual(runs[0].inputPath, '/in'); // trimmed

    const full = await (await fetch(`${base}/api/runs/${runId}`)).json();
    assert.ok(Array.isArray(full.items));

    const tail = await (
      await fetch(`${base}/api/runs/${runId}/items?since=0&limit=10`)
    ).json();
    assert.ok(Array.isArray(tail.items));
    assert.strictEqual(tail.status, 'processing');

    const status = await (await fetch(`${base}/api/status`)).json();
    assert.strictEqual(status.activeRunId, runId);
    assert.strictEqual(status.latestRunId, runId);

    assert.strictEqual((await fetch(`${base}/api/runs/nope`)).status, 404);
  });
});
