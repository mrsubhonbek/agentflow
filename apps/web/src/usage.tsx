import { useEffect, useState } from 'react';
import { canResume, providers, summarize, type HistoryRun, type Provider, type UsageStep } from '@agentflow/shared';
import { Icon } from './icons.js';
import { useCatalog } from './models.js';
import './usage.css';

export function useHistory() {
  const [items, setItems] = useState<HistoryRun[]>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
        const response = await fetch('/api/executions', { signal });
        if (!response.ok) throw new Error();
        const rows: HistoryRun[] = await response.json();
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
  return { items, error };
}

type Summary = ReturnType<typeof summarize>;
function tokens({ value, missing }: Summary['total']) {
  return value === null ? 'Unknown' : `${BigInt(value).toLocaleString('en-US')}${missing ? ' partial' : ''}`;
}

function cost(s: Summary) {
  if (s.cost === null) return 'Cost unknown';
  const source = s.estimate === null ? 'reported' : s.actual === null ? 'estimated' : 'reported + estimated';
  return `$${s.cost} ${s.unpriced ? 'partial · ' : ''}${source}`;
}

type RunData = Pick<HistoryRun, 'live' | 'usage'>;
export function usageLine({ live, usage }: RunData) {
  if (!live) return 'Simulation · No charges';
  if (!usage.length) return 'No model steps started';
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
    <div className="panel-title"><h2>Usage &amp; Costs</h2><a href="#usage">All runs <Icon name="arrow" /></a></div>
    <p>{usageLine(run)}</p>
    {run.live && run.usage.length > 0 && <Breakdown steps={run.usage} byNode />}
  </section>;
}

function Metrics({ items }: { items: HistoryRun[] }) {
  const live = items.filter(r => r.live);
  const s = summarize(live.flatMap(r => r.usage));
  const count = (status: HistoryRun['status']) => items.filter(r => r.status === status).length;
  const active = count('running') + count('queued');
  return <section className="metrics" aria-label="All-time usage">
    <article className="panel"><span>Total runs</span><strong>{items.length}</strong>
      <small>{live.length} live · {items.length - live.length} Demo</small></article>
    <article className="panel"><span>Completed</span><strong>{count('completed')}</strong>
      <small>{count('failed')} failed · {count('waiting')} waiting · {active} active</small></article>
    <article className="panel"><span>Live tokens</span><strong>{s.steps ? tokens(s.total) : '—'}</strong>
      {s.steps > 0 && <small>Input {tokens(s.input)} · Output {tokens(s.output)}</small>}
      <small>{s.steps} model steps · {s.total.missing} missing totals</small></article>
    <article className="panel"><span>{s.unpriced && s.cost !== null ? 'Partial cost' : 'Model cost'} · USD</span>
      <strong>{s.cost !== null ? `$${s.cost}` : s.steps ? 'Unknown' : '—'}</strong>
      <small>
        {s.actual !== null && `Reported $${s.actual} · `}{s.estimate !== null && `Estimated $${s.estimate} · `}
        {s.steps ? `${s.unpriced} unpriced` : 'No live model steps'}</small>
    </article>
  </section>;
}

export function Usage({ compact = false }: { compact?: boolean }) {
  const { items, error } = useHistory();
  const steps = items?.filter(r => r.live).flatMap(r => r.usage);
  const overview = error ? <p role="alert">Usage unavailable. <button onClick={() => location.reload()}>Retry</button></p>
    : items ? <Metrics items={items} /> : <p role="status">Loading usage…</p>;
  if (compact) return <section className="usage-link">
    <a href="#usage">Usage &amp; Costs <Icon name="arrow" /></a>{overview}
  </section>;
  return <main className="container usage">
    <div className="page-title"><h1>Usage &amp; Costs</h1>
      <a className="secondary" href="#settings"><Icon name="settings" />Set rates</a></div>
    <p>All saved runs to date · Tokens come from providers. Costs are reported in USD or estimated from saved rates.
      Demo runs are simulated and excluded from live usage.</p>
    {overview}
    {!error && steps && items && <>
      <section className="panel">
        <div className="panel-title"><h2>Live model usage</h2><span>By provider and model</span></div>
        {steps.length ? <Breakdown steps={steps} /> : <p>No live model steps yet.</p>}
      </section>
      <p>Steps include failed and interrupted attempts. Partial figures include known values only.
        Missing data is not counted as zero.</p>
      <section className="panel">
        <div className="panel-title"><h2>Usage by run</h2><a href="#executions">Executions <Icon name="arrow" /></a></div>
        {items.length ? <ul>{items.map(run => <li key={run.id}>
          <a className="usage-run" href={`#executions/${run.id}`}>
            <div><b>{run.name}</b><span>{run.live ? 'Live' : 'Demo'} · {run.id.slice(0, 8)} · {run.status}</span></div>
            <span>{usageLine(run)}</span><Icon name="next" /></a>
        </li>)}</ul> : <p>No runs yet.</p>}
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
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  </form>;
}

export function CostSettings() {
  const { catalog, refresh } = useCatalog();
  return <main className="container models">
    <div className="page-title"><h1>Settings</h1><a className="secondary" href="#usage">Usage &amp; Costs <Icon name="arrow" /></a></div>
    <h2>Model rates</h2>
    <p>Set both rates to estimate costs when a provider reports tokens but no USD amount.
      New runs and reruns use these rates. Existing runs keep their original rates.</p>
    <p className="mode-note">No default prices. Changing a configuration’s model clears its rates.</p>
    {catalog === undefined && <p role="status">Loading settings…</p>}
    {catalog === null && <p role="alert">Settings unavailable. <button onClick={refresh}>Retry</button></p>}
    {catalog && (catalog.providers.length ? <div className="model-grid rates">
      {catalog.providers.map(p => <RateForm key={p.id} provider={p} />)}
    </div> : <section className="panel empty"><h2>No providers configured</h2>
      <a className="secondary" href="#providers">Set up AI Providers <Icon name="arrow" /></a></section>)}
  </main>;
}
