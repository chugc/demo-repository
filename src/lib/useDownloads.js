import { useEffect, useState } from 'react';
import * as engine from './downloadEngine.js';

export function useDownloads() {
  const [state, setState] = useState(() => engine.getState());

  useEffect(() => {
    const unsub = engine.subscribe((s) => setState({ tasks: s.tasks, settings: s.settings }));
    const stop = engine.startEngine();
    // Keep local state fresh on mount in case the engine advanced while unmounted.
    setState(engine.getState());
    return () => {
      unsub();
      stop();
    };
  }, []);

  const tasks = state.tasks || [];
  const runningTasks = tasks.filter((t) => t.status === 'running' || t.status === 'connecting');
  const totalSpeed = runningTasks.reduce((sum, t) => sum + (t.speed || 0), 0);
  const activeCount = tasks.filter((t) => ['running', 'connecting', 'queued', 'paused'].includes(t.status)).length;
  const completedCount = tasks.filter((t) => t.status === 'complete').length;
  const totalDownloaded = tasks.reduce((sum, t) => sum + (t.downloaded || 0), 0);

  return {
    tasks,
    settings: state.settings || engine.DEFAULT_SETTINGS,
    runningTasks,
    totalSpeed,
    activeCount,
    completedCount,
    totalDownloaded,
    ...engine,
  };
}
