import React from 'react';

export default function ProgressBar({ run }) {
  const total = run.totalFiles || run.items.length || 1;
  const pct = Math.round((run.counts.moved / total) * 100);
  return (
    <div>
      <div className="flex justify-between items-end mb-2">
        <span className="text-sm font-medium text-slate-600">
          Phase: {run.phase}
        </span>
        <span className="text-sm font-bold text-blue-600">{pct}%</span>
      </div>
      <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden">
        <div
          className="bg-blue-600 h-full rounded-full transition-all duration-300 ease-out"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
