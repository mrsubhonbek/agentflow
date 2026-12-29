import { useState } from 'react';
import { blocks, detailHistory, isActive, type HistoryRun } from '@agentflow/shared';
import { RunUsage, usageLine } from './usage.js';
import { duration, More, shortId, useHistory } from './history.js';
import { eventText, launch, stepEvents, useExecution } from './execution.js';
import { Replay } from './replay-page.js';
import { Icon } from './icons.js';
import './executions.css';

const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'medium' });

function RunList({ items, examples }: { items: HistoryRun[]; examples: boolean }) {
  const [limit, setLimit] = useState(examples ? 15 : 5);
  const [status, setStatus] = useState('');
  const rows = items.filter(r => !status || r.status === status);
  return (
    <section className="panel run-list">
      <div className="panel-title">
        <h2>{examples ? 'Demo examples' : 'My runs'} <span>· {items.length}</span></h2>
        <select aria-label={examples ? 'Example status' : 'My run status'} value={status}
          onChange={event => setStatus(event.target.value)}>
          <option value="">All statuses</option>
          {['waiting', 'completed', 'failed', 'running', 'queued'].map(value =>
            <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)} · {items.filter(r => r.status === value).length}</option>)}
        </select>
      </div>
      {!rows.length && <p className="no-decisions" role="status">{status ? 'No matching runs.'
        : examples ? 'No Demo examples available.' : 'Run a saved workflow to see its results here.'}</p>}
      <ul>{rows.slice(0, limit).map(run => (
        <li key={run.id}>
          <a className="run-row" href={`#executions/${run.id}`}>
            <span className="tile"><Icon name={run.rerunOf ? 'history' : 'play'} /></span>
            <div><strong>{run.name}</strong>
              <small>{run.rerunOf && 'Rerun · '}{run.live ? 'Live' : 'Demo'} · {shortId(run.id)} · {duration(run.durationMs)}</small>
              <small className="usage-line">{usageLine(run)}</small>
            </div>
            <time dateTime={run.createdAt}>{date.format(new Date(run.createdAt))}</time>
            <span className="run-status" data-status={run.status}>{run.status}</span>
            <Icon name="next" size={16} />
          </a>
        </li>
      ))}</ul>
      <More shown={limit} total={rows.length} next={() => setLimit(limit + 20)} />
    </section>
  );
}

function History() {
  const { examples, user } = useHistory();
  const [view, setView] = useState('All');
  return <>
    <div className="page-title"><h1>Executions</h1><a href="#workflows" className="secondary">Workflows <Icon name="arrow" /></a></div>
    <div className="switcher">
      {['All', 'Demo examples', 'My runs'].map(label =>
        <button key={label} aria-pressed={view === label} onClick={() => setView(label)}>{label}</button>)}
    </div>
    <p className="scope-note">Examples are saved simulations. Running a workflow or rerunning a snapshot adds it to My runs.</p>
    {[examples, user].map(source => {
      const demo = source === examples;
      const label = demo ? 'Demo examples' : 'My runs';
      if (view !== 'All' && view !== label) return null;
      if (source.error) return <p key={label} role="alert">{label} unavailable. <button onClick={event => {
        event.currentTarget.closest('main')?.focus();
        source.refresh();
      }}>Retry</button></p>;
      if (!source.items) return <p key={label} role="status">Loading {label}…</p>;
      if (!demo && !source.items.length && view === 'All') return null;
      return <RunList key={label} items={source.items} examples={demo} />;
    })}
  </>;
}

function Detail({ id, replay }: { id: string; replay: boolean }) {
  const { run, notice, reconnect, missing } = useExecution(id, !replay);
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
  const connection = <p role={missing || reconnect ? 'alert' : 'status'}>
    {notice || 'Loading execution…'} {reconnect && <button onClick={event => {
      event.currentTarget.closest('main')?.focus();
      reconnect();
    }}>Retry</button>}
  </p>;
  if (!run) return connection;
  if (replay) return <Replay run={run} />;
  const history = detailHistory(run);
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
        <a className="secondary replay-link" href={`#executions/${id}/replay`}><Icon name="play" />Replay</a>
        <button className="primary" disabled={starting || isActive(run.status)} onClick={rerun}>
          <Icon name="history" />{starting ? 'Starting…' : 'Rerun snapshot'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="run-meta">
        <span>{run.live ? 'Live run' : run.example ? 'Demo example' : 'My run · Demo'}</span>
        <span className="run-status" data-status={run.status}>{run.status}</span>
        <time dateTime={run.createdAt}>{date.format(new Date(run.createdAt))}</time>
        <code>{shortId(run.id)}</code>
        <span>{duration(history.durationMs)} elapsed · {duration(history.activeMs)} active</span>
        {run.rerunOf && <a href={`#executions/${run.rerunOf}`}>Rerun of {shortId(run.rerunOf)}</a>}
        <a href={`#workflows/${run.workflowId}`}>Open workflow <Icon name="external" size={14} /></a>
      </div>
      {notice && connection}
      {[...streams].map(([id, text]) => ['running','calling'].includes(steps.get(id)?.status ?? '') &&
        <section className="panel output-stream" key={id}><h3>{byId.get(id)?.data.label} · Streaming</h3>{text}</section>)}
      {run.status === 'waiting' && <p className="waiting-note">Waiting for human approval.
        {' '}<a href={`#approvals/${id}`}>Review requests →</a></p>}
      <RunUsage {...history} />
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
                {run.models?.demoTools && Object.hasOwn(run.models.demoTools, nodeId) &&
                  <pre>{JSON.stringify(run.models.demoTools[nodeId], null, 2)}</pre>}
                {result && <><h3>Result</h3><pre>{JSON.stringify(result, null, 2)}</pre></>}
              </section>
            </details>
          );
        })}
      </section>
    </>
  );
}

export function Executions({ id, replay = false }: { id?: string; replay?: boolean }) {
  return <main tabIndex={-1} className={`container executions${replay ? ' replay' : ''}`}>
    {id ? <Detail id={id} replay={replay} /> : <History />}
  </main>;
}
