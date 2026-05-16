# Dashboard Telemetry + Durable Resumable Run State — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the AI Image Sorter a per-image telemetry dashboard backed by disk-durable, resumable, multi-run state, and fix the 400 token-overflow bug by downscaling images.

**Architecture:** One JSON file per run under `server/data/runs/<runId>.json`, written atomically (tmp→rename) on a debounce. Sort orchestration is extracted into an injectable `sort-runner` module operating on a run object. Express routes are extracted into `server/app.js`; `server/index.js` becomes a bootstrap that listens and auto-resumes interrupted runs. The React client polls an incremental `?since=` tail and renders a windowed log.

**Tech Stack:** Node 25 (built-in `node:test`, global `fetch`), Express 5, axios, `sharp` (new), React + Tailwind (existing CRA).

**Spec:** `docs/superpowers/specs/2026-05-16-dashboard-telemetry-persistence-design.md`

**Conventions for every task:** TDD (failing test first), exact paths, complete code, run commands with expected output, commit at the end. Server tests live in `server/test/*.test.js` (the repo's top-level `test/` directory holds user image fixtures and must not be used for code).

**Canonical interfaces (referenced across tasks):**

- `run-store.js` exports: `createRun({inputPath,outputPath,files})→run`, `saveRun(run,{force=false})→Promise`, `listRuns()→Promise<meta[]>`, `loadRun(runId)→Promise<run|null>`, `getActiveRun()→Promise<run|null>`, `getStatusSummary()→Promise<{activeRunId,latestRunId}>`, `recoverOnStartup()→Promise<run|null>`, `_setDebounceMs(ms)`, `RUNS_DIR`.
- `sort-runner.js` exports: `createSortRunner(deps)→{ runSort(run)→Promise }` where `deps = {findAllFiles, classifyFile, copyFileToCategory, downscaleImage, categorizeImage, canonicalizeCategories, runStore}`.
- `llama-api.js` adds: `downscaleImage(filePath,{sharpLib?})→Promise<{base64,mime}>`; `categorizeImage(base64,mime,{client?})→Promise<{label,promptTokens}>` (throws `Error` with `.promptTokens`, `.status` on failure).
- `file-utils.js` change: `copyFileToCategory(...)` returns the final target path string.
- Item status enum: `pending|classifying|classified|moving|done|error`. Kind enum (from existing `classifyFile`): `image|videos|audio|documents|archives|others`.

---

### Task 1: Project setup — gitignore, sharp, test runner, smoke test

**Files:**
- Create: `.gitignore`
- Modify: `package.json`
- Create: `server/test/smoke.test.js`

- [ ] **Step 1: Write the failing test**

`server/test/smoke.test.js`:

```js
const { test } = require('node:test');
const assert = require('node:assert');

test('node:test runner works', () => {
  assert.strictEqual(1 + 1, 2);
});

test('sharp is installed', () => {
  const sharp = require('sharp');
  assert.strictEqual(typeof sharp, 'function');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `npm` errors with `Missing script: "test"` (or, once the script exists, the `sharp` test fails with `Cannot find module 'sharp'`).

- [ ] **Step 3: Add gitignore, sharp dependency, and test script**

`.gitignore`:

```
node_modules/
.DS_Store
server/data/
client/build/
```

In `package.json`, add `sharp` to `dependencies` and a `test` script:

```jsonc
  "scripts": {
    "test": "node --test server/test/"
  },
  "dependencies": {
    "axios": "^1.16.1",
    "cors": "^2.8.6",
    "express": "^5.2.1",
    "sharp": "^0.34.4"
  }
```

Then install:

```bash
npm install sharp
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS — `# pass 2`, `# fail 0`.

- [ ] **Step 5: Commit**

```bash
git add .gitignore package.json package-lock.json server/test/smoke.test.js
git commit -m "chore: add sharp, node:test runner, gitignore"
```

---

### Task 2: run-store — createRun + schema

**Files:**
- Create: `server/utils/run-store.js`
- Create: `server/test/run-store.test.js`

- [ ] **Step 1: Write the failing test**

`server/test/run-store.test.js`:

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `Cannot find module '../utils/run-store'`.

- [ ] **Step 3: Write minimal implementation**

`server/utils/run-store.js`:

```js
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/utils/run-store.js server/test/run-store.test.js
git commit -m "feat: run-store createRun + schema"
```

---

### Task 3: run-store — atomic save, no tmp leftover

**Files:**
- Modify: `server/utils/run-store.js`
- Modify: `server/test/run-store.test.js`

- [ ] **Step 1: Write the failing test**

Append to `server/test/run-store.test.js`:

```js
test('force save is atomic and leaves no .tmp', async () => {
  const run = store.createRun({ inputPath: '/in', outputPath: '/out', files: ['/in/a.png'] });
  run.items[0].status = 'done';
  await store.saveRun(run, { force: true });

  const entries = fs.readdirSync(store.RUNS_DIR);
  assert.deepStrictEqual(entries, [`${run.runId}.json`]);
  const onDisk = JSON.parse(fs.readFileSync(path.join(store.RUNS_DIR, `${run.runId}.json`), 'utf8'));
  assert.strictEqual(onDisk.items[0].status, 'done');
});
```

- [ ] **Step 2: Run test to verify it fails or passes**

Run: `npm test`
Expected: PASS already (Task 2 implementation flushes atomically and removes the tmp via `rename`). If a `.tmp` is observed, fix `flushNow` to `rename` (not copy) so no tmp remains. This task locks the behavior with a test.

- [ ] **Step 3: No implementation change needed**

The Task 2 `flushNow` already does tmp→`rename`. Keep as is.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/test/run-store.test.js
git commit -m "test: lock atomic run-store write"
```

---

### Task 4: run-store — debounced save with forced flush

**Files:**
- Modify: `server/utils/run-store.js`
- Modify: `server/test/run-store.test.js`

- [ ] **Step 1: Write the failing test**

Append to `server/test/run-store.test.js`:

```js
test('debounced save coalesces; force flushes immediately', async () => {
  store._setDebounceMs(60);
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
  store._setDebounceMs(1000);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `store._setDebounceMs is not a function`, and the non-forced `saveRun` currently writes immediately so `fs.existsSync(file)` is `true`.

- [ ] **Step 3: Implement debounce**

Replace `saveRun` and exports in `server/utils/run-store.js`:

```js
let DEBOUNCE_MS = 1000;
const timers = new Map(); // runId -> { timer, dirty, flushing }

function _setDebounceMs(ms) {
  DEBOUNCE_MS = ms;
}

async function saveRun(run, { force = false } = {}) {
  const id = run.runId;
  let state = timers.get(id);
  if (!state) {
    state = { timer: null, dirty: false };
    timers.set(id, state);
  }
  if (force) {
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    state.dirty = false;
    await flushNow(run);
    return;
  }
  state.dirty = true;
  if (state.timer) return;
  state.timer = setTimeout(async () => {
    state.timer = null;
    if (state.dirty) {
      state.dirty = false;
      try {
        await flushNow(run);
      } catch (e) {
        console.error('saveRun flush failed (will retry on next save):', e.message);
      }
    }
  }, DEBOUNCE_MS);
  if (state.timer.unref) state.timer.unref();
}

module.exports = {
  RUNS_DIR,
  createRun,
  saveRun,
  flushNow,
  _setDebounceMs,
  _nowISO: nowISO,
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/utils/run-store.js server/test/run-store.test.js
git commit -m "feat: debounced run-store save with forced flush"
```

---

### Task 5: run-store — listRuns, loadRun, getActiveRun, getStatusSummary

**Files:**
- Modify: `server/utils/run-store.js`
- Modify: `server/test/run-store.test.js`

- [ ] **Step 1: Write the failing test**

Append to `server/test/run-store.test.js`:

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `store.listRuns is not a function`.

- [ ] **Step 3: Implement loaders**

Add to `server/utils/run-store.js` (before `module.exports`) and extend the exports:

```js
async function _readAll() {
  let names;
  try {
    names = await fs.readdir(RUNS_DIR);
  } catch {
    return [];
  }
  const runs = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue; // ignore .tmp and others
    try {
      const raw = await fs.readFile(path.join(RUNS_DIR, n), 'utf8');
      runs.push(JSON.parse(raw));
    } catch {
      console.error(`run-store: skipping unparseable ${n}`);
    }
  }
  runs.sort((a, b) => Number(b.runId) - Number(a.runId)); // newest first
  return runs;
}

async function listRuns() {
  const runs = await _readAll();
  return runs.map((r) => ({
    runId: r.runId,
    status: r.status,
    phase: r.phase,
    inputPath: r.inputPath,
    outputPath: r.outputPath,
    counts: r.counts,
    totalFiles: r.totalFiles,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
  }));
}

async function loadRun(runId) {
  try {
    const raw = await fs.readFile(path.join(RUNS_DIR, `${runId}.json`), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function getActiveRun() {
  const runs = await _readAll();
  return runs.find((r) => r.status === 'processing') || null;
}

async function getStatusSummary() {
  const runs = await _readAll();
  const active = runs.find((r) => r.status === 'processing');
  return {
    activeRunId: active ? active.runId : null,
    latestRunId: runs.length ? runs[0].runId : null,
  };
}
```

Extend `module.exports` to also export `listRuns, loadRun, getActiveRun, getStatusSummary`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/utils/run-store.js server/test/run-store.test.js
git commit -m "feat: run-store list/load/active/summary"
```

---

### Task 6: run-store — recoverOnStartup

**Files:**
- Modify: `server/utils/run-store.js`
- Modify: `server/test/run-store.test.js`

- [ ] **Step 1: Write the failing test**

Append to `server/test/run-store.test.js`:

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `store.recoverOnStartup is not a function`.

- [ ] **Step 3: Implement recoverOnStartup**

Add to `server/utils/run-store.js` and export it:

```js
async function recoverOnStartup() {
  const runs = await _readAll();
  let recovered = null;
  for (const r of runs) {
    if (r.status !== 'processing') continue;
    r.status = 'interrupted';
    for (const it of r.items) {
      if (it.status === 'classifying' || it.status === 'moving') {
        it.status = 'pending';
      }
    }
    await flushNow(r);
    // Only the newest interrupted run is returned for auto-resume.
    if (!recovered) recovered = r;
  }
  return recovered;
}
```

(`_readAll` is newest-first, so the first `processing` run found is the newest.)

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/utils/run-store.js server/test/run-store.test.js
git commit -m "feat: run-store recoverOnStartup"
```

---

### Task 7: llama-api — downscaleImage

**Files:**
- Modify: `server/utils/llama-api.js`
- Create: `server/test/llama-api.test.js`

- [ ] **Step 1: Write the failing test**

`server/test/llama-api.test.js`:

```js
const { test } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { downscaleImage } = require('../utils/llama-api');

test('downscaleImage shrinks to <=768px jpeg base64', async () => {
  const tmp = path.join(os.tmpdir(), `ds-${Date.now()}.png`);
  await sharp({
    create: { width: 2000, height: 1500, channels: 3, background: '#3366cc' },
  }).png().toFile(tmp);

  const { base64, mime } = await downscaleImage(tmp);
  assert.strictEqual(mime, 'image/jpeg');
  assert.ok(base64.length > 0);

  const buf = Buffer.from(base64, 'base64');
  const meta = await sharp(buf).metadata();
  assert.strictEqual(meta.format, 'jpeg');
  assert.ok(meta.width <= 768 && meta.height <= 768, `got ${meta.width}x${meta.height}`);

  fs.unlinkSync(tmp);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `downscaleImage is not a function`.

- [ ] **Step 3: Implement downscaleImage**

In `server/utils/llama-api.js`, add at top after the axios require:

```js
const sharpLibDefault = require('sharp');
const MAX_DIM = 768;
const JPEG_Q = 80;

async function downscaleImage(filePath, { sharpLib = sharpLibDefault } = {}) {
  const buf = await sharpLib(filePath)
    .rotate()
    .resize({ width: MAX_DIM, height: MAX_DIM, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: JPEG_Q })
    .toBuffer();
  return { base64: buf.toString('base64'), mime: 'image/jpeg' };
}
```

Add `downscaleImage` to `module.exports`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/utils/llama-api.js server/test/llama-api.test.js
git commit -m "feat: downscale images before classification"
```

---

### Task 8: llama-api — categorizeImage object return + token capture + injectable client

**Files:**
- Modify: `server/utils/llama-api.js`
- Modify: `server/test/llama-api.test.js`

- [ ] **Step 1: Write the failing test**

Append to `server/test/llama-api.test.js`:

```js
const { categorizeImage } = require('../utils/llama-api');

test('categorizeImage returns {label, promptTokens} on success', async () => {
  const client = {
    post: async () => ({
      data: { choices: [{ message: { content: '  Screenshot ' } }], usage: { prompt_tokens: 1200 } },
    }),
  };
  const out = await categorizeImage('Zm9v', 'image/jpeg', { client });
  assert.deepStrictEqual(out, { label: 'Screenshot', promptTokens: 1200 });
});

test('categorizeImage throws with promptTokens on 400 overflow', async () => {
  const client = {
    post: async () => {
      const err = new Error('Request failed with status code 400');
      err.response = {
        status: 400,
        data: { error: { message: 'request (4164 tokens) exceeds...', n_prompt_tokens: 4164 } },
      };
      throw err;
    },
  };
  await assert.rejects(
    () => categorizeImage('Zm9v', 'image/jpeg', { client }),
    (e) => {
      assert.strictEqual(e.status, 400);
      assert.strictEqual(e.promptTokens, 4164);
      assert.match(e.message, /4164 tokens/);
      return true;
    }
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — current `categorizeImage` returns a string and ignores the injected `client`.

- [ ] **Step 3: Rewrite categorizeImage**

Replace the existing `categorizeImage` body in `server/utils/llama-api.js`:

```js
async function categorizeImage(base64Image, mime = 'image/jpeg', { client = axios } = {}) {
  try {
    const response = await client.post(
      `${LLAMA_SERVER_URL}/v1/chat/completions`,
      {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: CATEGORY_PROMPT },
              { type: 'image_url', image_url: { url: `data:${mime};base64,${base64Image}` } },
            ],
          },
        ],
        temperature: 0,
        max_tokens: 20,
      },
      { timeout: 120000 }
    );
    const content = response.data?.choices?.[0]?.message?.content;
    return {
      label: (content || '').trim(),
      promptTokens: response.data?.usage?.prompt_tokens ?? null,
    };
  } catch (err) {
    const data = err.response?.data?.error;
    const e = new Error(data?.message || err.message);
    e.status = err.response?.status ?? null;
    e.promptTokens = data?.n_prompt_tokens ?? null;
    throw e;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/utils/llama-api.js server/test/llama-api.test.js
git commit -m "feat: categorizeImage returns label+tokens, surfaces 400 reason"
```

---

### Task 9: file-utils — copyFileToCategory returns target path

**Files:**
- Modify: `server/utils/file-utils.js:78-83`
- Create: `server/test/file-utils.test.js`

- [ ] **Step 1: Write the failing test**

`server/test/file-utils.test.js`:

```js
const { test } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { copyFileToCategory } = require('../utils/file-utils');

test('copyFileToCategory returns the final target path', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-'));
  const src = path.join(base, 'a.txt');
  fs.writeFileSync(src, 'hi');
  const out = path.join(base, 'out');

  const dest = await copyFileToCategory(src, out, 'My Notes');
  assert.strictEqual(dest, path.join(out, 'my_notes', 'a.txt'));
  assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'hi');

  fs.rmSync(base, { recursive: true, force: true });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `copyFileToCategory` currently returns `undefined`.

- [ ] **Step 3: Return the target path**

In `server/utils/file-utils.js`, change `copyFileToCategory`:

```js
async function copyFileToCategory(filePath, outputPath, category) {
  const targetDir = path.join(outputPath, sanitizeCategory(category));
  await fs.mkdir(targetDir, { recursive: true });
  const targetPath = await uniqueTargetPath(targetDir, path.basename(filePath));
  await fs.copyFile(filePath, targetPath);
  return targetPath;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/utils/file-utils.js server/test/file-utils.test.js
git commit -m "feat: copyFileToCategory returns destination path"
```

---

### Task 10: sort-runner — fresh run happy path

**Files:**
- Create: `server/sort-runner.js`
- Create: `server/test/sort-runner.test.js`

- [ ] **Step 1: Write the failing test**

`server/test/sort-runner.test.js`:

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `Cannot find module '../sort-runner'`.

- [ ] **Step 3: Implement sort-runner**

`server/sort-runner.js`:

```js
function createSortRunner(deps) {
  const {
    findAllFiles,
    classifyFile,
    copyFileToCategory,
    downscaleImage,
    categorizeImage,
    canonicalizeCategories,
    runStore,
  } = deps;

  async function runSort(run) {
    try {
      // --- scanning: (re)hydrate file list if this run has no items yet ---
      if (run.items.length === 0) {
        const files = await findAllFiles(run.inputPath);
        const rebuilt = runStore.createRun({
          inputPath: run.inputPath,
          outputPath: run.outputPath,
          files,
        });
        run.items = rebuilt.items;
        run.totalFiles = rebuilt.totalFiles;
        run.passes.classify.total = files.length;
        run.passes.move.total = files.length;
      }

      run.status = 'processing';

      // --- pass 1: classify ---
      run.phase = 'classifying';
      await runStore.saveRun(run, { force: true });
      for (const item of run.items) {
        if (item.status === 'done' || item.status === 'error') continue;
        if (item.status === 'classified') continue; // already classified, awaiting move
        item.kind = classifyFile(item.path);
        item.startedAt = item.startedAt || runStore._nowISO();
        if (item.kind === 'image') {
          item.status = 'classifying';
          try {
            const { base64, mime } = await downscaleImage(item.path);
            const { label, promptTokens } = await categorizeImage(base64, mime);
            item.rawLabel = label || 'uncategorized';
            item.promptTokens = promptTokens;
            item.status = 'classified';
            run.counts.classified++;
          } catch (err) {
            item.error = err.message;
            item.promptTokens = err.promptTokens ?? null;
            item.rawLabel = 'uncategorized';
            item.status = 'classified'; // still gets moved to uncategorized
            run.counts.errors++;
          }
        } else {
          // non-image: fixed bucket, no model call
          item.rawLabel = item.kind;
          item.status = 'classified';
        }
        run.passes.classify.done = run.items.filter(
          (x) => x.status === 'classified' || x.status === 'done' || x.status === 'error'
        ).length;
        await runStore.saveRun(run);
      }

      // --- pass 2: merge (images only) ---
      run.phase = 'merging';
      await runStore.saveRun(run, { force: true });
      const imageLabels = run.items
        .filter((x) => x.kind === 'image' && x.rawLabel)
        .map((x) => x.rawLabel);
      if (imageLabels.length) {
        try {
          run.categoryMap = await canonicalizeCategories(imageLabels);
          run.passes.merge.status = 'done';
        } catch (err) {
          run.categoryMap = {};
          run.passes.merge.status = 'error';
        }
      } else {
        run.passes.merge.status = 'skipped';
      }
      for (const item of run.items) {
        if (item.kind === 'image') {
          item.canonicalLabel =
            run.categoryMap[item.rawLabel] || item.rawLabel || 'uncategorized';
        } else {
          item.canonicalLabel = item.rawLabel; // fixed bucket
        }
      }
      await runStore.saveRun(run, { force: true });

      // --- pass 3: move ---
      run.phase = 'moving';
      await runStore.saveRun(run, { force: true });
      for (const item of run.items) {
        if (item.status === 'done') continue;
        item.status = 'moving';
        try {
          item.dest = await copyFileToCategory(
            item.path,
            run.outputPath,
            item.canonicalLabel
          );
        } catch (err) {
          item.dest = await copyFileToCategory(item.path, run.outputPath, 'others');
          item.error = item.error || err.message;
        }
        item.status = 'done';
        item.finishedAt = runStore._nowISO();
        run.counts.moved++;
        run.counts.byCategory[item.canonicalLabel] =
          (run.counts.byCategory[item.canonicalLabel] || 0) + 1;
        run.passes.move.done = run.counts.moved;
        await runStore.saveRun(run);
      }

      run.phase = 'done';
      run.status = 'completed';
      run.finishedAt = runStore._nowISO();
      await runStore.saveRun(run, { force: true });
    } catch (err) {
      run.status = 'error';
      run.error = err.message || 'Sorting failed';
      await runStore.saveRun(run, { force: true });
      console.error('Sorting error:', err);
    }
  }

  return { runSort };
}

module.exports = { createSortRunner };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/sort-runner.js server/test/sort-runner.test.js
git commit -m "feat: extract sort-runner with run-object orchestration"
```

---

### Task 11: sort-runner — classify error → uncategorized; canonicalize fallback

**Files:**
- Modify: `server/test/sort-runner.test.js`

- [ ] **Step 1: Write the failing test**

Append to `server/test/sort-runner.test.js`:

```js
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
```

- [ ] **Step 2: Run test to verify it fails or passes**

Run: `npm test`
Expected: PASS (Task 10 implementation already handles both paths). If either assertion fails, fix the corresponding branch in `sort-runner.js` (classify `catch` sets `rawLabel='uncategorized'`; canonicalize `catch` sets `passes.merge.status='error'` and empty `categoryMap` so the identity fallback applies).

- [ ] **Step 3: No new implementation if green**

If Step 2 is green, no change. Otherwise apply the fixes described above.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/test/sort-runner.test.js server/sort-runner.js
git commit -m "test: sort-runner error + canonicalize-fallback paths"
```

---

### Task 12: sort-runner — resume skips done/error items

**Files:**
- Modify: `server/test/sort-runner.test.js`

- [ ] **Step 1: Write the failing test**

Append to `server/test/sort-runner.test.js`:

```js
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
```

- [ ] **Step 2: Run test to verify it fails or passes**

Run: `npm test`
Expected: Likely PASS — Task 10's classify loop skips `done`/`error`/`classified`, and the move loop skips `done`. But the move loop currently does **not** skip `error` items. Fix required (Step 3).

- [ ] **Step 3: Skip terminal error items in the move loop**

In `server/sort-runner.js`, change the move-loop guard:

```js
      for (const item of run.items) {
        if (item.status === 'done' || item.status === 'error') continue;
        item.status = 'moving';
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/sort-runner.js server/test/sort-runner.test.js
git commit -m "feat: sort-runner resume skips terminal items"
```

---

### Task 13: server/app.js — extracted Express app + routes

**Files:**
- Create: `server/app.js`
- Create: `server/test/api.test.js`

- [ ] **Step 1: Write the failing test**

`server/test/api.test.js`:

```js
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

    // run is 'processing' -> 409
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `Cannot find module '../app'`.

- [ ] **Step 3: Implement server/app.js**

`server/app.js`:

```js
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
    // items are populated by the runner's scanning phase
    const run = store.createRun({ inputPath, outputPath, files: [] });
    await store.saveRun(run, { force: true });
    deps.startSort(run); // fire and forget
    res.status(202).json({ runId: run.runId });
  });

  return app;
}

module.exports = { createApp };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/app.js server/test/api.test.js
git commit -m "feat: extract Express app with run + telemetry endpoints"
```

---

### Task 14: server/index.js — bootstrap, wiring, startup auto-resume

**Files:**
- Modify: `server/index.js` (full rewrite)
- Create: `server/test/bootstrap.test.js`

- [ ] **Step 1: Write the failing test**

`server/test/bootstrap.test.js`:

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — current `server/index.js` does not export `bootstrapResume`.

- [ ] **Step 3: Rewrite server/index.js**

Replace the entire contents of `server/index.js`:

```js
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS (full suite green).

- [ ] **Step 5: Commit**

```bash
git add server/index.js server/test/bootstrap.test.js
git commit -m "feat: bootstrap wiring + startup auto-resume"
```

---

### Task 15: client/src/api.js — new endpoints

**Files:**
- Modify: `client/src/api.js`

- [ ] **Step 1: Update api client**

Replace `client/src/api.js`:

```js
import axios from 'axios';
const API_BASE = 'http://localhost:3001/api';
export const api = {
  getHealth: () => axios.get(`${API_BASE}/health`),
  getStatus: () => axios.get(`${API_BASE}/status`),
  getRuns: () => axios.get(`${API_BASE}/runs`),
  getRun: (id) => axios.get(`${API_BASE}/runs/${id}`),
  getRunItems: (id, since = 0, limit = 500) =>
    axios.get(`${API_BASE}/runs/${id}/items`, { params: { since, limit } }),
  startSort: (data) => axios.post(`${API_BASE}/start-sort`, data),
};
```

- [ ] **Step 2: Verify build compiles**

Run: `cd client && npx --yes eslint src/api.js || true`
Expected: no syntax errors (file is trivial).

- [ ] **Step 3: Commit**

```bash
git add client/src/api.js
git commit -m "feat: client api endpoints for runs/telemetry"
```

---

### Task 16: client/src/hooks/useRunPolling.js

**Files:**
- Create: `client/src/hooks/useRunPolling.js`

- [ ] **Step 1: Implement the hook**

`client/src/hooks/useRunPolling.js`:

```js
import { useState, useEffect, useRef } from 'react';
import { api } from '../api';

const TERMINAL = ['completed', 'error', 'interrupted'];

// Loads a full snapshot once, then polls the incremental ?since= tail
// every second, appending new item rows until the run is terminal.
export function useRunPolling(runId) {
  const [run, setRun] = useState(null);
  const cursor = useRef(0);

  useEffect(() => {
    if (!runId) {
      setRun(null);
      return;
    }
    let alive = true;
    let timer;

    async function snapshot() {
      const { data } = await api.getRun(runId);
      if (!alive) return;
      cursor.current = data.items.length;
      setRun(data);
      if (!TERMINAL.includes(data.status)) timer = setTimeout(poll, 1000);
    }

    async function poll() {
      try {
        const { data } = await api.getRunItems(runId, cursor.current, 500);
        if (!alive) return;
        cursor.current += data.items.length;
        setRun((prev) => ({
          ...prev,
          status: data.status,
          phase: data.phase,
          counts: data.counts,
          passes: data.passes,
          categoryMap: data.categoryMap,
          error: data.error,
          items: prev ? [...prev.items, ...data.items] : data.items,
        }));
        if (!TERMINAL.includes(data.status)) timer = setTimeout(poll, 1000);
      } catch (e) {
        timer = setTimeout(poll, 2000); // transient: back off, keep trying
      }
    }

    snapshot();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [runId]);

  return run;
}
```

- [ ] **Step 2: Commit**

```bash
git add client/src/hooks/useRunPolling.js
git commit -m "feat: useRunPolling hook (snapshot + incremental tail)"
```

---

### Task 17: client components — ServerStatus, ProgressBar, PassOverview

**Files:**
- Create: `client/src/components/ServerStatus.js`
- Create: `client/src/components/ProgressBar.js`
- Create: `client/src/components/PassOverview.js`

- [ ] **Step 1: Implement ServerStatus**

`client/src/components/ServerStatus.js`:

```js
import React, { useEffect, useState } from 'react';
import { api } from '../api';

export default function ServerStatus() {
  const [health, setHealth] = useState('checking...');
  useEffect(() => {
    api
      .getHealth()
      .then((r) => setHealth(r.data.status === 'online' ? 'Healthy' : 'Unhealthy'))
      .catch(() => setHealth('Offline'));
  }, []);
  const color =
    health === 'Healthy' ? 'green' : health === 'Unhealthy' ? 'yellow' : 'red';
  return (
    <div className="bg-white p-4 rounded-2xl shadow-sm border border-slate-200 flex items-center justify-between">
      <span className="text-sm font-medium text-slate-600">Llama Server Status:</span>
      <div className="flex items-center gap-2">
        <div className={`h-2 w-2 rounded-full bg-${color}-500`} />
        <span className={`text-sm font-bold text-${color}-600`}>{health}</span>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Implement ProgressBar**

`client/src/components/ProgressBar.js`:

```js
import React from 'react';

export default function ProgressBar({ run }) {
  const total = run.totalFiles || run.items.length || 1;
  const pct = Math.round((run.counts.moved / total) * 100);
  return (
    <div>
      <div className="flex justify-between items-end mb-2">
        <span className="text-sm font-medium text-slate-600">
          Phase: {run.phase}
        </span>
        <span className="text-sm font-bold text-blue-600">{pct}%</span>
      </div>
      <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden">
        <div
          className="bg-blue-600 h-full rounded-full transition-all duration-300 ease-out"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Implement PassOverview**

`client/src/components/PassOverview.js`:

```js
import React from 'react';

function Stat({ label, value }) {
  return (
    <div className="bg-slate-50 rounded-xl px-3 py-2 text-center">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-sm font-bold text-slate-800">{value}</div>
    </div>
  );
}

export default function PassOverview({ run }) {
  const c = run.counts;
  const p = run.passes;
  return (
    <div className="grid grid-cols-3 gap-2">
      <Stat label="Classify" value={`${p.classify.done}/${p.classify.total}`} />
      <Stat label="Merge" value={p.merge.status} />
      <Stat label="Move" value={`${p.move.done}/${p.move.total}`} />
      <Stat label="Errors" value={c.errors} />
      <Stat label="Categories" value={Object.keys(c.byCategory).length} />
      <Stat label="Status" value={run.status} />
    </div>
  );
}
```

- [ ] **Step 4: Commit**

```bash
git add client/src/components/ServerStatus.js client/src/components/ProgressBar.js client/src/components/PassOverview.js
git commit -m "feat: ServerStatus, ProgressBar, PassOverview components"
```

---

### Task 18: client components — RunControls (form + run picker)

**Files:**
- Create: `client/src/components/RunControls.js`

- [ ] **Step 1: Implement RunControls**

`client/src/components/RunControls.js`:

```js
import React, { useState } from 'react';
import { api } from '../api';

export default function RunControls({ runs, activeRunId, onStarted, onPick }) {
  const [inputPath, setInputPath] = useState('');
  const [outputPath, setOutputPath] = useState('');
  const [error, setError] = useState('');
  const busy = !!activeRunId;

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    try {
      const { data } = await api.startSort({
        inputPath: inputPath.trim(),
        outputPath: outputPath.trim(),
      });
      onStarted(data.runId);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to start sorting');
    }
  };

  return (
    <div className="bg-white p-8 rounded-3xl shadow-xl border border-slate-100 space-y-6">
      <form onSubmit={submit} className="space-y-4">
        <div className="space-y-2">
          <label className="text-sm font-semibold text-slate-700 ml-1">Input Folder Path</label>
          <input
            type="text"
            className="w-full p-3 rounded-xl border border-slate-200 bg-slate-50 outline-none focus:ring-2 focus:ring-blue-500"
            value={inputPath}
            onChange={(e) => setInputPath(e.target.value)}
            required
            disabled={busy}
          />
        </div>
        <div className="space-y-2">
          <label className="text-sm font-semibold text-slate-700 ml-1">Output Folder Path</label>
          <input
            type="text"
            className="w-full p-3 rounded-xl border border-slate-200 bg-slate-50 outline-none focus:ring-2 focus:ring-blue-500"
            value={outputPath}
            onChange={(e) => setOutputPath(e.target.value)}
            required
            disabled={busy}
          />
        </div>
        <button
          type="submit"
          disabled={busy}
          className={`w-full p-4 rounded-xl font-bold text-white transition-all ${
            busy ? 'bg-slate-400 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-700'
          }`}
        >
          {busy ? 'Sorting Images...' : 'Start Sorting'}
        </button>
      </form>

      {error && (
        <div className="p-3 rounded-xl text-center text-sm bg-red-50 text-red-600 border border-red-100">
          {error}
        </div>
      )}

      {runs.length > 0 && (
        <div className="space-y-1">
          <label className="text-xs font-semibold text-slate-500 ml-1">Browse run</label>
          <select
            className="w-full p-2 rounded-lg border border-slate-200 bg-slate-50 text-sm"
            value={activeRunId || ''}
            onChange={(e) => onPick(e.target.value)}
          >
            {runs.map((r) => (
              <option key={r.runId} value={r.runId}>
                {new Date(Number(r.runId)).toLocaleString()} — {r.status} —{' '}
                {r.counts?.moved ?? 0}/{r.totalFiles}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add client/src/components/RunControls.js
git commit -m "feat: RunControls form + run picker"
```

---

### Task 19: client components — ItemLog (windowed + filter)

**Files:**
- Create: `client/src/components/ItemLog.js`

- [ ] **Step 1: Implement ItemLog**

`client/src/components/ItemLog.js`:

```js
import React, { useState } from 'react';

const WINDOW = 300;

export default function ItemLog({ run }) {
  const [errorsOnly, setErrorsOnly] = useState(false);
  let items = run.items;
  if (errorsOnly) items = items.filter((x) => x.status === 'error' || x.error);
  const shown = items.slice(-WINDOW);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <button
          onClick={() => setErrorsOnly((v) => !v)}
          className="text-xs px-2 py-1 rounded border border-slate-200 bg-slate-50"
        >
          {errorsOnly ? 'Show: All' : 'Show: Errors only'}
        </button>
        <span className="text-xs text-slate-400">
          showing last {shown.length} of {items.length}
        </span>
      </div>
      <div className="max-h-96 overflow-auto border border-slate-100 rounded-xl">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 sticky top-0">
            <tr className="text-left text-slate-500">
              <th className="p-2">name</th>
              <th className="p-2">kind</th>
              <th className="p-2">status</th>
              <th className="p-2">raw → canonical</th>
              <th className="p-2">dest</th>
              <th className="p-2">tokens</th>
              <th className="p-2">error</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((it) => (
              <tr key={it.i} className="border-t border-slate-100">
                <td className="p-2 font-mono">{it.name}</td>
                <td className="p-2">{it.kind}</td>
                <td className="p-2">{it.status}</td>
                <td className="p-2">
                  {it.rawLabel || '—'} → {it.canonicalLabel || '—'}
                </td>
                <td className="p-2 truncate max-w-[12rem]" title={it.dest || ''}>
                  {it.dest ? it.dest.split('/').slice(-2).join('/') : '—'}
                </td>
                <td className="p-2">{it.promptTokens ?? '—'}</td>
                <td className="p-2 text-red-600">{it.error || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add client/src/components/ItemLog.js
git commit -m "feat: ItemLog windowed telemetry table"
```

---

### Task 20: client/src/App.js — orchestration rewrite

**Files:**
- Modify: `client/src/App.js` (full rewrite)

- [ ] **Step 1: Rewrite App.js**

Replace `client/src/App.js`:

```js
import React, { useEffect, useState } from 'react';
import { api } from './api';
import { useRunPolling } from './hooks/useRunPolling';
import ServerStatus from './components/ServerStatus';
import RunControls from './components/RunControls';
import PassOverview from './components/PassOverview';
import ProgressBar from './components/ProgressBar';
import ItemLog from './components/ItemLog';

function App() {
  const [runs, setRuns] = useState([]);
  const [selectedRunId, setSelectedRunId] = useState(null);
  const [activeRunId, setActiveRunId] = useState(null);
  const run = useRunPolling(selectedRunId);

  const refreshRuns = async () => {
    const { data } = await api.getRuns();
    setRuns(data);
  };

  useEffect(() => {
    (async () => {
      const { data } = await api.getStatus();
      setActiveRunId(data.activeRunId);
      setSelectedRunId(data.activeRunId || data.latestRunId);
      await refreshRuns();
    })();
  }, []);

  // Keep the run list + active flag fresh while a run is in flight.
  useEffect(() => {
    if (!run) return;
    const terminal = ['completed', 'error', 'interrupted'].includes(run.status);
    setActiveRunId(terminal ? null : run.runId);
    if (terminal) refreshRuns();
  }, [run && run.status, run && run.runId]);

  const onStarted = async (runId) => {
    setActiveRunId(runId);
    setSelectedRunId(runId);
    await refreshRuns();
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans p-6 flex flex-col items-center">
      <div className="max-w-3xl w-full space-y-8">
        <header className="text-center space-y-2">
          <h1 className="text-4xl font-extrabold tracking-tight">AI Image Sorter</h1>
          <p className="text-slate-500 text-lg">
            Organize your images instantly using Qwen2.5-VL
          </p>
        </header>

        <ServerStatus />

        <RunControls
          runs={runs}
          activeRunId={activeRunId}
          onStarted={onStarted}
          onPick={(id) => setSelectedRunId(id)}
        />

        {run && (
          <div className="bg-white p-8 rounded-3xl shadow-xl border border-slate-100 space-y-6">
            <div className="text-sm text-slate-500">
              {run.inputPath} → {run.outputPath}
            </div>
            <PassOverview run={run} />
            <ProgressBar run={run} />
            <ItemLog run={run} />
            {run.error && (
              <div className="p-3 rounded-xl text-center text-sm bg-red-50 text-red-600 border border-red-100">
                {run.error}
              </div>
            )}
          </div>
        )}

        <footer className="text-center text-slate-400 text-xs">
          AI Image Sorter &bull; Powered by llama-server &amp; Qwen2.5-VL
        </footer>
      </div>
    </div>
  );
}

export default App;
```

- [ ] **Step 2: Verify the client builds**

Run: `cd client && CI=true npm run build`
Expected: `Compiled successfully` (warnings allowed, no errors).

> Note: dynamic Tailwind classes `bg-${color}-500` in ServerStatus rely on
> classes Tailwind may purge. If the status dot/text is uncolored in the
> browser, add a safelist to `client/tailwind.config.js`:
> `safelist: [{ pattern: /(bg|text)-(green|yellow|red)-(500|600)/ }]`
> then rebuild. Apply only if Step 4 (manual check) shows missing color.

- [ ] **Step 3: Commit**

```bash
git add client/src/App.js
git commit -m "feat: dashboard orchestration with telemetry + run picker"
```

---

### Task 21: End-to-end manual verification

**Files:** none (verification only)

- [ ] **Step 1: Run the full server test suite**

Run: `npm test`
Expected: all suites pass, `# fail 0`.

- [ ] **Step 2: Start backend + client against real data**

```bash
node server/index.js   # terminal 1
cd client && npm start  # terminal 2
```

In the browser:
- [ ] Start a sort with input `/Users/apple/code/per/sort-images/test/src`, output `/Users/apple/code/per/sort-images/test/dest`.
- [ ] Confirm the ItemLog fills with rows showing raw → canonical labels, dest, tokens.
- [ ] Confirm previously-failing large PNGs now classify (no 400; downscaled). If any still error, the row shows the reason in red and the file lands in `uncategorized`.
- [ ] Refresh the browser mid-run → dashboard repaints full state and keeps updating.
- [ ] Kill `node server/index.js` mid-run, restart it → run shows `interrupted` then resumes; only remaining files are processed (already-sorted files not re-copied).
- [ ] Use the run picker to open a completed past run and confirm its full log renders read-only.

- [ ] **Step 3: Commit any verification fixes**

If Step 2 surfaced issues (e.g. Tailwind safelist from Task 20 note), apply the fix and:

```bash
git add -A
git commit -m "fix: post-verification adjustments"
```

---

## Self-Review

**Spec coverage:**

| Spec requirement | Task(s) |
|---|---|
| Data model: run file + ItemRecord schema | 2 |
| Atomic + debounced save, force flush | 3, 4 |
| listRuns/loadRun/getActiveRun/getStatusSummary | 5 |
| recoverOnStartup (interrupted + reset in-flight) | 6 |
| Downscale fix (sharp, 768/JPEG80) | 7 |
| Token capture + 400 reason | 8 |
| `dest` recorded | 9, 10 |
| sort-runner phases/state machine | 10 |
| classify error → uncategorized; canonicalize fallback | 11 |
| Resume skips done/error | 12 |
| API: start-sort(runId)/409/400, runs, runs/:id, items?since, status | 13 |
| Startup auto-resume newest interrupted | 14 |
| Client api endpoints | 15 |
| Incremental polling hook (cursor = highest+1) | 16 |
| ServerStatus / ProgressBar / PassOverview | 17 |
| RunControls + run picker | 18 |
| ItemLog windowed (300) + errors filter | 19 |
| App orchestration, refresh reattach | 20 |
| Manual UI verification (no CRA harness) | 21 |

No spec requirement is unmapped.

**Placeholder scan:** No `TBD`/`TODO`/"handle edge cases"/"similar to Task N" — every code step contains complete code.

**Type consistency:** `createRun`/`saveRun`/`loadRun`/`getActiveRun`/`getStatusSummary`/`recoverOnStartup`/`_setDebounceMs`/`_nowISO`/`RUNS_DIR` used consistently in Tasks 2–14. `createSortRunner(deps).runSort(run)` signature consistent in Tasks 10–14. `categorizeImage` returns `{label, promptTokens}` consistently (Tasks 8, 10, 11). `downscaleImage` returns `{base64, mime}` (Tasks 7, 10). `copyFileToCategory` returns target path (Tasks 9, 10). Item status enum uniform across runner/tests/UI. Polling cursor (`since`) semantics match the spec (`cursor = items.length` initially, then `+= received`).

**Scope:** Single cohesive feature (telemetry + persistence + the in-scope 400 fix). Not decomposed further; appropriate for one plan.

Deviation from spec "Affected Files": server tests live in `server/test/` (not `test/`, which holds user image fixtures); Express app extracted to `server/app.js` and `server/index.js` reduced to a bootstrap — an intentional decomposition improvement. Spec doc unchanged; this deviation is recorded here.
