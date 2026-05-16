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

test('listRuns newest-first, skips unparseable; loaders work', async () => {
  const r1 = store.createRun({ inputPath: '/in', outputPath: '/o1', files: ['/in/a.png'] });
  await store.saveRun(r1, { force: true });
  await new Promise((res) => setTimeout(res, 5));
  const r2 = store.createRun({ inputPath: '/in', outputPath: '/o2', files: ['/in/b.png'] });
  r2.status = 'completed';
  await store.saveRun(r2, { force: true });
  fs.writeFileSync(path.join(store.RUNS_DIR, 'garbage.json'), '{ not json');

  const list = await store.listRuns();
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list[0].runId, r2.runId); // newest first
  assert.strictEqual(list[0].outputPath, '/o2');
  assert.ok(!('items' in list[0])); // meta only

  const loaded = await store.loadRun(r1.runId);
  assert.strictEqual(loaded.items.length, 1);
  assert.strictEqual(await store.loadRun('nope'), null);

  const active = await store.getActiveRun();
  assert.strictEqual(active.runId, r1.runId); // r2 is completed

  const summary = await store.getStatusSummary();
  assert.deepStrictEqual(summary, { activeRunId: r1.runId, latestRunId: r2.runId });
});

test('recoverOnStartup marks processing run interrupted, resets in-flight items', async () => {
  const run = store.createRun({
    inputPath: '/in', outputPath: '/out',
    files: ['/in/a.png', '/in/b.png', '/in/c.png'],
  });
  run.items[0].status = 'done';
  run.items[1].status = 'classifying'; // in-flight -> reset
  run.items[2].status = 'moving';      // in-flight -> reset
  await store.saveRun(run, { force: true });

  const recovered = await store.recoverOnStartup();
  assert.strictEqual(recovered.runId, run.runId);
  assert.strictEqual(recovered.status, 'interrupted');
  assert.strictEqual(recovered.items[0].status, 'done');
  assert.strictEqual(recovered.items[1].status, 'pending');
  assert.strictEqual(recovered.items[2].status, 'pending');

  const onDisk = await store.loadRun(run.runId);
  assert.strictEqual(onDisk.status, 'interrupted');

  assert.strictEqual(await store.recoverOnStartup(), null); // nothing to recover now
});
