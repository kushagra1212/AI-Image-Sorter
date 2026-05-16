import React, { useState, useEffect } from 'react';
import { api } from './api';
import './App.css';

function App() {
  const [inputPath, setInputPath] = useState('');
  const [outputPath, setOutputPath] = useState('');
  const [status, setStatus] = useState('idle'); // 'idle', 'processing', 'success', 'error'
  const [progress, setProgress] = useState(0);
  const [currentFile, setCurrentFile] = useState('');
  const [health, setHealth] = useState('checking...');
  const [message, setMessage] = useState('');

  useEffect(() => {
    checkHealth();
  }, []);

  useEffect(() => {
    let interval;
    if (status === 'processing') {
      interval = setInterval(async () => {
        try {
          const res = await api.getStatus();
          const data = res.data;
          setProgress(data.progress);
          setCurrentFile(data.currentFile);
          if (data.status === 'completed') {
            setStatus('success');
            setMessage('Sorting completed successfully!');
            clearInterval(interval);
          } else if (data.status === 'error') {
            setStatus('error');
            setMessage(`Error: ${data.error}`);
            clearInterval(interval);
          }
        } catch (err) {
          console.error('Polling error:', err);
        }
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [status]);

  const checkHealth = async () => {
    try {
      const res = await api.getHealth();
      setHealth(res.data.status === 'ok' ? 'Healthy' : 'Unhealthy');
    } catch (err) {
      setHealth('Offline');
    }
  };

  const handleStartSort = async (e) => {
    e.preventDefault();
    setMessage('');
    setStatus('processing');
    setProgress(0);
    setCurrentFile('');

    try {
      await api.startSort({ inputPath, outputPath });
    } catch (err) {
      setStatus('error');
      setMessage(err.response?.data?.error || 'Failed to start sorting');
    }
  };

  return (
    <div className="App">
      <header className="App-header">
        <h1>AI Image Sorter</h1>
        <p>Llama-server Health: <strong>{health}</strong></p>

        <form onSubmit={handleStartSort} style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxWidth: '400px', margin: '0 auto' }}>
          <input 
            type="text" 
            placeholder="Input Path" 
            value={inputPath} 
            onChange={(e) => setInputPath(e.target.value)} 
            required 
            disabled={status === 'processing'}
          />
          <input 
            type="text" 
            placeholder="Output Path" 
            value={outputPath} 
            onChange={(e) => setOutputPath(e.target.value)} 
            required 
            disabled={status === 'processing'}
          />
          <button type="submit" disabled={status === 'processing'}>
            {status === 'processing' ? 'Sorting...' : 'Start Sorting'}
          </button>
        </form>

        {status === 'processing' && (
          <div style={{ marginTop: '20px', width: '80%', maxWidth: '400px' }}>
            <div style={{ background: '#ccc', borderRadius: '5px', height: '20px', width: '100%' }}>
              <div style={{ background: '#4caf50', height: '100%', width: `${progress}%`, borderRadius: '5px', transition: 'width 0.3s' }}></div>
            </div>
            <p>{progress}% - Processing: {currentFile}</p>
          </div>
        )}

        {message && <p style={{ color: status === 'error' ? 'red' : 'green' }}>{message}</p>}
      </header>
    </div>
  );
}

export default App;
