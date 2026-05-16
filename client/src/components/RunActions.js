import React, { useState } from 'react';
import { api } from '../api';

// Pause / Resume / Stop for the selected run + a status badge that
// surfaces why a run is paused (manual vs llama-server unhealthy).
export default function RunActions({ run, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!run) return null;

  const { status, control, pauseReason } = run;
  const finished = ['completed', 'error'].includes(status);
  const paused = status === 'paused' || control === 'pause';
  const stopped = status === 'stopped';
  const stoppable = !finished && !stopped;

  const act = async (action) => {
    setBusy(true);
    setError('');
    try {
      await api.runControl(run.runId, action);
      if (onChanged) await onChanged();
    } catch (err) {
      setError(err.response?.data?.error || `Failed to ${action}`);
    } finally {
      setBusy(false);
    }
  };

  const badge = (() => {
    if (paused && pauseReason === 'llama-unhealthy')
      return { text: 'Paused — llama-server unhealthy, auto-resuming when back…', tone: 'amber' };
    if (paused) return { text: 'Paused', tone: 'amber' };
    if (stopped) return { text: 'Stopped — resume to continue', tone: 'slate' };
    if (status === 'interrupted') return { text: 'Interrupted — resume to continue', tone: 'slate' };
    if (status === 'processing') return { text: `Running — ${run.phase}`, tone: 'blue' };
    if (status === 'completed') return { text: 'Completed', tone: 'green' };
    if (status === 'error') return { text: 'Errored — re-run to finish the copy', tone: 'red' };
    return { text: status, tone: 'slate' };
  })();

  const tone = {
    amber: 'bg-amber-50 text-amber-700 border-amber-200',
    blue: 'bg-blue-50 text-blue-700 border-blue-200',
    green: 'bg-green-50 text-green-700 border-green-200',
    red: 'bg-red-50 text-red-700 border-red-200',
    slate: 'bg-slate-50 text-slate-600 border-slate-200',
  }[badge.tone];

  const btn =
    'px-3 py-1.5 rounded-lg text-sm font-semibold border disabled:opacity-40 disabled:cursor-not-allowed';

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <span className={`text-xs px-3 py-1 rounded-full border ${tone}`}>
          {badge.text}
        </span>
        <div className="flex gap-2">
          {!paused && (
            <button
              className={`${btn} border-amber-300 text-amber-700 hover:bg-amber-50`}
              disabled={busy || finished || stopped || status === 'interrupted'}
              onClick={() => act('pause')}
            >
              Pause
            </button>
          )}
          {(paused || stopped || status === 'interrupted') && (
            <button
              className={`${btn} border-green-300 text-green-700 hover:bg-green-50`}
              disabled={busy || finished}
              onClick={() => act('resume')}
            >
              Resume
            </button>
          )}
          {status === 'error' && (
            <button
              className={`${btn} border-green-300 text-green-700 hover:bg-green-50`}
              disabled={busy}
              title="Resume from where it stopped — classification is kept, only the copy re-runs"
              onClick={() => act('retry')}
            >
              Re-run copy
            </button>
          )}
          <button
            className={`${btn} border-red-300 text-red-700 hover:bg-red-50`}
            disabled={busy || !stoppable}
            onClick={() => act('stop')}
          >
            Stop
          </button>
        </div>
      </div>
      {error && (
        <div className="p-2 rounded-lg text-xs bg-red-50 text-red-600 border border-red-100">
          {error}
        </div>
      )}
    </div>
  );
}
