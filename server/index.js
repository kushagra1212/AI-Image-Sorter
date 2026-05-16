const express = require('express');
const cors = require('cors');
const { checkHealth, categorizeImage } = require('./utils/llama-api');
const { findImages, moveImageToCategory } = require('./utils/file-utils');
const fs = require('fs').promises;

const app = express();
app.use(cors());
app.use(express.json());

let sortingState = {
  progress: 0,
  currentFile: '',
  totalFiles: 0,
  sortedFiles: 0,
  status: 'idle'
};

app.get('/api/health', async (req, res) => {
  const health = await checkHealth();
  res.json(health);
});

app.get('/api/status', (req, res) => {
  res.json(sortingState);
});

app.post('/api/start-sort', async (req, res) => {
  const { inputPath, outputPath } = req.body;
  
  sortingState = { progress: 0, currentFile: '', totalFiles: 0, sortedFiles: 0, status: 'processing' };
  
  try {
    const images = await findImages(inputPath);
    sortingState.totalFiles = images.length;
    
    for (const imagePath of images) {
      sortingState.currentFile = imagePath;
      try {
        const base64 = await fs.readFile(imagePath, { encoding: 'base64' });
        const category = await categorizeImage(base64);
        await moveImageToCategory(imagePath, outputPath, category);
      } catch (err) {
        console.error(`Error processing ${imagePath}:`, err);
        await moveImageToCategory(imagePath, outputPath, 'uncategorized');
      }
      sortingState.sortedFiles++;
      sortingState.progress = (sortingState.sortedFiles / sortingState.totalFiles) * 100;
    }
    sortingState.status = 'completed';
  } catch (error) {
    sortingState.status = 'error';
    console.error('Sorting error:', error);
  }
  
  res.json({ success: true });
});

app.listen(3001, () => console.log('Backend running on http://localhost:3001'));
