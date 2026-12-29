import { useRef, useState } from 'react';
import { providers, summarize, summarizeDemo, summarizeHistory, type HistoryRun, type Provider, type UsageStep } from '@agentflow/shared';
import { duration, More, shortId, useHistory } from './history.js';
import { Icon } from './icons.js';
import { useCatalog } from './models.js';
import './usage.css';

type Scope = 'examples' | 'demo' | 'live';
const number = (n: number) => n.toLocaleString('en-US');
type Summary = ReturnType<typeof summarize>;
function tokens({ value, missing }: Summary['total']) {
  return value === null ? 'Unknown' : `${BigInt(value).toLocaleString('en-US')}${missing ? ' partial' : ''}`;
}

function cost(s: Summary) {
  if (s.cost === null) return 'Cost unknown';
  const source = s.estimate === null ? 'reported' : s.actual === null ? 'estimated' : 'reported + estimated';
  return `$${s.cost} ${s.unpriced ? 'partial · ' : ''}${source}`;
}

type RunData = Pick<HistoryRun, 'live' | 'usage' | 'example'>;
export function usageLine({ live, usage }: RunData) {
  if (!usage.length) return 'No model steps started';
  if (!live) {
    const demo = summarizeDemo(usage);
    return `${number(demo.total)} tokens · $${demo.cost} simulated`;
  }
  const s = summarize(usage);
  return `${tokens(s.total)} tokens · ${cost(s)}`;
}

function Breakdown({ steps, byNode = false }: { steps: UsageStep[]; byNode?: boolean }) {
  const groups = new Map<string, UsageStep[]>();
  for (const step of steps) {
    const key = byNode ? step.nodeId : JSON.stringify([step.kind, step.model]);
    const group = groups.get(key) ?? [];
    group.push(step);
    groups.set(key, group);
  }
  return <ul className="meter-list">
    {Array.from(groups, ([key, group]) => {
      const { kind, model, nodeId, provider } = group[0];
      if (group[0].demo) {
        const demo = summarizeDemo(group);
        return <li key={key}>
          <div><b>{model ?? 'Unbound Demo'}</b>
            <span>{kind && `${providers[kind]} · `}{byNode ? nodeId : `${demo.steps} model steps`}</span>
          </div>
          <div><b>{number(demo.total)} tokens</b><span>Input {number(demo.input)} · Output {number(demo.output)}</span></div>
          <div><b>${demo.cost} simulated</b><span>{byNode ? duration(group[0].durationMs) : 'No charges'}</span></div>
        </li>;
      }
      const s = summarize(group);
      return <li key={key}>
        <div><b>{model ?? 'Unknown model'}</b>
          <span>{kind && providers[kind]} · {byNode ? `${provider} / ${nodeId}` : `${s.steps} ${s.steps === 1 ? 'step' : 'steps'}`}</span></div>
        <div><b>{tokens(s.total)} tokens</b><span>Input {tokens(s.input)} · Output {tokens(s.output)}</span></div>
        <div><b>{cost(s)}</b>
          {s.actual !== null && s.estimate !== null && <span>Reported ${s.actual} · Estimated ${s.estimate}</span>}
          <span>{s.unpriced ? `${s.unpriced} unpriced` : 'USD'}{s.total.missing > 0 && ` · ${s.total.missing} missing totals`}</span>
        </div>
      </li>;
    })}
  </ul>;
}

export function RunUsage(run: RunData) {
  return <section className="panel run-usage">
    <div className="panel-title"><h2>{run.live ? 'Live usage & costs' : 'Demo · Simulated costs'}</h2>
      <a href={run.example ? '#usage' : run.live ? '#usage/live' : '#usage/demo'}>All runs <Icon name="arrow" /></a></div>
    <p>{usageLine(run)}{!run.live && <span className="simulation">Simulation · No charges</span>}</p>
    {run.usage.length > 0 && <Breakdown steps={run.usage} byNode />}
  </section>;
}

function Metrics({ items, scope }: { items: HistoryRun[]; scope: Scope }) {
  const { runs, statuses, activity, live: s, demo, activeMs } = summarizeHistory(items, scope);
  const days = activity.slice(-30);
  const peak = Math.max(...days.map(d => d.runs));
  return <section className="metrics" aria-label={scope === 'live' ? 'Live usage' : 'Demo · Simulated costs'}>
    <article className="panel"><span>{scope === 'examples' ? 'Example runs' : 'My runs'}</span><strong>{runs}</strong>
      <small>{activity.length} active days · {duration(activeMs)} active</small>
      {days.length > 0 && <div className="activity" aria-label="Runs per active day, last 30 active days">
        {days.map(day => <i key={day.date} title={`${day.date} · ${day.runs} runs`} style={{ height: `${day.runs / peak * 100}%` }} />)}
      </div>}</article>
    <article className="panel"><span>Completed</span><strong>{statuses.completed}</strong>
      <small>{statuses.failed} failed · {statuses.waiting} waiting · {statuses.running + statuses.queued} active</small></article>
    {demo && <>
      <article className="panel"><span>Demo tokens</span><strong>{number(demo.total)}</strong>
        <small>Input {number(demo.input)} · Output {number(demo.output)}</small></article>
      <article className="panel"><span>Demo · Simulated costs</span><strong>${demo.cost}</strong>
        <small>{demo.steps} model steps · No charges</small></article>
    </>}
    {s && <>
      <article className="panel"><span>Live tokens</span><strong>{s.steps ? tokens(s.total) : '—'}</strong>
        {s.steps > 0 && <small>Input {tokens(s.input)} · Output {tokens(s.output)}</small>}
        <small>{s.steps} model steps · {s.total.missing} missing totals</small></article>
      <article className="panel"><span>{s.unpriced && s.cost !== null ? 'Partial cost' : 'Model cost'} · USD</span>
        <strong>{s.cost !== null ? `$${s.cost}` : s.steps ? 'Unknown' : '—'}</strong>
        <small>
          {s.actual !== null && `Reported $${s.actual} · `}{s.estimate !== null && `Estimated $${s.estimate} · `}
          {s.steps ? `${s.unpriced} unpriced` : 'No live model steps'}</small>
      </article>
    </>}
  </section>;
}

export function Usage({ initial = 'examples' }: { initial?: Scope }) {
  const { examples, user } = useHistory();
  const [scope, setScope] = useState<Scope>(initial);
  const activeScope = useRef<HTMLButtonElement>(null);
  const [limit, setLimit] = useState(15);
  const source = scope === 'examples' ? examples : user;
  const items = source.items?.filter(r => scope === 'examples' || Boolean(r.live) === (scope === 'live'));
  const steps = items?.flatMap(r => r.usage);
  const overview = <>
    <div className="scope-bar">
      <div className="switcher">
        {(['examples','demo','live'] as const).map(key =>
          <button key={key} ref={scope === key ? activeScope : undefined} aria-pressed={scope === key}
            onClick={() => { setScope(key); setLimit(15); }}>
            {key === 'examples' ? 'Demo examples' : key === 'demo' ? 'My Demo' : 'Live'}
          </button>)}
      </div>
    </div>
    {source.error ? <p role="alert">Usage unavailable. <button onClick={() => {
      activeScope.current?.focus();
      source.refresh();
    }}>Retry</button></p>
      : items ? <Metrics items={items} scope={scope} /> : <p role="status">Loading usage…</p>}
  </>;
  return <main className="container usage">
    <div className="page-title"><h1>Usage &amp; Costs</h1>
      {scope === 'live' && <a className="secondary" href="#settings"><Icon name="settings" />Set rates</a>}</div>
    <p>{scope === 'live' ? 'Tokens come from providers. Costs are reported in USD or estimated from saved rates.'
      : 'Demo tokens and costs are simulated. No charges or provider rates apply. These figures are excluded from Live usage.'}</p>
    {overview}
    {!source.error && steps && items && <>
      <section className="panel">
        <div className="panel-title"><h2>{scope === 'live' ? 'Live model usage' : 'Demo · Simulated costs'}</h2><span>By provider and model</span></div>
        {steps.length ? <Breakdown steps={steps} /> : <p>No model steps yet.</p>}
      </section>
      {scope === 'live' && <p>Steps include failed and interrupted attempts. Partial figures include known values only.
        Missing data is not counted as zero.</p>}
      <section className="panel">
        <div className="panel-title"><h2>Usage by run</h2><a href="#executions">Executions <Icon name="arrow" /></a></div>
        {items.length ? <ul>{items.slice(0, limit).map(run => <li key={run.id}>
          <a className="usage-run" href={`#executions/${run.id}`}>
            <div><b>{run.name}</b><span>{run.rerunOf && 'Rerun · '}{run.live ? 'Live' : 'Demo'} · {shortId(run.id)} · {run.status}</span></div>
            <span>{usageLine(run)}</span><Icon name="next" /></a>
        </li>)}</ul> : <p>No runs yet.</p>}
        <More total={items.length} shown={limit} next={() => setLimit(limit + 20)} />
      </section>
    </>}
  </main>;
}

function RateForm({ provider }: { provider: Provider }) {
  const [rates, setRates] = useState(provider.rates);
  const [input, setInput] = useState(String(rates?.input ?? ''));
  const [output, setOutput] = useState(String(rates?.output ?? ''));
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  async function save(clear = false) {
    setSaving(true);
    setNotice('');
    setError('');
    const next = clear ? null : { input: Number(input), output: Number(output) };
    try {
      const response = await fetch(`/api/providers/${provider.id}/rates`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: provider.model, rates: next }), signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error();
      setRates(next);
      if (clear) { setInput(''); setOutput(''); }
      setNotice(clear ? 'Rates cleared.' : 'Rates saved.');
    } catch { setError('Could not confirm changes. Reload and check the model and rates.'); }
    finally { setSaving(false); }
  }
  const amount = { type: 'number', required: true, min: 0, max: 1000000, step: 0.000001, placeholder: 'Not set' };
  return <form className="panel model-form" onSubmit={e => { e.preventDefault(); void save(); }}>
    <h2>{provider.name}</h2><p>{providers[provider.kind]} · {provider.model}</p>
    <fieldset disabled={saving} onChange={() => { setNotice(''); setError(''); }}>
      <label>Input · USD per 1M tokens<input {...amount} value={input} onChange={e => setInput(e.target.value)} /></label>
      <label>Output · USD per 1M tokens<input {...amount} value={output} onChange={e => setOutput(e.target.value)} /></label>
      <footer>
        {rates && <button className="secondary" type="button" onClick={() => save(true)}>Clear rates</button>}
        <button className="primary" type="submit">{saving ? 'Saving…' : 'Save rates'}</button>
      </footer>
      {notice && <p className="saved" role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  </form>;
}

export function CostSettings() {
  const { catalog, refresh } = useCatalog();
  const heading = useRef<HTMLHeadingElement>(null);
  return <main className="container models">
    <div className="page-title"><h1 ref={heading} tabIndex={-1}>Settings</h1><a className="secondary" href="#usage">Usage &amp; Costs <Icon name="arrow" /></a></div>
    <h2>Model rates</h2>
    <p>Set both rates to estimate costs when a provider reports tokens but no USD amount.
      New runs and reruns use these rates. Existing runs keep their original rates.</p>
    <p className="mode-note">No default prices. Changing a configuration’s model clears its rates.</p>
    {catalog === undefined && <p role="status">Loading settings…</p>}
    {catalog === null && <p role="alert">Settings unavailable. <button onClick={() => {
      heading.current?.focus();
      refresh();
    }}>Retry</button></p>}
    {catalog && (catalog.providers.length ? <div className="model-grid rates">
      {catalog.providers.map(p => <RateForm key={p.id} provider={p} />)}
    </div> : <section className="panel empty"><h2>No providers configured</h2>
      <a className="secondary" href="#providers">Set up AI Providers <Icon name="arrow" /></a></section>)}
  </main>;
}
