// Single guard for every destructive filesystem target. Sources are never
// touched; the destination holds copies, so anything we delete here is
// recoverable by re-running the sort. These checks defeat `../` traversal
// and refuse catastrophic targets (filesystem root / home / a source dir).
const path = require('path');
const os = require('os');

function guardErr(msg) {
  const e = new Error(msg);
  e.guard = true; // app layer maps this to HTTP 400
  return e;
}

// `target` is contained within `base` (or equals it).
function isContained(target, base) {
  const t = path.resolve(target);
  const b = path.resolve(base);
  return t === b || t.startsWith(b + path.sep);
}

// The output/destination root must not be the filesystem root or $HOME.
function assertSafeRoot(p) {
  const resolved = path.resolve(p);
  const root = path.parse(resolved).root;
  const home = path.resolve(os.homedir());
  if (resolved === root) throw guardErr('refuses to operate on filesystem root');
  if (resolved === home) throw guardErr('refuses to operate on the home directory');
  return resolved;
}

// A per-item / per-run target must live inside the run's outputPath and
// must never fall inside the run's inputPath (the source).
function assertDestWithinRun(dest, run) {
  assertSafeRoot(run.outputPath);
  if (!isContained(dest, run.outputPath)) {
    throw guardErr('target escapes the run output directory');
  }
  if (run.inputPath && isContained(dest, run.inputPath)) {
    throw guardErr('target is inside the source directory');
  }
}

// A full-destination wipe: refuse root/home and any path that overlaps a
// known run's source directory in either direction.
function assertWipeable(targetPath, runs = []) {
  const t = assertSafeRoot(targetPath);
  for (const r of runs) {
    if (!r.inputPath) continue;
    if (isContained(t, r.inputPath) || isContained(r.inputPath, t)) {
      throw guardErr('refuses a path that overlaps a run source directory');
    }
  }
  return t;
}

module.exports = { isContained, assertSafeRoot, assertDestWithinRun, assertWipeable, guardErr };
