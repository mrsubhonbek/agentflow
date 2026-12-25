import { useEffect, useState } from 'react';
import { blocks, canResume, isActive, type Execution } from '@agentflow/shared';
import { eventText, launch, stepEvents, useExecution } from './execution.js';
import { Icon } from './icons.js';
import './executions.css';

const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'medium' });

function History() {
  const [items, setItems] = useState<Execution[]>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
        const response = await fetch('/api/executions', { signal });
        if (!response.ok) throw new Error();
        const rows: Execution[] = await response.json();
        if (request.signal.aborted) return;
        setItems(rows);
        setError(false);
        if (rows.some(row => canResume(row.status))) timer = window.setTimeout(refresh, 2000);
      } catch {
        if (!request.signal.aborted) setError(true);
      }
    }
    void refresh();
    return () => { request.abort(); window.clearTimeout(timer); };
  }, []);

  return (
    <>
      <div className="page-title"><h1>Executions</h1><a href="#workflows" className="secondary">Workflows <Icon name="arrow" /></a></div>
      {error && <p role="alert">Could not refresh history. <button onClick={() => location.reload()}>Retry</button></p>}
      {!items && !error && <p role="status">Loading executions…</p>}
      {items && (items.length ? (
        <section className="panel">
          <div className="panel-title"><h2>Run history</h2><span>Newest first</span></div>
          <ul>{items.map(run => (
            <li key={run.id}>
              <a className="run-row" href={`#executions/${run.id}`}>
                <span className="tile"><Icon name={run.rerunOf ? 'history' : 'play'} /></span>
                <div><strong>{run.name}</strong><small>{run.rerunOf && 'Rerun · '}{run.live ? 'Live' : 'Demo'} · {run.id.slice(0, 8)}</small></div>
                <time dateTime={run.createdAt}>{date.format(new Date(run.createdAt))}</time>
                <span className="run-status" data-status={run.status}>{run.status}</span>
                <Icon name="next" size={16} />
              </a>
            </li>
          ))}</ul>
        </section>
      ) : (
        <section className="panel empty">
          <div className="empty-art"><Icon name="history" size={26} /></div>
          <h2>No executions yet</h2><p>Run a saved workflow to see its results here.</p>
        </section>
      ))}
    </>
  );
}

function Detail({ id }: { id: string }) {
  const { run, notice, reconnect } = useExecution(id);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  async function rerun() {
    if (run?.live && !window.confirm('Run this snapshot with live providers and tools again? This may incur charges.')) return;
    setStarting(true);
    setError('');
    const result = await launch(id, undefined, run?.live);
    if ('id' in result) {
      if (location.hash === `#executions/${id}`) location.hash = `executions/${result.id}`;
    } else setError(result.message);
    setStarting(false);
  }
  const connection = <p role="status">{notice || 'Loading execution…'} {reconnect && <button onClick={reconnect}>Retry</button>}</p>;
  if (!run) return connection;
  const steps = stepEvents(run);
  const streams = new Map<string, string>();
  for (const e of run.events) {
    if (e.status === 'delta') streams.set(e.nodeId, (streams.get(e.nodeId) ?? '') + e.message);
  }
  const byId = new Map(run.graph.nodes.map(node => [node.id, node]));
  const ordered = [...steps.keys(), ...run.graph.nodes.filter(node => !steps.has(node.id)).map(node => node.id)];
  const last = run.events.at(-1);
  return (
    <>
      <a className="back" href="#executions"><Icon name="back" />Executions</a>
      <div className="page-title">
        <h1>{run.name}</h1>
        <button className="primary" disabled={starting || isActive(run.status)} onClick={rerun}>
          <Icon name="history" />{starting ? 'Starting…' : 'Rerun snapshot'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="run-meta">
        <span>{run.live ? 'Live run' : 'Demo'}</span>
        <span className="run-status" data-status={run.status}>{run.status}</span>
        <time dateTime={run.createdAt}>{date.format(new Date(run.createdAt))}</time>
        <code>{run.id.slice(0, 8)}</code>
        {run.rerunOf && <a href={`#executions/${run.rerunOf}`}>Rerun of {run.rerunOf.slice(0, 8)}</a>}
        <a href={`#workflows/${run.workflowId}`}>Open workflow <Icon name="external" size={14} /></a>
      </div>
      {notice && connection}
      {[...streams].map(([id, text]) => ['running','calling'].includes(steps.get(id)?.status ?? '') &&
        <section className="panel output-stream" key={id}><h3>{byId.get(id)?.data.label} · Streaming</h3>{text}</section>)}
      {run.status === 'waiting' && <p className="waiting-note">Waiting for human approval.
        {' '}<a href={`#approvals/${id}`}>Review requests →</a></p>}
      {run.events.filter(event => event.status === 'approved' || event.status === 'rejected').map(event => (
        <p className="decision-note" key={event.seq}>
          <span className="run-status" data-status={event.status}>{event.status}</span>
          {byId.get(event.nodeId!)?.data.label} · {date.format(new Date(event.at))}
          <a href={`#approvals/${id}`}>Decision history</a>
        </p>
      ))}
      {last?.nodeId === null && last.message && <p role="alert">{last.message}</p>}
      <section className="panel">
        <div className="panel-title"><h2>Execution trace</h2><span>{ordered.length} blocks</span></div>
        {ordered.map(nodeId => {
          const node = byId.get(nodeId)!;
          const step = steps.get(nodeId);
          const status = step?.status ?? 'pending';
          const result = step?.nodeId ? step.result : null;
          return (
            <details className="trace-step" key={nodeId}>
              <summary>
                <span className="tile"><Icon name={node.type} /></span>
                <div><strong>{node.data.label}</strong><small>{blocks[node.type].title}</small></div>
                <span className="preview">{step && eventText(step)}</span>
                <span className="run-status" data-status={status}>{status}</span>
                <Icon name="next" size={15} />
              </summary>
              <section>
                <h3>Snapshot settings</h3><pre>{JSON.stringify(node.data.config, null, 2)}</pre>
                {run.models && Object.hasOwn(run.models.bindings, nodeId) &&
                  <pre>{JSON.stringify(run.models.bindings[nodeId], null, 2)}</pre>}
                {run.models?.tools && Object.hasOwn(run.models.tools, nodeId) &&
                  <pre>{JSON.stringify(run.models.tools[nodeId], null, 2)}</pre>}
                {result && <><h3>Result</h3><pre>{JSON.stringify(result, null, 2)}</pre></>}
              </section>
            </details>
          );
        })}
      </section>
    </>
  );
}

export function Executions({ id }: { id?: string }) {
  return <main className="container executions">{id ? <Detail id={id} /> : <History />}</main>;
}
