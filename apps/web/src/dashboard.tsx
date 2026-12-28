import { useEffect, useState, type MouseEvent } from 'react';
import {
  providers, type DashboardCost, type DashboardScope, type DashboardSummary, type Workflow,
} from '@agentflow/shared';
import { duration, shortId } from './history.js';
import { Icon } from './icons.js';
import { useCatalog } from './models.js';
import './dashboard.css';

const scopes = { examples: 'Demo examples', demo: 'My Demo', live: 'Live' };
const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const eventTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' });
const dayLabel = (iso: string) => date.format(new Date(iso));
const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;
const runs = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'run' : 'runs'}`;
type Activity = DashboardSummary['activity'];

function costLabel({ cost, coverage }: DashboardCost) {
  if (coverage === 'empty') return '—';
  if (cost === null) return 'Unknown';
  return `$${cost}${coverage === 'partial' ? ' partial' : ''}`;
}

function Indicators({ data }: { data: DashboardSummary }) {
  const { completed, failed, successRate, averageDurationMs, waiting } = data;
  return <section className="dash-kpis" aria-label="Run metrics">
    <article className="panel"><span><Icon name="play" />Total runs</span>
      <strong>{data.runs.toLocaleString('en-US')}</strong><small>Last 30 days · UTC</small></article>
    <article className="panel"><span><Icon name="check" />Success rate</span>
      <strong>{successRate === null ? '—' : `${(successRate * 100).toFixed(1)}%`}</strong>
      <small>{completed} completed · {failed} failed</small></article>
    <article className="panel"><span><Icon name="clock" />Avg. duration</span>
      <strong>{averageDurationMs === null ? '—' : duration(Math.round(averageDurationMs))}</strong>
      <small>Completed &amp; failed runs</small></article>
    <article className="panel"><span><Icon name="approval" />Waiting now</span>
      <strong>{waiting}</strong><small>Awaiting approval · all dates</small></article>
  </section>;
}

// Keep every date and hour reachable without having to hit a small cell.
export function bucket(position: number, length: number) {
  return Math.min(length - 1, Math.max(0, Math.floor(position * length)));
}

function Dates({ days }: { days: Activity }) {
  return <div className="plot-dates" aria-hidden="true">
    {[0, 6, 12, 17, 23, 29].map(i =>
      <span key={i} style={{ gridColumn: i + 1 }}>{dayLabel(days[i].date)}</span>)}
  </div>;
}

function RunChart({ days }: { days: Activity }) {
  const [index, select] = useState(days.length - 1);
  const peak = Math.max(4, ...days.map(day => day.runs));
  const ceiling = Math.ceil(peak / 4) * 4;
  const points = days.map((d, i) => ({ x: (i + .5) * 20, y: 200 - 200 * d.runs / ceiling }));
  const path = points.map(({ x, y }, i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  const selected = points[index];
  const label = `${dayLabel(days[index].date)} · ${runs(days[index].runs)}`;
  function inspect(event: MouseEvent) {
    const box = event.currentTarget.getBoundingClientRect();
    select(bucket((event.clientX - box.left) / box.width, days.length));
  }
  return <section className="panel daily">
    <div className="dash-heading"><h2>Run activity</h2>
      <div className="day-step">
        <button aria-label="Previous day" disabled={!index} onClick={() => select(index - 1)}><Icon name="back" /></button>
        <output>{label}</output>
        <button aria-label="Next day" disabled={index === days.length - 1} onClick={() => select(index + 1)}><Icon name="arrow" /></button>
      </div>
    </div>
    <p className="dash-caption">{dayLabel(days[0].date)} – {dayLabel(days[29].date)} · 30 days UTC</p>
    <div className="plot">
      <div className="y-axis" aria-hidden="true">{[4, 3, 2, 1, 0].map(n => <span key={n}>{n * ceiling / 4}</span>)}</div>
      <div role="slider" aria-label="Activity by day" tabIndex={0} aria-valuemin={1} aria-valuemax={days.length}
        aria-valuenow={index + 1} aria-valuetext={label} onMouseMove={inspect} onClick={inspect}
        onKeyDown={event => {
          const next = new Map([
            ['Home', 0], ['End', days.length - 1], ['ArrowRight', index + 1], ['ArrowUp', index + 1],
            ['ArrowLeft', index - 1], ['ArrowDown', index - 1],
          ]).get(event.key);
          if (next === undefined) return;
          event.preventDefault();
          select(Math.max(0, Math.min(next, days.length - 1)));
        }}>
        <svg viewBox="0 0 600 200" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id="daily-fill" x1="0" x2="0" y1="0" y2="1">
            <stop stopColor="#9977ff" stopOpacity=".44" /><stop offset="1" stopColor="#9977ff" stopOpacity=".02" />
          </linearGradient></defs>
          {[0, 50, 100, 150, 200].map(y => <path key={y} d={`M0 ${y}h600`} stroke="#323443" strokeDasharray="4 4" />)}
          <path d={`${path} L590 200 H10 Z`} fill="url(#daily-fill)" />
          <path d={path} fill="none" stroke="#ab92ff" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          <path d={`M${selected.x} 0v200`} stroke="#c9bcff" strokeDasharray="4 4" />
        </svg>
        <i style={{ left: `${selected.x / 6}%`, top: `${selected.y / 2}%` }} />
      </div>
      <Dates days={days} />
    </div>
  </section>;
}

function Heatmap({ days }: { days: Activity }) {
  const [index, selectDay] = useState(days.length - 1);
  const [hour, selectHour] = useState(() => Math.max(0, days[index].hours.findIndex(n => n > 0)));
  const day = days[index];
  const peak = Math.max(...days.flatMap(d => d.hours));
  function inspect(event: MouseEvent) {
    const box = event.currentTarget.getBoundingClientRect();
    selectDay(bucket((event.clientX - box.left) / box.width, days.length));
    selectHour(bucket((event.clientY - box.top) / box.height, 24));
  }
  return <section className="panel heat">
    <div className="dash-heading"><h2>Hourly heatmap</h2><span>Runs · UTC</span></div>
    <div className="heat-controls">
      <select aria-label="Heatmap date" value={index} onChange={event => selectDay(Number(event.target.value))}>
        {days.map((d, i) => <option key={d.date} value={i}>{dayLabel(d.date)}</option>)}
      </select>
      <select aria-label="Heatmap hour UTC" value={hour} onChange={event => selectHour(Number(event.target.value))}>
        {day.hours.map((_, i) => <option key={i} value={i}>{hourLabel(i)}</option>)}
      </select>
      <output>{runs(day.hours[hour])}</output>
    </div>
    <div className="plot">
      <div className="y-axis" aria-hidden="true">{[0, 6, 12, 18, 23].map(h =>
        <span key={h} style={{ gridRow: h + 1 }}>{hourLabel(h).slice(0, 2)}</span>)}</div>
      <div className="cells" aria-hidden="true" onMouseMove={inspect} onClick={inspect}>
        {days.map((d, x) => d.hours.map((count, y) => <i key={`${x}-${y}`}
          data-level={count ? Math.ceil(count * 4 / peak) : 0} data-selected={index === x && hour === y} />))}
      </div>
      <Dates days={days} />
    </div>
    {peak ? <div className="heat-key">0 <i data-level="0" />
      {Array.from({ length: Math.min(peak, 4) }, (_, i) =>
        <i key={i} data-level={Math.ceil((i + 1) * 4 / Math.min(peak, 4))} />)} {peak}
    </div> : <p className="dash-caption">No runs in this period.</p>}
  </section>;
}

const colors = ['#a78bfa', '#52d9bd', '#65adff', '#feb876', '#ec91ce', '#868ca5'];

function Costs({ data }: { data: DashboardSummary }) {
  const { costs, scope } = data;
  const rows = [...data.providers].sort((a, b) => Number(b.cost) - Number(a.cost));
  const total = Number(costs.cost);
  return <section className="panel spend">
    <div className="dash-heading"><h2>Provider costs</h2>
      <a href={scope === 'examples' ? '#usage' : `#usage/${scope}`}>Usage &amp; Costs <Icon name="arrow" size={15} /></a>
    </div>
    <div className="spend-total">
      {total > 0 && <svg viewBox="0 0 100 100" aria-hidden="true">
        {rows.map((row, i) => {
          const share = Number(row.cost) / total * 100;
          const offset = rows.slice(0, i).reduce((sum, p) => sum + Number(p.cost), 0) / total * 100;
          return share > 0 && <circle key={row.kind ?? 'unbound'} cx="50" cy="50" r="41" pathLength="100"
            fill="none" stroke={colors[i]} strokeWidth="14" strokeDasharray={`${share} 100`} strokeDashoffset={-offset} />;
        })}
      </svg>}
      <div><span>{data.simulated ? 'Demo · Simulated costs' : 'Live · USD'}</span>
        <strong>{costLabel(costs)}</strong>
        <small>{costs.steps} model steps{costs.unpriced > 0 && ` · ${costs.unpriced} unpriced`}</small>
      </div>
    </div>
    {!rows.length && <p className="dash-caption">No model steps in this period.</p>}
    <ul>{rows.map((row, i) => <li key={row.kind ?? 'unbound'}>
      <i style={{ background: colors[i] }} />{row.kind ? providers[row.kind] : 'Unbound'}
      <b>{costLabel(row)}</b>
    </li>)}</ul>
  </section>;
}

function AgentList({ agents }: Pick<DashboardSummary, 'agents'>) {
  const { catalog, refresh } = useCatalog();
  const [all, expand] = useState(false);
  return <>
    {catalog === null && <p role="alert">Agent names unavailable. <button onClick={refresh}>Retry</button></p>}
    <ol>{agents.slice(0, all ? agents.length : 5).map(row => {
      const demo = catalog?.demo.agents.find(agent => agent.id === row.agentId);
      const agent = demo ?? catalog?.agents.find(agent => agent.id === row.agentId);
      return <li key={row.agentId}>
        <span className="tile" style={{ color: demo?.color }}><Icon name={demo?.icon ?? 'agent'} /></span>
        <div><strong dir="auto">{agent?.name ?? (catalog === undefined ? 'Loading…' : 'Unknown agent')}</strong>
          <small>{demo ? demo.model : row.agentId}</small></div>
        <b>{runs(row.runs)}</b>
      </li>;
    })}</ol>
    {agents.length > 5 && <button className="more" aria-expanded={all} onClick={() => expand(!all)}>
      {all ? 'Show fewer' : `Show all ${agents.length} agents`}
    </button>}
  </>;
}

function Feed({ events, workflows }: { events: DashboardSummary['events']; workflows: Workflow[] }) {
  const names = new Map(workflows.map(item => [item.id, item.name]));
  const [all, expand] = useState(false);
  return <section className="panel feed">
    <div className="dash-heading"><h2>Latest events</h2><span>Last 30 days · UTC</span></div>
    {!events.length && <p className="dash-caption">No events in this period.</p>}
    <ul>{events.slice(0, all ? events.length : 5).map(({ executionId, workflowId, status, at, seq }) =>
      <li key={`${executionId}-${seq}`}>
        <span className="run-status" data-status={status}>{status}</span>
        <a href={`#workflows/${workflowId}`} dir="auto">{names.get(workflowId) ?? `Workflow ${shortId(workflowId)}`}</a>
        <a href={`#executions/${executionId}`}>Run {shortId(executionId)} <Icon name="external" size={14} /></a>
        <div>{['approved', 'rejected', 'waiting'].includes(status) &&
          <a href={`#approvals/${executionId}`}>{status === 'waiting' ? 'Review' : 'Decision'}</a>}</div>
        <time dateTime={at}>{dayLabel(at)} · {eventTime.format(new Date(at))}</time>
      </li>)}</ul>
    {events.length > 5 && <button className="more" aria-expanded={all} onClick={() => expand(!all)}>
      {all ? 'Show fewer' : `Show all ${events.length} events`}
    </button>}
  </section>;
}

export function DashboardWidgets({ data, workflows, refresh }: {
  data: DashboardSummary; workflows: Workflow[]; refresh: () => void;
}) {
  return <>
    <div className="queue" role="group" aria-label="Current queue">
      <span>{data.queue.queued} queued</span><span>{data.queue.running} running</span>
      <button onClick={refresh} aria-label="Refresh dashboard"><Icon name="refresh" /></button>
    </div>
    <Indicators data={data} />
    <div className="dash-grid">
      <RunChart days={data.activity} />
      <Costs data={data} />
      <Heatmap days={data.activity} />
      <section className="panel ranking">
        <div className="dash-heading"><h2>Top agents</h2><span>By runs</span></div>
        {data.agents.length ? <AgentList agents={data.agents} /> : <p className="dash-caption">No agent activity in this period.</p>}
      </section>
    </div>
    <Feed events={data.events} workflows={workflows} />
  </>;
}

function Summary({ workflows, scope }: { workflows: Workflow[]; scope: DashboardScope }) {
  const [data, setData] = useState<DashboardSummary | null>();
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion(n => n + 1);
  useEffect(() => {
    const request = new AbortController();
    let timer: number;
    async function load() {
      try {
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
        const response = await fetch(`/api/dashboard?scope=${scope}`, { signal });
        if (!response.ok) throw new Error();
        const next: DashboardSummary = await response.json();
        if (request.signal.aborted) return;
        if (next.scope !== scope || next.activity.length !== 30) throw new Error();
        setData(next);
        if (next.queue.queued || next.queue.running) timer = window.setTimeout(load, 2000);
      } catch {
        if (!request.signal.aborted) setData(null);
      }
    }
    void load();
    window.addEventListener('focus', refresh);
    return () => {
      request.abort();
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [scope, version]);
  if (data === undefined) return <p className="dash-message" role="status">Loading dashboard…</p>;
  if (data === null) return <p className="dash-message" role="alert">Dashboard unavailable.{' '}
    <button onClick={() => { setData(undefined); refresh(); }}>Retry</button></p>;
  return <DashboardWidgets data={data} workflows={workflows} refresh={refresh} />;
}

export function Dashboard({ workflows }: { workflows: Workflow[] }) {
  const [scope, setScope] = useState<DashboardScope>('examples');
  return <div className="dashboard">
    <div className="switcher" role="group" aria-label="Dashboard history">
      {(Object.keys(scopes) as DashboardScope[]).map(key =>
        <button key={key} aria-pressed={key === scope} onClick={() => setScope(key)}>{scopes[key]}</button>)}
    </div>
    <Summary key={scope} workflows={workflows} scope={scope} />
  </div>;
}
