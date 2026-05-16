import React from 'react';

function Stat({ label, value }) {
  return (
    <div className="bg-slate-50 rounded-xl px-3 py-2 text-center">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-sm font-bold text-slate-800">{value}</div>
    </div>
  );
}

export default function PassOverview({ run }) {
  const c = run.counts;
  const p = run.passes;
  return (
    <div className="grid grid-cols-3 gap-2">
      <Stat label="Classify" value={`${p.classify.done}/${p.classify.total}`} />
      <Stat label="Merge" value={p.merge.status} />
      <Stat label="Move" value={`${p.move.done}/${p.move.total}`} />
      <Stat label="Errors" value={c.errors} />
      <Stat label="Categories" value={Object.keys(c.byCategory).length} />
      <Stat label="Status" value={run.status} />
    </div>
  );
}
