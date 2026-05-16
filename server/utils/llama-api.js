const axios = require('axios');
const sharpLibDefault = require('sharp');
const MAX_DIM = 768;
const JPEG_Q = 80;

async function downscaleImage(filePath, { sharpLib = sharpLibDefault } = {}) {
  const buf = await sharpLib(filePath, { failOn: 'none' })
    .rotate()
    .resize({ width: MAX_DIM, height: MAX_DIM, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: JPEG_Q })
    .toBuffer();
  return { base64: buf.toString('base64'), mime: 'image/jpeg' };
}

const LLAMA_SERVER_URL = 'http://localhost:8080';

async function checkHealth() {
  try {
    await axios.get(`${LLAMA_SERVER_URL}/health`);
    return { status: 'online' };
  } catch (error) {
    return { status: 'offline' };
  }
}

// A fixed, small set of buckets keeps similar images grouped together
// instead of every image getting a unique free-form label.
const CATEGORY_PROMPT =
  'Categorize this image into ONE short, general bucket so that similar ' +
  'images share the same bucket. Use 1-3 lowercase words, no punctuation. ' +
  'Prefer broad categories (examples: "app screenshot", "screenshot", ' +
  '"document", "photo", "people", "nature", "food", "diagram", "chart"). ' +
  'Reply with ONLY the category, nothing else.';

/**
 * Categorize an image using the multimodal model.
 *
 * Uses the OpenAI-compatible /v1/chat/completions endpoint with an
 * `image_url` data URI. This is the correct way to feed an image to
 * llama-server's vision model. (The old /completion + bare `image_data`
 * string call silently dropped the image, so the model hallucinated
 * random categories.)
 *
 * @param {string} base64Image - base64-encoded image bytes
 * @param {string} mime - image mime type, e.g. "image/jpeg"
 * @param {object} [opts]
 * @param {object} [opts.client] - injectable axios-compatible client (default: axios)
 * @returns {{ label: string, promptTokens: number|null }}
 */
async function categorizeImage(base64Image, mime = 'image/jpeg', { client = axios } = {}) {
  try {
    const response = await client.post(
      `${LLAMA_SERVER_URL}/v1/chat/completions`,
      {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: CATEGORY_PROMPT },
              { type: 'image_url', image_url: { url: `data:${mime};base64,${base64Image}` } },
            ],
          },
        ],
        temperature: 0,
        max_tokens: 20,
      },
      { timeout: 120000 }
    );
    const content = response.data?.choices?.[0]?.message?.content;
    return {
      label: (content || '').trim(),
      promptTokens: response.data?.usage?.prompt_tokens ?? null,
    };
  } catch (err) {
    const data = err.response?.data?.error;
    const e = new Error(data?.message || err.message);
    e.status = err.response?.status ?? null;
    e.promptTokens = data?.n_prompt_tokens ?? null;
    throw e;
  }
}

/**
 * Pass 2 of grouping: given the raw free-form labels from pass 1,
 * ask the model to merge synonyms into one canonical bucket each.
 * Returns a { rawLabel: canonicalLabel } map. On any failure it
 * falls back to an identity map so sorting still works.
 *
 * @param {string[]} categories - unique raw labels from pass 1
 */
async function canonicalizeCategories(categories) {
  const unique = [...new Set(categories.filter(Boolean))];
  const identity = Object.fromEntries(unique.map((c) => [c, c]));
  if (unique.length < 2) return identity;

  try {
    const response = await axios.post(
      `${LLAMA_SERVER_URL}/v1/chat/completions`,
      {
        messages: [
          {
            role: 'user',
            content:
              'These are folder category names produced for a set of ' +
              'images. Group names that describe the same kind of thing ' +
              'and choose ONE short lowercase canonical name per group. ' +
              'Return ONLY a JSON object mapping each input name to its ' +
              'canonical name, no prose.\n\n' +
              JSON.stringify(unique),
          },
        ],
        temperature: 0,
        max_tokens: 500,
      },
      { timeout: 120000 }
    );

    const raw = response.data?.choices?.[0]?.message?.content || '';
    const json = raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1);
    const parsed = JSON.parse(json);

    // Only trust keys the model was actually given.
    const map = { ...identity };
    for (const k of unique) {
      if (typeof parsed[k] === 'string' && parsed[k].trim()) {
        map[k] = parsed[k].trim();
      }
    }
    return map;
  } catch (err) {
    console.error('canonicalizeCategories failed, using identity:', err.message);
    return identity;
  }
}

module.exports = { checkHealth, categorizeImage, canonicalizeCategories, downscaleImage };
