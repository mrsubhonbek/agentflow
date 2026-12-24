import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { HealthReport } from '@agentflow/shared';
import './style.css';

function App() {
  const [status, setStatus] = useState<HealthReport['status'] | 'checking'>('checking');

  useEffect(() => {
    fetch('/api/health')
      .then(async (response) => {
        const report: HealthReport = await response.json();
        setStatus(response.ok ? report.status : 'unavailable');
      })
      .catch(() => setStatus('unavailable'));
  }, []);

  return (
    <main>
      <p>Local demo</p>
      <h1>AgentFlow</h1>
      <p role="status">
        {status === 'checking' && 'Checking services…'}
        {status === 'ok' && 'PostgreSQL and Redis connected.'}
        {status === 'unavailable' && 'Services unavailable. Reload to check again.'}
      </p>
      <a href="/api/health">API health</a>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
