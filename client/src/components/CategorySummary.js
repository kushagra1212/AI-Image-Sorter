import React, { useState } from 'react';
import { api } from '../api';

// Category-grouped mapping view + the two broad destructive actions
// (delete this run's whole output, wipe the destination directory).
export default function CategorySummary({ run, onChanged }) {
  const [open, setOpen] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [wipeText, setWipeText] = useState('');
  const [confirmWipe, setConfirmWipe] = useState(false);
  if (!run) return null;

  // Group live (non-deleted) items by their canonical category.
  const groups = {};
  for (const it of run.items) {
    if (it.deleted) continue;
    const key = it.canonicalLabel || it.kind || 'uncategorized';
    (groups[key] = groups[key] || []).push(it);
  }
  const names = Object.keys(groups).sort();

  const run2 = async (fn, msg) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      if (onChanged) await onChanged();
    } catch (err) {
      setError(err.response?.data?.error || msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="text-sm font-semibold text-slate-700">
        Categories ({names.length})
      </div>

      <div className="border border-slate-100 rounded-xl divide-y divide-slate-100">
        {names.length === 0 && (
          <div className="p-3 text-xs text-slate-400">No files yet.</div>
        )}
        {names.map((name) => (
          <div key={name}>
            <button
              className="w-full flex items-center justify-between p-2 text-left text-sm hover:bg-slate-50"
              onClick={() => setOpen((o) => ({ ...o, [name]: !o[name] }))}
            >
              <span className="font-medium">
                {open[name] ? '▾' : '▸'} {name}
              </span>
              <span className="text-xs text-slate-400">
                {groups[name].length} file{groups[name].length === 1 ? '' : 's'}
              </span>
            </button>
            {open[name] && (
              <div className="px-3 pb-2 space-y-1">
                {groups[name].map((it) => (
                  <div key={it.i} className="text-[11px] font-mono text-slate-500">
                    <span className="text-slate-700">{it.name}</span>
                    <div className="truncate" title={`${it.path} → ${it.dest || ''}`}>
                      {it.path} → {it.dest || '—'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {error && (
        <div className="p-2 rounded-lg text-xs bg-red-50 text-red-600 border border-red-100">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button
          className="px-3 py-1.5 rounded-lg text-sm font-semibold border border-red-300 text-red-700 hover:bg-red-50 disabled:opacity-40"
          disabled={busy}
          onClick={() => {
            if (window.confirm("Delete ALL of this run's copied files from the destination? Sources are not touched."))
              run2(() => api.deleteRunOutput(run.runId), 'Failed to delete run output');
          }}
        >
          Delete this run's output
        </button>

        <button
          className="px-3 py-1.5 rounded-lg text-sm font-semibold border border-red-400 text-red-700 hover:bg-red-50 disabled:opacity-40"
          disabled={busy}
          onClick={() => setConfirmWipe((v) => !v)}
        >
          Wipe destination…
        </button>
      </div>

      {confirmWipe && (
        <div className="p-3 rounded-xl border border-red-200 bg-red-50 space-y-2">
          <div className="text-xs text-red-700">
            This empties <span className="font-mono">{run.outputPath}</span>{' '}
            entirely. Type the exact path to confirm. Sources are never touched.
          </div>
          <input
            className="w-full p-2 rounded-lg border border-red-200 text-xs font-mono"
            placeholder={run.outputPath}
            value={wipeText}
            onChange={(e) => setWipeText(e.target.value)}
          />
          <button
            className="px-3 py-1.5 rounded-lg text-sm font-semibold border border-red-500 text-white bg-red-600 hover:bg-red-700 disabled:opacity-40"
            disabled={busy || wipeText.trim() !== run.outputPath}
            onClick={() =>
              run2(async () => {
                await api.wipeDestination(run.outputPath);
                setConfirmWipe(false);
                setWipeText('');
              }, 'Failed to wipe destination')
            }
          >
            Permanently wipe destination
          </button>
        </div>
      )}
    </div>
  );
}
