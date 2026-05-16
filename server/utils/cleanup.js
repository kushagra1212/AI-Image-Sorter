// Destination-cleanup operations. Every path is validated by path-guard
// before any unlink/rename. All deletes are idempotent: a dest that is
// already gone is treated as success (counts/flags still update).
const fs = require('fs').promises;
const path = require('path');
const guard = require('./path-guard');
const { sanitizeCategory, uniqueTargetPath } = require('./file-utils');

async function unlinkIfExists(p) {
  try {
    await fs.unlink(p);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

function decByCategory(run, label) {
  if (label && run.counts.byCategory[label] != null) {
    const next = Math.max(0, run.counts.byCategory[label] - 1);
    if (next === 0) delete run.counts.byCategory[label];
    else run.counts.byCategory[label] = next;
  }
}

function notFound(msg) {
  const e = new Error(msg);
  e.code = 'ENOITEM';
  return e;
}

// Delete one moved file from the destination. Row kept for history.
async function deleteItem(run, i) {
  const item = run.items[i];
  if (!item) throw notFound('item not found');
  if (item.deleted) return run; // idempotent
  if (item.dest) {
    guard.assertDestWithinRun(item.dest, run);
    await unlinkIfExists(item.dest);
  }
  item.deleted = true;
  decByCategory(run, item.canonicalLabel);
  run.counts.moved = Math.max(0, (run.counts.moved || 0) - 1);
  return run;
}

// Move a misclassified file to a different category folder.
async function recategorize(run, i, category) {
  const item = run.items[i];
  if (!item) throw notFound('item not found');
  if (item.deleted) throw guard.guardErr('cannot re-categorize a deleted file');
  const label = String(category || '').trim();
  if (!label) throw guard.guardErr('category required');
  if (!item.dest) throw guard.guardErr('item has no destination copy');

  guard.assertDestWithinRun(item.dest, run);
  const targetDir = path.join(run.outputPath, sanitizeCategory(label));
  guard.assertDestWithinRun(targetDir, run);
  await fs.mkdir(targetDir, { recursive: true });
  const targetPath = await uniqueTargetPath(targetDir, path.basename(item.dest));
  try {
    await fs.rename(item.dest, targetPath);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // gone on disk: idempotent, just relabel
  }

  decByCategory(run, item.canonicalLabel);
  item.canonicalLabel = label;
  item.dest = targetPath;
  run.counts.byCategory[label] = (run.counts.byCategory[label] || 0) + 1;
  return run;
}

// Remove every empty immediate subdirectory of `root` (category folders
// emptied by deletes). Best-effort; ignores non-empty / missing dirs.
async function pruneEmptyDirs(root) {
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(root, ent.name);
    try {
      const inner = await fs.readdir(dir);
      if (inner.length === 0) await fs.rmdir(dir);
    } catch {
      /* non-empty or vanished: leave it */
    }
  }
}

// Delete this run's whole output (every copy it made). Run record kept.
async function deleteRunOutput(run) {
  guard.assertSafeRoot(run.outputPath);
  for (const item of run.items) {
    if (item.deleted || !item.dest) continue;
    guard.assertDestWithinRun(item.dest, run);
    await unlinkIfExists(item.dest);
    item.deleted = true;
  }
  await pruneEmptyDirs(run.outputPath);
  run.counts.moved = 0;
  run.counts.byCategory = {};
  return run;
}

// Wipe the contents of a destination directory (broadest action).
async function wipeDestination(targetPath, runs = []) {
  const t = guard.assertWipeable(targetPath, runs);
  let entries;
  try {
    entries = await fs.readdir(t);
  } catch (e) {
    if (e.code === 'ENOENT') return; // nothing to wipe
    throw e;
  }
  for (const name of entries) {
    await fs.rm(path.join(t, name), { recursive: true, force: true });
  }
}

module.exports = {
  unlinkIfExists,
  deleteItem,
  recategorize,
  deleteRunOutput,
  wipeDestination,
  pruneEmptyDirs,
};
