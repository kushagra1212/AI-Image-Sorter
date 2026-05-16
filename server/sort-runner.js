function createSortRunner(deps) {
  const {
    findAllFiles,
    classifyFile,
    copyFileToCategory,
    downscaleImage,
    categorizeImage,
    canonicalizeCategories,
    runStore,
    // Injected so tests stay offline-free. Defaults keep a run flowing
    // (always healthy, real timer) so existing single-pass tests are
    // unaffected.
    checkHealth = async () => ({ status: 'online' }),
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    // Real on-disk existence check, injected so tests stay fs-free.
    destExists = async (p) => {
      try {
        await require('fs').promises.access(p);
        return true;
      } catch {
        return false;
      }
    },
  } = deps;

  const HEALTH_THROTTLE_MS = 5000;
  const PAUSE_POLL_MS = 1000;
  let lastHealthAt = 0;

  // Re-read the persisted control/pauseReason (the single source of truth;
  // control endpoints write the disk copy, not this in-memory object).
  async function readControl(run) {
    const disk = await runStore.loadRun(run.runId);
    if (disk) {
      run.control = disk.control || 'run';
      run.pauseReason = disk.pauseReason ?? null;
    }
  }

  // Cooperative cancellation point, called at every item boundary.
  // Returns 'stop' (caller must return) or 'continue'.
  async function checkControl(run) {
    await readControl(run);

    if (run.control === 'stop') {
      run.status = 'stopped';
      run.phase = 'stopped';
      await runStore.saveRun(run, { force: true });
      return 'stop';
    }

    // Proactive, throttled watchdog: a dead llama-server used to silently
    // route every image to `uncategorized`. Auto-pause instead.
    if (run.control === 'run') {
      const now = Date.now();
      if (now - lastHealthAt >= HEALTH_THROTTLE_MS) {
        lastHealthAt = now;
        const h = await checkHealth();
        if (h.status !== 'online') {
          run.control = 'pause';
          run.pauseReason = 'llama-unhealthy';
          await runStore.saveRun(run, { force: true });
        }
      }
    }

    if (run.control === 'pause') {
      run.status = 'paused';
      await runStore.saveRun(run, { force: true });
      // eslint-disable-next-line no-constant-condition
      while (true) {
        await sleep(PAUSE_POLL_MS);
        await readControl(run);
        if (run.control === 'stop') {
          run.status = 'stopped';
          run.phase = 'stopped';
          await runStore.saveRun(run, { force: true });
          return 'stop';
        }
        if (run.control === 'run') {
          run.status = 'processing';
          run.pauseReason = null;
          await runStore.saveRun(run, { force: true });
          return 'continue';
        }
        // Still paused. If it was an auto-pause, poll health and self-resume
        // once the server is back (a network error counts as unhealthy).
        if (run.pauseReason === 'llama-unhealthy') {
          const h = await checkHealth();
          if (h.status === 'online') {
            run.control = 'run';
            run.pauseReason = null;
            run.status = 'processing';
            await runStore.saveRun(run, { force: true });
            return 'continue';
          }
        }
      }
    }

    return 'continue';
  }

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

      // Destination reconciliation: a 'done' item whose copied file no
      // longer exists (user wiped/cleared the destination) must be
      // re-copied. Reset it to 'classified' so the count recompute below
      // drops it from `moved` and the move pass picks it up again. No
      // re-classification (the classify pass skips 'classified').
      for (const item of run.items) {
        if (item.status === 'done' && item.dest && !(await destExists(item.dest))) {
          item.status = 'classified';
          item.dest = null;
          item.finishedAt = null;
        }
      }

      // Recompute counts from item state so a resumed run (which carries
      // stale persisted counts) does not double-count. Fresh runs have all
      // items 'pending', so every count derives to 0 (matches createRun).
      run.counts.classified = run.items.filter(
        (x) => x.kind === 'image' && !x.error && (x.status === 'classified' || x.status === 'done')
      ).length;
      run.counts.errors = run.items.filter((x) => x.error).length;
      run.counts.moved = run.items.filter((x) => x.status === 'done').length;
      run.counts.byCategory = {};
      for (const x of run.items) {
        if (x.status === 'done' && x.canonicalLabel) {
          run.counts.byCategory[x.canonicalLabel] =
            (run.counts.byCategory[x.canonicalLabel] || 0) + 1;
        }
      }

      run.status = 'processing';

      // --- pass 1: classify ---
      run.phase = 'classifying';
      await runStore.saveRun(run, { force: true });
      for (const item of run.items) {
        if (item.status === 'done' || item.status === 'error') continue;
        if (item.status === 'classified') continue; // already classified, awaiting move
        if ((await checkControl(run)) === 'stop') return;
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
          item.canonicalLabel = item.error
            ? 'uncategorized'
            : run.categoryMap[item.rawLabel] || item.rawLabel || 'uncategorized';
        } else {
          item.canonicalLabel = item.rawLabel; // fixed bucket
        }
      }
      await runStore.saveRun(run, { force: true });

      // --- pass 3: move ---
      run.phase = 'moving';
      await runStore.saveRun(run, { force: true });
      for (const item of run.items) {
        if (item.status === 'done' || item.status === 'error') continue;
        if ((await checkControl(run)) === 'stop') return;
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
