const fs = require('fs').promises;
const path = require('path');

const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.tiff'];

// Non-image files are sorted by type into a fixed folder (no model call).
const TYPE_BY_EXT = {
  // videos
  '.mp4': 'videos', '.mov': 'videos', '.avi': 'videos', '.mkv': 'videos',
  '.webm': 'videos', '.m4v': 'videos', '.flv': 'videos', '.wmv': 'videos',
  // audio
  '.mp3': 'audio', '.wav': 'audio', '.flac': 'audio', '.aac': 'audio',
  '.ogg': 'audio', '.m4a': 'audio',
  // documents
  '.pdf': 'documents', '.doc': 'documents', '.docx': 'documents',
  '.txt': 'documents', '.md': 'documents', '.rtf': 'documents',
  '.ppt': 'documents', '.pptx': 'documents', '.xls': 'documents',
  '.xlsx': 'documents', '.csv': 'documents',
  // archives
  '.zip': 'archives', '.rar': 'archives', '.7z': 'archives',
  '.tar': 'archives', '.gz': 'archives',
};

// Recursively list every non-hidden file (any type).
async function findAllFiles(dir) {
  let results = [];
  const list = await fs.readdir(dir, { withFileTypes: true });
  for (const file of list) {
    if (file.name.startsWith('.')) continue; // skip .DS_Store, hidden files
    const res = path.resolve(dir, file.name);
    if (file.isDirectory()) {
      results = results.concat(await findAllFiles(res));
    } else {
      results.push(res);
    }
  }
  return results;
}

// 'image'  -> goes through the vision pipeline
// otherwise -> a fixed bucket folder (videos/audio/documents/archives/others)
function classifyFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (IMAGE_EXTS.includes(ext)) return 'image';
  return TYPE_BY_EXT[ext] || 'others';
}

// Turn a free-form model label into a safe, stable folder name.
// Collapses runs of non-alphanumerics into one underscore so
// "Order Details" and "order-details" land in the SAME folder.
function sanitizeCategory(category) {
  const clean = String(category || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || 'uncategorized';
}

// Pick a target path that does not clobber an existing file
// (two source files can share a basename).
async function uniqueTargetPath(targetDir, fileName) {
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  let candidate = path.join(targetDir, fileName);
  let i = 1;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      await fs.access(candidate);
      candidate = path.join(targetDir, `${base}_${i}${ext}`);
      i++;
    } catch {
      return candidate; // does not exist -> safe
    }
  }
}

async function copyFileToCategory(filePath, outputPath, category) {
  const targetDir = path.join(outputPath, sanitizeCategory(category));
  await fs.mkdir(targetDir, { recursive: true });
  const targetPath = await uniqueTargetPath(targetDir, path.basename(filePath));
  await fs.copyFile(filePath, targetPath);
  return targetPath;
}

module.exports = {
  findAllFiles,
  classifyFile,
  copyFileToCategory,
  uniqueTargetPath,
  sanitizeCategory,
  IMAGE_EXTS,
};
