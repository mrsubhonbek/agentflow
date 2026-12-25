import { useEffect, useState } from 'react';
import { providers, type Agent, type Catalog, type Provider, type ProviderKind } from '@agentflow/shared';
import { Icon } from './icons.js';
import './models.css';

export function useCatalog() {
  const [catalog, setCatalog] = useState<Catalog | null>();
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
    fetch('/api/models', { signal }).then(async response => {
      if (!response.ok) throw new Error();
      const data: Catalog = await response.json();
      if (!request.signal.aborted) setCatalog(data);
    }).catch(() => { if (!request.signal.aborted) setCatalog(null); });
    return () => request.abort();
  }, [version]);
  return { catalog, refresh: () => setVersion(n => n + 1) };
}

export function Tools() {
  const { catalog, refresh } = useCatalog();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  async function connect(id: string, connected: boolean) {
    setSaving(true);
    setError(false);
    try {
      const response = await fetch(`/api/tools/${id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connected }), signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error();
      refresh();
    } catch { setError(true); }
    finally { setSaving(false); }
  }
  return <main className="container models">
    <div className="page-title"><h1>MCP Tools</h1></div>
    <p>Connect operator-approved tools for MCP blocks and agents. Only live runs contact a server.</p>
    <p className="mode-note"><Icon name="approval" />Review the actual arguments before an action changes data.</p>
    {catalog === undefined && <p role="status">Loading…</p>}
    {(catalog === null || error) && <p role="alert">Tool settings unavailable. <button onClick={refresh}>Reload</button></p>}
    {catalog && (catalog.tools.length ? <section className="model-grid">
      {catalog.tools.map(t => <article key={t.id} className="panel">
        <div><span className="tile"><Icon name="mcp" /></span><h2>{t.name}</h2></div>
        <p>{t.id} · {t.readOnly ? 'Read only' : 'Approval required'}</p>
        <small>{t.endpoint}</small>
        <details><summary>Input schema</summary><pre>{JSON.stringify(t.inputSchema, null, 2)}</pre></details>
        <button className={t.connected ? 'secondary' : 'primary'} disabled={saving}
          onClick={() => connect(t.id, !t.connected)}>{t.connected ? 'Disconnect' : 'Connect'}</button>
      </article>)}
    </section> : <section className="panel empty">
      <div className="empty-art"><Icon name="mcp" size={26} /></div>
      <h2>No tools enabled</h2>
      <p>Ask your operator to configure live MCP tools. Demo blocks simulate calls offline.</p>
    </section>)}
  </main>;
}

function Configuration({ catalog, agents, current, close }: {
  catalog: Catalog; agents: boolean; current?: Agent | Provider; close: (saved: boolean) => void;
}) {
  const provider = current && 'kind' in current ? current : undefined;
  const agent = current && 'system' in current ? current : undefined;
  const [name, setName] = useState(current?.name ?? '');
  const [kind, setKind] = useState<ProviderKind>(provider?.kind ?? 'openai');
  const [model, setModel] = useState(provider?.model ?? '');
  const [system, setSystem] = useState(agent?.system ?? '');
  const [providerId, setProviderId] = useState(agent?.providerId ?? '');
  const [toolIds, setTools] = useState(agent?.toolIds ?? []);
  const [apiKey, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const available = catalog.enabled.includes(kind);
  const noun = agents ? 'agent' : 'provider';
  async function save() {
    setSaving(true);
    setError('');
    const path = `/api/${noun}s${current ? `/${current.id}` : ''}`;
    const body = agents ? { name, system, providerId, toolIds } : { name, kind, model, apiKey: apiKey || undefined };
    try {
      const response = await fetch(path, {
        method: current ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) {
        setError(response.status === 400 ? 'Check all fields. Do not include secrets in names or instructions.'
          : 'Unable to save. Check the configuration and try again.');
      } else close(true);
    } catch {
      setError('Could not confirm the save. Reload before trying again.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="panel model-form" autoComplete="off" onSubmit={event => { event.preventDefault(); void save(); }}>
      <h2>{current ? 'Edit' : 'New'} {noun}</h2>
      <fieldset disabled={saving}>
        <label>Name<input required value={name} onChange={e => setName(e.target.value)} maxLength={80}
          placeholder={agents ? 'Research assistant' : 'Writing model'} /></label>
        {agents ? <>
          <label>AI provider & model
            <select required value={providerId} onChange={e => setProviderId(e.target.value)}>
              <option value="">Choose a configuration…</option>
              {catalog.providers.map(p => <option key={p.id} value={p.id}>{p.name} · {p.model}</option>)}
            </select>
          </label>
          <label>System instructions
            <textarea required rows={6} maxLength={4000} value={system} onChange={e => setSystem(e.target.value)}
              placeholder="Explain the agent’s role, goals and constraints." />
          </label>
          <p>Instructions are saved with each run. Never include API keys or passwords.</p>
          <h3>MCP Tools</h3>
          <p>With tools selected, a live agent chooses one and returns its result. <a href="#tools">Manage tools →</a></p>
          {[...new Set([...catalog.tools.filter(t => t.connected).map(t => t.id), ...toolIds])].map(id => {
            const tool = catalog.tools.find(t => t.connected && t.id === id);
            return <label className="tool-choice" key={id}>
              <input type="checkbox" checked={toolIds.includes(id)} onChange={e =>
                setTools(e.target.checked ? [...toolIds, id] : toolIds.filter(key => key !== id))} />
              {id} · {tool ? tool.name : 'Unavailable'}
            </label>;
          })}
        </> : <>
          <label>Provider type
            <select disabled={!!provider} value={kind} onChange={e => { setKind(e.target.value as ProviderKind); setKey(''); }}>
              {Object.entries(providers).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
          <label>Model ID<input required maxLength={120} placeholder="Exact model identifier"
            value={model} onChange={e => setModel(e.target.value)} /></label>
          {!available && <p>Live use requires a server-approved endpoint. Demo works offline.</p>}
          {kind !== 'ollama' && available && <>
            <label>API key <span>· optional for Demo</span>
              <input type="password" autoComplete="new-password" value={apiKey} minLength={8} maxLength={512}
                placeholder={provider?.hasKey ? 'Leave blank to keep saved key' : 'Enter a key for live use'}
                onChange={e => setKey(e.target.value)} />
            </label>
            <p>Encrypted on the server. Replacing a key invalidates pending live calls using the previous key.</p>
          </>}
        </>}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" className="secondary" onClick={() => close(false)}>Cancel</button>
          <button className="primary"><Icon name="save" />{saving ? 'Saving…' : `Save ${noun}`}</button>
        </footer>
      </fieldset>
    </form>
  );
}

export function Settings({ agents }: { agents: boolean }) {
  const { catalog, refresh } = useCatalog();
  const [editing, setEditing] = useState<Agent | Provider | 'new'>();
  const [saved, setSaved] = useState(false);
  const title = agents ? 'Agents' : 'AI Providers';
  const canCreate = !agents || !!catalog?.providers.length;
  const items = agents ? catalog?.agents : catalog?.providers;
  const edit = (value: Agent | Provider | 'new') => { setSaved(false); setEditing(value); };
  return (
    <main className="container models">
      <div className="page-title">
        <h1>{title}</h1>
        {!editing && catalog && (canCreate ?
          <button className="primary" onClick={() => edit('new')}><Icon name="plus" />New {agents ? 'agent' : 'provider'}</button>
          : <a className="secondary" href="#providers">Set up AI Providers <Icon name="arrow" /></a>)}
      </div>
      <p>{agents ? 'Give AI Agent blocks a role, instructions and a model.' :
        'Configure a model for LLM blocks and agents. Connections are never tested automatically.'}</p>
      {catalog === null && <p role="alert">Could not load settings. <button onClick={refresh}>Retry</button></p>}
      {catalog === undefined && <p role="status">Loading…</p>}
      {catalog && <p className="mode-note"><Icon name="spark" />{catalog.live
        ? 'Live models available. Only Run live sends input and context to providers.'
        : 'Demo mode · No model calls or API keys required.'}</p>}
      {saved && <p role="status">Configuration saved.</p>}
      {catalog && editing && <Configuration key={editing === 'new' ? editing : editing.id}
        current={editing === 'new' ? undefined : editing} catalog={catalog} agents={agents}
        close={ok => { setEditing(undefined); if (ok) { refresh(); setSaved(true); } }} />}
      {!editing && items && (items.length ? <section className="model-grid">
        {items.map(item => {
          const provider = 'kind' in item ? item : catalog?.providers.find(p => p.id === item.providerId);
          return (
            <article key={item.id} className="panel">
              <div><span className="tile"><Icon name={agents ? 'agent' : 'llm'} /></span>
                <h2>{item.name}</h2><button className="secondary" onClick={() => edit(item)}>Edit</button></div>
              {provider && <p>{providers[provider.kind]} · {provider.model}</p>}
              {'system' in item ? <p className="instructions">{item.system}</p> :
                <small>{item.kind === 'ollama' ? 'Local endpoint' : item.hasKey ? 'Key saved' : 'No API key'}</small>}
            </article>
          );
        })}
      </section> : <section className="panel empty">
        <div className="empty-art"><Icon name={agents ? 'agent' : 'llm'} size={26} /></div>
        <h2>No {title.toLowerCase()} yet</h2>
        <p>{!canCreate ? 'Configure a provider and model first.' : 'Create a configuration to use it in the workflow editor.'}</p>
      </section>)}
    </main>
  );
}
