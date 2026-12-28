import { useEffect, useState } from 'react';
import { isActive, type ApprovalEntry, type HistoryRun } from '@agentflow/shared';

// Keep the two collections independent. A failed example request must not
// hide a user's runs or turn an unavailable count into a zero.
export function useCollection<T extends ApprovalEntry | HistoryRun>(path: string) {
  const [items, setItems] = useState<T[]>();
  const [error, setError] = useState(false);
  const [version, setVersion] = useState(0);
  function refresh() { setVersion(n => n + 1); }
  useEffect(() => {
    const request = new AbortController();
    let timer: number;
    async function load() {
      try {
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
        const response = await fetch(path, { signal });
        if (!response.ok) throw new Error();
        const rows: T[] = await response.json();
        if (request.signal.aborted) return;
        setItems(rows);
        setError(false);
        // Waiting is stable until a decision. Only poll the changing collection.
        if (rows.some(row => 'status' in row && isActive(row.status))) timer = window.setTimeout(load, 2000);
      } catch {
        if (!request.signal.aborted) setError(true);
      }
    }
    void load();
    window.addEventListener('focus', refresh);
    return () => {
      request.abort();
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [path, version]);
  return { items, error, refresh, invalidate() { setItems(undefined); refresh(); } };
}

export function useHistory() {
  const examples = useCollection<HistoryRun>('/api/executions?examples=true');
  const user = useCollection<HistoryRun>('/api/executions');
  return { examples, user };
}

export function shortId(id: string) {
  // The example UUIDs share a prefix.
  return id.startsWith('af110300-b09a-461b-aece-') ? id.slice(-8) : id.slice(0, 8);
}

export function duration(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 3600000) return `${Math.floor(ms / 60000)} min ${Math.floor(ms / 1000) % 60} s`;
  return `${(ms / 3600000).toFixed(1)} h`;
}

export function More({ total, shown, next }: { total: number; shown: number; next: () => void }) {
  return total > shown && <button className="more" onClick={next}>
    Show more · {shown} of {total}
  </button>;
}
