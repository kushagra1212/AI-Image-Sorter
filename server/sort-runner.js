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
