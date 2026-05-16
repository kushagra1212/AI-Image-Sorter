import React, { useEffect, useState } from 'react';
import { api } from '../api';

export default function ServerStatus() {
  const [health, setHealth] = useState('checking...');

  useEffect(() => {
    let alive = true;
    let timer;
    const poll = async () => {
      try {
        const r = await api.getHealth();
        if (alive) setHealth(r.data.status === 'online' ? 'Healthy' : 'Unhealthy');
      } catch {
        if (alive) setHealth('Offline');
      }
      if (alive) timer = setTimeout(poll, 3000);
    };
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  const color =
    health === 'Healthy' ? 'green' : health === 'Unhealthy' ? 'yellow' : 'red';
  return (
    <div className="bg-white p-4 rounded-2xl shadow-sm border border-slate-200 flex items-center justify-between">
      <span className="text-sm font-medium text-slate-600">Llama Server Status:</span>
      <div className="flex items-center gap-2">
        <div className={`h-2 w-2 rounded-full bg-${color}-500`} />
        <span className={`text-sm font-bold text-${color}-600`}>{health}</span>
      </div>
    </div>
  );
}
