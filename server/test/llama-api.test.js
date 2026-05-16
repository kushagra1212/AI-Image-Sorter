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
