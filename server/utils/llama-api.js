const axios = require('axios');
const LLAMA_SERVER_URL = 'http://localhost:8080';

async function checkHealth() {
  try {
    await axios.get(`${LLAMA_SERVER_URL}/health`);
    return { status: 'online' };
  } catch (error) {
    return { status: 'offline' };
  }
}

async function categorizeImage(base64Image) {
  const response = await axios.post(`${LLAMA_SERVER_URL}/completion`, {
    prompt: 'Analyze this image and provide a concise, 1-3 word category name for it. Return only the category name.',
    image_data: base64Image,
  });
  return response.data.content.trim();
}

module.exports = { checkHealth, categorizeImage };
