import { useState, useEffect, useRef, useCallback } from 'react';
import { api } from '../api';

// 'paused' is intentionally NOT terminal: the poller keeps polling so the
// UI stays live (and shows auto-resume) while a run is paused.
const TERMINAL = ['completed', 'error', 'interrupted', 'stopped'];

// Polls the full run snapshot every second until the run is terminal.
// The run's items[] is pre-allocated and mutated in place by the server,
// so rows must be re-read whole each tick (a tail-only ?since= cursor
// would never observe in-place status/label/dest changes). Run JSON is
// small for a local single-user tool; the spec accepts this rewrite cost.
export function useRunPolling(runId) {
  const [run, setRun] = useState(null);
  const aliveRef = useRef(false);

  // Manual refetch for destructive actions on a terminal (non-polling) run.
  const refetch = useCallback(async () => {
    if (!runId) return;
    try {
      const { data } = await api.getRun(runId);
      setRun(data);
    } catch {
      /* transient: next user action / poll will recover */
    }
  }, [runId]);

  useEffect(() => {
    if (!runId) {
      setRun(null);
      return;
    }
    aliveRef.current = true;
    let timer;

    async function tick() {
      try {
        const { data } = await api.getRun(runId);
        if (!aliveRef.current) return;
        setRun(data);
        if (!TERMINAL.includes(data.status)) timer = setTimeout(tick, 1000);
      } catch (e) {
        if (aliveRef.current) timer = setTimeout(tick, 2000); // transient: back off
      }
    }

    tick();
    return () => {
      aliveRef.current = false;
      clearTimeout(timer);
    };
  }, [runId]);

  return { run, refetch };
}
