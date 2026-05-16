import React, { useState } from 'react';
import { api } from '../api';

const WINDOW = 300;

function Row({ runId, it, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [cat, setCat] = useState(it.canonicalLabel || '');
  const [busy, setBusy] = useState(false);

  const call = async (fn) => {
    setBusy(true);
    try {
      await fn();
      if (onChanged) await onChanged();
    } catch {
      /* surfaced via refetch; keep row interactive */
    } finally {
      setBusy(false);
      setEditing(false);
    }
  };

  return (
    <tr className={`border-t border-slate-100 ${it.deleted ? 'opacity-40 line-through' : ''}`}>
      <td className="p-2 font-mono" title={it.path}>{it.name}</td>
      <td className="p-2">{it.kind}</td>
      <td className="p-2">{it.deleted ? 'deleted' : it.status}</td>
      <td className="p-2">
        {it.rawLabel || '—'} → {it.canonicalLabel || '—'}
      </td>
      <td className="p-2 truncate max-w-[14rem]" title={`${it.path}\n→ ${it.dest || ''}`}>
        {it.dest ? it.dest.split('/').slice(-2).join('/') : '—'}
      </td>
      <td className="p-2">{it.promptTokens ?? '—'}</td>
      <td className="p-2 text-red-600">{it.error || ''}</td>
      <td className="p-2 whitespace-nowrap">
        {it.deleted || !it.dest ? (
          <span className="text-slate-300">—</span>
        ) : editing ? (
          <span className="flex items-center gap-1">
            <input
              className="w-24 px-1 py-0.5 border border-slate-200 rounded text-[11px]"
              value={cat}
              onChange={(e) => setCat(e.target.value)}
              autoFocus
            />
            <button
              className="text-[11px] text-green-700 disabled:opacity-40"
              disabled={busy || !cat.trim()}
              onClick={() => call(() => api.recategorizeItem(runId, it.i, cat.trim()))}
            >
              save
            </button>
            <button
              className="text-[11px] text-slate-400"
              onClick={() => setEditing(false)}
            >
              ✕
            </button>
          </span>
        ) : (
          <span className="flex items-center gap-2">
            <button
              className="text-[11px] text-blue-600 disabled:opacity-40"
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              re-categorize
            </button>
            <button
              className="text-[11px] text-red-600 disabled:opacity-40"
              disabled={busy}
              onClick={() => {
                if (window.confirm(`Delete ${it.name} from the destination? Source is kept.`))
                  call(() => api.deleteItem(runId, it.i));
              }}
            >
              delete
            </button>
          </span>
        )}
      </td>
    </tr>
  );
}

export default function ItemLog({ run, onChanged }) {
  const [errorsOnly, setErrorsOnly] = useState(false);
  let items = run.items;
  if (errorsOnly) items = items.filter((x) => x.status === 'error' || x.error);
  const shown = items.slice(-WINDOW);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <button
          onClick={() => setErrorsOnly((v) => !v)}
          className="text-xs px-2 py-1 rounded border border-slate-200 bg-slate-50"
        >
          {errorsOnly ? 'Show: All' : 'Show: Errors only'}
        </button>
        <span className="text-xs text-slate-400">
          showing last {shown.length} of {items.length}
        </span>
      </div>
      <div className="max-h-96 overflow-auto border border-slate-100 rounded-xl">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 sticky top-0">
            <tr className="text-left text-slate-500">
              <th className="p-2">name</th>
              <th className="p-2">kind</th>
              <th className="p-2">status</th>
              <th className="p-2">raw → canonical</th>
              <th className="p-2">dest</th>
              <th className="p-2">tokens</th>
              <th className="p-2">error</th>
              <th className="p-2">actions</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((it) => (
              <Row key={it.i} runId={run.runId} it={it} onChanged={onChanged} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
