import React, { useState } from 'react';

const WINDOW = 300;

export default function ItemLog({ run }) {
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
            </tr>
          </thead>
          <tbody>
            {shown.map((it) => (
              <tr key={it.i} className="border-t border-slate-100">
                <td className="p-2 font-mono">{it.name}</td>
                <td className="p-2">{it.kind}</td>
                <td className="p-2">{it.status}</td>
                <td className="p-2">
                  {it.rawLabel || '—'} → {it.canonicalLabel || '—'}
                </td>
                <td className="p-2 truncate max-w-[12rem]" title={it.dest || ''}>
                  {it.dest ? it.dest.split('/').slice(-2).join('/') : '—'}
                </td>
                <td className="p-2">{it.promptTokens ?? '—'}</td>
                <td className="p-2 text-red-600">{it.error || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
