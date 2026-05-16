import { useState, useEffect, useRef } from 'react';
import { api } from '../api';

const TERMINAL = ['completed', 'error', 'interrupted'];

// Loads a full snapshot once, then polls the incremental ?since= tail
// every second, appending new item rows until the run is terminal.
export function useRunPolling(runId) {
  const [run, setRun] = useState(null);
  const cursor = useRef(0);

  useEffect(() => {
    if (!runId) {
      setRun(null);
      return;
    }
    let alive = true;
    let timer;

    async function snapshot() {
      const { data } = await api.getRun(runId);
      if (!alive) return;
      cursor.current = data.items.length;
      setRun(data);
      if (!TERMINAL.includes(data.status)) timer = setTimeout(poll, 1000);
    }

    async function poll() {
      try {
        const { data } = await api.getRunItems(runId, cursor.current, 500);
        if (!alive) return;
        cursor.current += data.items.length;
        setRun((prev) => ({
          ...prev,
          status: data.status,
          phase: data.phase,
          counts: data.counts,
          passes: data.passes,
          categoryMap: data.categoryMap,
          error: data.error,
          items: prev ? [...prev.items, ...data.items] : data.items,
        }));
        if (!TERMINAL.includes(data.status)) timer = setTimeout(poll, 1000);
      } catch (e) {
        timer = setTimeout(poll, 2000); // transient: back off, keep trying
      }
    }

    snapshot();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [runId]);

  return run;
}
