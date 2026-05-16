import { useState, useEffect } from 'react';
import { api } from '../api';

const TERMINAL = ['completed', 'error', 'interrupted'];

// Polls the full run snapshot every second until the run is terminal.
// The run's items[] is pre-allocated and mutated in place by the server,
// so rows must be re-read whole each tick (a tail-only ?since= cursor
// would never observe in-place status/label/dest changes). Run JSON is
// small for a local single-user tool; the spec accepts this rewrite cost.
export function useRunPolling(runId) {
  const [run, setRun] = useState(null);

  useEffect(() => {
    if (!runId) {
      setRun(null);
      return;
    }
    let alive = true;
    let timer;

    async function tick() {
      try {
        const { data } = await api.getRun(runId);
        if (!alive) return;
        setRun(data);
        if (!TERMINAL.includes(data.status)) timer = setTimeout(tick, 1000);
      } catch (e) {
        if (alive) timer = setTimeout(tick, 2000); // transient: back off, retry
      }
    }

    tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [runId]);

  return run;
}
