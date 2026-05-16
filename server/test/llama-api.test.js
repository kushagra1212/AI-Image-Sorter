const { test } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { downscaleImage, categorizeImage } = require('../utils/llama-api');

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
