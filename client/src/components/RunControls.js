import React, { useState } from 'react';
import { api } from '../api';

export default function RunControls({ runs, activeRunId, onStarted, onPick }) {
  const [inputPath, setInputPath] = useState('');
  const [outputPath, setOutputPath] = useState('');
  const [error, setError] = useState('');
  const busy = !!activeRunId;

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    try {
      const { data } = await api.startSort({
        inputPath: inputPath.trim(),
        outputPath: outputPath.trim(),
      });
      onStarted(data.runId);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to start sorting');
    }
  };

  return (
    <div className="bg-white p-8 rounded-3xl shadow-xl border border-slate-100 space-y-6">
      <form onSubmit={submit} className="space-y-4">
        <div className="space-y-2">
          <label className="text-sm font-semibold text-slate-700 ml-1">Input Folder Path</label>
          <input
            type="text"
            className="w-full p-3 rounded-xl border border-slate-200 bg-slate-50 outline-none focus:ring-2 focus:ring-blue-500"
            value={inputPath}
            onChange={(e) => setInputPath(e.target.value)}
            required
            disabled={busy}
          />
        </div>
        <div className="space-y-2">
          <label className="text-sm font-semibold text-slate-700 ml-1">Output Folder Path</label>
          <input
            type="text"
            className="w-full p-3 rounded-xl border border-slate-200 bg-slate-50 outline-none focus:ring-2 focus:ring-blue-500"
            value={outputPath}
            onChange={(e) => setOutputPath(e.target.value)}
            required
            disabled={busy}
          />
        </div>
        <button
          type="submit"
          disabled={busy}
          className={`w-full p-4 rounded-xl font-bold text-white transition-all ${
            busy ? 'bg-slate-400 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-700'
          }`}
        >
          {busy ? 'Sorting Images...' : 'Start Sorting'}
        </button>
      </form>

      {error && (
        <div className="p-3 rounded-xl text-center text-sm bg-red-50 text-red-600 border border-red-100">
          {error}
        </div>
      )}

      {runs.length > 0 && (
        <div className="space-y-1">
          <label className="text-xs font-semibold text-slate-500 ml-1">Browse run</label>
          <select
            className="w-full p-2 rounded-lg border border-slate-200 bg-slate-50 text-sm"
            value={activeRunId || ''}
            onChange={(e) => onPick(e.target.value)}
          >
            {runs.map((r) => (
              <option key={r.runId} value={r.runId}>
                {new Date(Number(r.runId)).toLocaleString()} — {r.status} —{' '}
                {r.counts?.moved ?? 0}/{r.totalFiles}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
