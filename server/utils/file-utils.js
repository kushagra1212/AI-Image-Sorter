const fs = require('fs').promises;
const path = require('path');

async function findImages(dir, imageExtensions = ['.jpg', '.jpeg', '.png', '.webp', '.bmp']) {
  let results = [];
  const list = await fs.readdir(dir, { withFileTypes: true });
  for (const file of list) {
    const res = path.resolve(dir, file.name);
    if (file.isDirectory()) {
      results = results.concat(await findImages(res, imageExtensions));
    } else if (imageExtensions.includes(path.extname(res).toLowerCase())) {
      results.push(res);
    }
  }
  return results;
}

async function moveImageToCategory(filePath, outputPath, category) {
  const sanitizedCategory = category.replace(/[^a-z0-9]/gi, '_').toLowerCase();
  const targetDir = path.join(outputPath, sanitizedCategory);
  await fs.mkdir(targetDir, { recursive: true });
  const targetPath = path.join(targetDir, path.basename(filePath));
  await fs.rename(filePath, targetPath);
}

module.exports = { findImages, moveImageToCategory };
