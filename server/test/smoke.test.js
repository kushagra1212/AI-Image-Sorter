const { test } = require('node:test');
const assert = require('node:assert');

test('node:test runner works', () => {
  assert.strictEqual(1 + 1, 2);
});

test('sharp is installed', () => {
  const sharp = require('sharp');
  assert.strictEqual(typeof sharp, 'function');
});
