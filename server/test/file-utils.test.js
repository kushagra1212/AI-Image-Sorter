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
