const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const store = require('../utils/run-store');
const { bootstrapResume } = require('../index');

afterEach(() => fs.rmSync(store.RUNS_DIR, { recursive: true, force: true }));

test('bootstrapResume auto-resumes newest interrupted run', async () => {
  const run = store.createRun({
    inputPath: '/in', outputPath: '/out',
    files: ['/in/a.png', '/in/b.png'],
  });
  run.items[0].status = 'done';
  run.items[1].status = 'classifying';
  await store.saveRun(run, { force: true });

  let resumedWith = null;
  await bootstrapResume({ startSort: async (r) => { resumedWith = r; } });

  assert.ok(resumedWith);
  assert.strictEqual(resumedWith.runId, run.runId);
  assert.strictEqual(resumedWith.status, 'interrupted');
  assert.strictEqual(resumedWith.items[1].status, 'pending'); // reset by recover
});

test('bootstrapResume no-op when nothing interrupted', async () => {
  let called = false;
  await bootstrapResume({ startSort: async () => { called = true; } });
  assert.strictEqual(called, false);
});
