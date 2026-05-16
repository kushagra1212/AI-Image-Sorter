const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const store = require('../utils/run-store');

function cleanRuns() {
  fs.rmSync(store.RUNS_DIR, { recursive: true, force: true });
}
afterEach(cleanRuns);

test('createRun builds schema and writes file', async () => {
  const run = store.createRun({
    inputPath: '/in',
    outputPath: '/out',
    files: ['/in/a.png', '/in/b.mp4'],
  });
  await store.saveRun(run, { force: true });

  assert.match(run.runId, /^\d+$/);
  assert.strictEqual(run.status, 'processing');
  assert.strictEqual(run.phase, 'scanning');
  assert.strictEqual(run.totalFiles, 2);
  assert.strictEqual(run.items.length, 2);
  assert.deepStrictEqual(
    { i: run.items[0].i, name: run.items[0].name, status: run.items[0].status },
    { i: 0, name: 'a.png', status: 'pending' }
  );

  const file = path.join(store.RUNS_DIR, `${run.runId}.json`);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(onDisk.items.length, 2);
  assert.strictEqual(onDisk.passes.classify.total, 2);
});

test('force save is atomic and leaves no .tmp', async () => {
  const run = store.createRun({ inputPath: '/in', outputPath: '/out', files: ['/in/a.png'] });
  run.items[0].status = 'done';
  await store.saveRun(run, { force: true });

  const entries = fs.readdirSync(store.RUNS_DIR);
  assert.deepStrictEqual(entries, [`${run.runId}.json`]);
  const onDisk = JSON.parse(fs.readFileSync(path.join(store.RUNS_DIR, `${run.runId}.json`), 'utf8'));
  assert.strictEqual(onDisk.items[0].status, 'done');
});

test('debounced save coalesces; force flushes immediately', async () => {
  store._setDebounceMs(60);
  try {
    const run = store.createRun({ inputPath: '/in', outputPath: '/out', files: ['/in/a.png'] });
    const file = path.join(store.RUNS_DIR, `${run.runId}.json`);

    run.items[0].status = 'classifying';
    store.saveRun(run); // not forced -> scheduled
    assert.strictEqual(fs.existsSync(file), false);

    run.items[0].status = 'done';
    await store.saveRun(run, { force: true }); // flush now
    assert.strictEqual(
      JSON.parse(fs.readFileSync(file, 'utf8')).items[0].status,
      'done'
    );
  } finally {
    store._setDebounceMs(1000);
  }
});
