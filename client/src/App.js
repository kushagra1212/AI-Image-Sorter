import React, { useEffect, useState } from 'react';
import { api } from './api';
import { useRunPolling } from './hooks/useRunPolling';
import ServerStatus from './components/ServerStatus';
import RunControls from './components/RunControls';
import RunActions from './components/RunActions';
import PassOverview from './components/PassOverview';
import ProgressBar from './components/ProgressBar';
import ItemLog from './components/ItemLog';
import CategorySummary from './components/CategorySummary';

// 'paused' is NOT terminal: a paused run is still active (loop alive /
// recoverable) so the picker keeps it selected and Start stays disabled.
const TERMINAL = ['completed', 'error', 'interrupted', 'stopped'];

function App() {
  const [runs, setRuns] = useState([]);
  const [selectedRunId, setSelectedRunId] = useState(null);
  const [activeRunId, setActiveRunId] = useState(null);
  const { run, refetch } = useRunPolling(selectedRunId);

  const refreshRuns = async () => {
    const { data } = await api.getRuns();
    setRuns(data);
  };

  useEffect(() => {
    (async () => {
      const { data } = await api.getStatus();
      setActiveRunId(data.activeRunId);
      setSelectedRunId(data.activeRunId || data.latestRunId);
      await refreshRuns();
    })();
  }, []);

  // Keep the run list + active flag fresh while a run is in flight.
  const runStatus = run ? run.status : null;
  const runId = run ? run.runId : null;
  useEffect(() => {
    if (!run) return;
    const terminal = TERMINAL.includes(runStatus);
    setActiveRunId(terminal ? null : runId);
    if (terminal) refreshRuns();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runStatus, runId]);

  const onStarted = async (runId) => {
    setActiveRunId(runId);
    setSelectedRunId(runId);
    await refreshRuns();
  };

  // Destructive / control actions: refetch the run, then the run list.
  const onChanged = async () => {
    await refetch();
    await refreshRuns();
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans p-6 flex flex-col items-center">
      <div className="max-w-3xl w-full space-y-8">
        <header className="text-center space-y-2">
          <h1 className="text-4xl font-extrabold tracking-tight">AI Image Sorter</h1>
          <p className="text-slate-500 text-lg">
            Organize your images instantly using Qwen2.5-VL
          </p>
        </header>

        <ServerStatus />

        <RunControls
          runs={runs}
          activeRunId={activeRunId}
          onStarted={onStarted}
          onPick={(id) => setSelectedRunId(id)}
        />

        {run && (
          <div className="bg-white p-8 rounded-3xl shadow-xl border border-slate-100 space-y-6">
            <div className="text-sm text-slate-500">
              {run.inputPath} → {run.outputPath}
            </div>
            <RunActions run={run} onChanged={onChanged} />
            <PassOverview run={run} />
            <ProgressBar run={run} />
            <CategorySummary run={run} onChanged={onChanged} />
            <ItemLog run={run} onChanged={onChanged} />
            {run.error && (
              <div className="p-3 rounded-xl text-center text-sm bg-red-50 text-red-600 border border-red-100">
                {run.error}
              </div>
            )}
          </div>
        )}

        <footer className="text-center text-slate-400 text-xs">
          AI Image Sorter &bull; Powered by llama-server &amp; Qwen2.5-VL
        </footer>
      </div>
    </div>
  );
}

export default App;
