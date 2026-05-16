const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const store = require('../utils/run-store');
const { createSortRunner } = require('../sort-runner');

afterEach(() => fs.rmSync(store.RUNS_DIR, { recursive: true, force: true }));

function fakeDeps(overrides = {}) {
  return {
    findAllFiles: async () => ['/in/a.png', '/in/b.png', '/in/song.mp3'],
    classifyFile: (p) => (p.endsWith('.mp3') ? 'audio' : 'image'),
    downscaleImage: async () => ({ base64: 'x', mime: 'image/jpeg' }),
    categorizeImage: async (b, m) =>
      ({ label: 'app screenshot', promptTokens: 1000 }),
    canonicalizeCategories: async (cats) =>
      Object.fromEntries(cats.map((c) => [c, 'screenshot'])),
    copyFileToCategory: async (src, out, cat) => `${out}/${cat}/${src.split('/').pop()}`,
    runStore: store,
    ...overrides,
  };
}

test('fresh run: classify, merge, move; counts + items populated', async () => {
  const deps = fakeDeps();
  const run = store.createRun({ inputPath: '/in', outputPath: '/out', files: [] });
  const runner = createSortRunner(deps);
  await runner.runSort(run);

  assert.strictEqual(run.status, 'completed');
  assert.strictEqual(run.phase, 'done');
  assert.strictEqual(run.totalFiles, 3);
  assert.strictEqual(run.counts.classified, 2); // 2 images
  assert.strictEqual(run.counts.moved, 3);      // 3 files moved
  assert.strictEqual(run.counts.errors, 0);
  assert.strictEqual(run.passes.merge.status, 'done');

  const img = run.items.find((x) => x.name === 'a.png');
  assert.strictEqual(img.kind, 'image');
  assert.strictEqual(img.rawLabel, 'app screenshot');
  assert.strictEqual(img.canonicalLabel, 'screenshot');
  assert.strictEqual(img.status, 'done');
  assert.ok(img.dest.endsWith('/a.png'));

  const aud = run.items.find((x) => x.name === 'song.mp3');
  assert.strictEqual(aud.kind, 'audio');
  assert.strictEqual(aud.canonicalLabel, 'audio'); // fixed bucket
  assert.strictEqual(aud.status, 'done');
});

test('classify 400 -> error item, moved to uncategorized, counts.errors', async () => {
  const deps = fakeDeps({
    findAllFiles: async () => ['/in/big.png'],
    classifyFile: () => 'image',
    categorizeImage: async () => {
      const e = new Error('request (4164 tokens) exceeds...');
      e.status = 400;
      e.promptTokens = 4164;
      throw e;
    },
  });
  const run = store.createRun({ inputPath: '/in', outputPath: '/out', files: [] });
  await createSortRunner(deps).runSort(run);

  const it = run.items[0];
  assert.strictEqual(run.counts.errors, 1);
  assert.match(it.error, /4164 tokens/);
  assert.strictEqual(it.promptTokens, 4164);
  assert.strictEqual(it.canonicalLabel, 'uncategorized');
  assert.strictEqual(it.status, 'done'); // still moved
  assert.ok(it.dest.includes('uncategorized'));
  assert.strictEqual(run.status, 'completed');
});

test('canonicalize failure -> merge status error, identity labels', async () => {
  const deps = fakeDeps({
    findAllFiles: async () => ['/in/a.png'],
    classifyFile: () => 'image',
    categorizeImage: async () => ({ label: 'cat photo', promptTokens: 10 }),
    canonicalizeCategories: async () => {
      throw new Error('llm down');
    },
  });
  const run = store.createRun({ inputPath: '/in', outputPath: '/out', files: [] });
  await createSortRunner(deps).runSort(run);

  assert.strictEqual(run.passes.merge.status, 'error');
  assert.strictEqual(run.items[0].canonicalLabel, 'cat photo'); // identity fallback
  assert.strictEqual(run.status, 'completed');
});

test('resume: done/error items skipped, only remaining processed', async () => {
  let classifyCalls = 0;
  let moveCalls = [];
  const deps = fakeDeps({
    classifyFile: () => 'image',
    categorizeImage: async () => {
      classifyCalls++;
      return { label: 'photo', promptTokens: 5 };
    },
    canonicalizeCategories: async (c) => Object.fromEntries(c.map((x) => [x, x])),
    copyFileToCategory: async (src, out, cat) => {
      moveCalls.push(src);
      return `${out}/${cat}/x`;
    },
  });

  // Build a run as if interrupted: a.png done, b.png error(terminal), c.png pending.
  const run = store.createRun({
    inputPath: '/in', outputPath: '/out',
    files: ['/in/a.png', '/in/b.png', '/in/c.png'],
  });
  run.items[0].status = 'done';
  run.items[0].kind = 'image';
  run.items[1].status = 'error';
  run.items[1].kind = 'image';
  run.items[2].status = 'pending';

  await createSortRunner(deps).runSort(run);

  assert.strictEqual(classifyCalls, 1); // only c.png classified
  assert.deepStrictEqual(moveCalls, ['/in/c.png']); // only c.png moved
  assert.strictEqual(run.items[0].status, 'done');
  assert.strictEqual(run.items[1].status, 'error');
  assert.strictEqual(run.items[2].status, 'done');
  assert.strictEqual(run.status, 'completed');
});

test('resume re-copies done items whose destination file was deleted', async () => {
  const moveCalls = [];
  const deleted = new Set(['/out/screenshot/a.png']); // user wiped this copy
  const deps = fakeDeps({
    classifyFile: () => 'image',
    categorizeImage: async () => ({ label: 'app screenshot', promptTokens: 7 }),
    canonicalizeCategories: async (cats) =>
      Object.fromEntries(cats.map((c) => [c, 'screenshot'])),
    copyFileToCategory: async (src, out, cat) => {
      moveCalls.push(src);
      return `${out}/${cat}/${src.split('/').pop()}`;
    },
    destExists: async (p) => !deleted.has(p),
  });

  const run = store.createRun({
    inputPath: '/in', outputPath: '/out',
    files: ['/in/a.png', '/in/b.png'],
  });
  // Both moved in a prior run; user then deleted a.png from the destination.
  for (const it of run.items) {
    it.status = 'done';
    it.kind = 'image';
    it.rawLabel = 'app screenshot';
    it.canonicalLabel = 'screenshot';
  }
  run.items[0].dest = '/out/screenshot/a.png'; // gone
  run.items[1].dest = '/out/screenshot/b.png'; // still present

  await createSortRunner(deps).runSort(run);

  assert.strictEqual(run.status, 'completed');
  assert.deepStrictEqual(moveCalls, ['/in/a.png']); // only the missing one re-copied
  assert.strictEqual(run.items[0].status, 'done');
  assert.strictEqual(run.items[1].status, 'done');
  assert.strictEqual(run.counts.moved, 2);
  assert.deepStrictEqual(run.counts.byCategory, { screenshot: 2 });
});

test('resume recomputes counts from item state (no double-count, no re-copy of done)', async () => {
  const moveCalls = [];
  const deps = fakeDeps({
    classifyFile: () => 'image',
    categorizeImage: async () => ({ label: 'app screenshot', promptTokens: 7 }),
    canonicalizeCategories: async (cats) =>
      Object.fromEntries(cats.map((c) => [c, 'screenshot'])),
    copyFileToCategory: async (src, out, cat) => {
      moveCalls.push(src);
      return `${out}/${cat}/${src.split('/').pop()}`;
    },
  });

  const run = store.createRun({
    inputPath: '/in',
    outputPath: '/out',
    files: ['/in/a.png', '/in/b.png', '/in/c.png', '/in/d.png'],
  });
  // Interrupted state.
  run.items[0].status = 'done';
  run.items[0].kind = 'image';
  run.items[0].rawLabel = 'app screenshot';
  run.items[0].canonicalLabel = 'screenshot';
  run.items[1].status = 'error';
  run.items[1].kind = 'image';
  run.items[1].error = 'boom';
  run.items[2].status = 'classified';
  run.items[2].kind = 'image';
  run.items[2].rawLabel = 'photo';
  run.items[3].status = 'pending';
  // Stale, inflated persisted counts that must be discarded on resume.
  run.counts = { classified: 99, moved: 99, errors: 99, byCategory: { junk: 99 } };

  await createSortRunner(deps).runSort(run);

  assert.strictEqual(run.status, 'completed');
  assert.strictEqual(run.counts.classified, 3); // a(done) + c(classified) + d(new)
  assert.strictEqual(run.counts.errors, 1); // b only
  assert.strictEqual(run.counts.moved, 3); // a(already) + c + d
  assert.deepStrictEqual(run.counts.byCategory, { screenshot: 3 });
  // The already-done file is NOT re-copied; the errored file is skipped.
  assert.ok(!moveCalls.includes('/in/a.png'));
  assert.ok(!moveCalls.includes('/in/b.png'));
  assert.deepStrictEqual(moveCalls.sort(), ['/in/c.png', '/in/d.png']);
  assert.strictEqual(run.items[0].status, 'done');
  assert.strictEqual(run.items[1].status, 'error');
});
