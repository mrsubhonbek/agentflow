import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { HealthReport, Workflow } from '@agentflow/shared';
import '@fontsource-variable/inter';
import { Artwork } from './artwork.js';
import { Icon, Mark } from './icons.js';
import { WorkflowDialog } from './workflow-dialog.js';
import './style.css';
import { Editor } from './editor/editor.js';
import { Executions } from './executions.js';
import { Approvals } from './approvals.js';
import { Settings, Tools } from './models.js';
import { CostSettings, Usage } from './usage.js';
import { demoWorkflowIds } from './demo.js';
import { Dashboard } from './dashboard.js';
import { Templates } from './templates.js';
import { Playground } from './playground-page.js';
import { NotificationCenter } from './notification-center.js';
import { CommandPalette } from './command-palette.js';
import { loadWorkflows, recentWorkflows } from './workflows.js';

const currentPage = () => location.hash === '#workflows/new' ? 'Workflows' : location.hash === '#agents/new' ? 'Agents' :
  location.hash.match(/^#workflows\/([\w-]+)$/)?.[1] ??
  (location.hash === '#workflows' ? 'Workflows' : location.hash === '#templates' ? 'Templates' :
    location.hash === '#playground' ? 'Agent Playground' :
    /^#usage(\/(live|demo))?$/.test(location.hash) ? location.hash : location.hash === '#settings' ? 'Settings' :
    location.hash === '#tools' ? 'MCP Tools' :
    location.hash === '#agents' ? 'Agents' : location.hash === '#providers' ? 'AI Providers' :
    /^#(executions(\/[\w-]+(\/replay)?)?|approvals(\/[\w-]+)?)$/.test(location.hash) ? location.hash : 'Dashboard');
const created = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });

function Navigation({ page, unsaved }: { page: string; unsaved: { readonly current: boolean } }) {
  const localOnly = page === 'Agent Playground' || page.endsWith('/replay');
  return (
    <header>
      <div className="container bar">
        <a href="#dashboard" className="brand"><Mark />AgentFlow</a>
        <nav aria-label="Main">
          <a href="#dashboard" aria-current={page === 'Dashboard' ? 'page' : undefined}>
            <Icon name="dashboard" />Dashboard
          </a>
          <a href="#workflows" aria-current={page === 'Workflows' ? 'page' : undefined}>
            <Icon name="flow" />Workflows
          </a>
          <a href="#templates" aria-current={page === 'Templates' ? 'page' : undefined}>
            <Icon name="layers" />Templates
          </a>
          <a href="#playground" aria-current={page === 'Agent Playground' ? 'page' : undefined}>
            <Icon name="spark" />Playground
          </a>
          <a href="#agents" aria-current={page === 'Agents' ? 'page' : undefined}>
            <Icon name="agent" />Agents
          </a>
          <a href="#providers" aria-current={page === 'AI Providers' ? 'page' : undefined}>
            <Icon name="llm" />AI Providers
          </a>
          <a href="#tools" aria-current={page === 'MCP Tools' ? 'page' : undefined}>
            <Icon name="mcp" />MCP Tools
          </a>
          <a href="#executions" aria-current={page.startsWith('#executions') ? 'page' : undefined}>
            <Icon name="history" />Executions
          </a>
          <a href="#approvals" aria-current={page.startsWith('#approvals') ? 'page' : undefined}>
            <Icon name="approval" />Approvals
          </a>
          <a href="#usage" aria-current={page.startsWith('#usage') ? 'page' : undefined}>Usage &amp; Costs</a>
          <a href="#settings" aria-current={page === 'Settings' ? 'page' : undefined}>Settings</a>
        </nav>
        <div className="environment">
          <span className="workspace"><Icon name="box" />Local workspace</span>
          <span className="demo">Demo by default</span>
          <CommandPalette key={page} unsaved={unsaved} localOnly={localOnly} />
          {!localOnly && <NotificationCenter />}
        </div>
      </div>
    </header>
  );
}

function SystemStatus({ health }: { health: HealthReport | null | undefined }) {
  const services = [
    { name: 'API', icon: 'server', up: Boolean(health) },
    { name: 'PostgreSQL', icon: 'data', up: health?.postgres },
    { name: 'Redis', icon: 'layers', up: health?.redis },
  ] as const;
  return (
    <section className="panel system">
      <div className="panel-title">
        <h2>System status</h2>
        <a href="/api/health" target="_blank" rel="noreferrer">Health JSON <Icon name="external" size={16} /></a>
      </div>
      <ul>
        {services.map(({ name, icon, up }) => (
          <li key={name}>
            <Icon name={icon} />{name}
            <span className="indicator" data-up={health === undefined ? undefined : up}>
              {health === undefined ? 'Checking' : up === undefined ? 'Unknown' : up ? 'Online' : 'Offline'}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Empty({ dashboard }: { dashboard: boolean }) {
  return (
    <div className="empty">
      <div className="empty-art"><Icon name="flow" size={26} /></div>
      <h3>No workflows yet</h3>
      <p>{dashboard
        ? 'Your most recent workflows will appear here.'
        : 'Create a workflow to start your local collection.'}</p>
    </div>
  );
}

function WorkflowList({ items, dashboard, open }: {
  items: Workflow[];
  dashboard: boolean;
  open: (workflow: Workflow) => void;
}) {
  if (!items.length) return <Empty dashboard={dashboard} />;
  return (
    <ul className={dashboard ? 'recent' : 'collection'}>
      {(dashboard ? recentWorkflows(items) : items).map(item => (
        <li key={item.id}>
          <button className="workflow" onClick={() => {
            if (dashboard) open(item);
            else location.hash = `workflows/${item.id}`;
          }}>
            <span className="tile"><Icon name="flow" size={21} /></span>
            <strong dir="auto">{item.name}</strong>
            {!dashboard && <span className="description" dir="auto">{item.description || 'No description'}</span>}
            <time dateTime={item.createdAt}>{created.format(new Date(item.createdAt))}</time>
            <Icon name="next" size={16} />
          </button>
          {!dashboard && <button className="details-link" onClick={() => open(item)}
            aria-label={`Details for ${item.name}`}>Details</button>}
        </li>
      ))}
    </ul>
  );
}

function App() {
  const [page, setPage] = useState(currentPage);
  const [items, setItems] = useState<Workflow[] | null>();
  const [health, setHealth] = useState<HealthReport | null>();
  const [attempt, setAttempt] = useState(0);
  const [dialog, setDialog] = useState<Workflow | 'new' | null>(location.hash === '#workflows/new' ? 'new' : null);
  const [createAgent, setCreateAgent] = useState(location.hash === '#agents/new');
  const dashboard = page === 'Dashboard';
  const executions = page.startsWith('#executions');
  const approvals = page.startsWith('#approvals');
  const usage = page.startsWith('#usage');
  const settings = usage || ['Agents', 'AI Providers', 'MCP Tools', 'Settings'].includes(page);
  const library = page === 'Templates' || page === 'Agent Playground';
  const editor = !dashboard && !executions && !approvals && !settings && page !== 'Workflows' && !library;
  const unsaved = useRef(false);
  const newWorkflow = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    function navigate(event: HashChangeEvent) {
      if (unsaved.current && !window.confirm('Discard unsaved workflow changes?')) {
        history.replaceState(null, '', event.oldURL);
        return;
      }
      unsaved.current = false;
      setPage(currentPage());
      setDialog(location.hash === '#workflows/new' ? 'new' : null);
      setCreateAgent(location.hash === '#agents/new');
      window.scrollTo(0, 0);
    }
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);

  useEffect(() => {
    if (editor) return;
    document.title = `${executions ? 'Executions' : approvals ? 'Approvals' : usage ? 'Usage & Costs' : page} · AgentFlow`;
    if (executions || approvals || settings || library) return;
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
    setItems(undefined);
    setHealth(undefined);
    loadWorkflows(signal)
      .then(workflows => { if (!request.signal.aborted) setItems(workflows); })
      .catch(() => { if (!request.signal.aborted) setItems(null); });
    if (dashboard) {
      fetch('/api/health', { signal })
        .then(async response => {
          const report: HealthReport = await response.json();
          if (!request.signal.aborted) setHealth(report);
        })
        .catch(() => { if (!request.signal.aborted) setHealth(null); });
    }
    return () => request.abort();
  }, [page, dashboard, editor, executions, approvals, settings, library, usage, attempt]);

  if (editor) return <Editor key={page} id={page} unsaved={unsaved} />;
  const navigation = <Navigation page={page} unsaved={unsaved} />;
  if (page === 'Agent Playground') return <>{navigation}<Playground /></>;
  if (page === 'Templates') return <>{navigation}<Templates /></>;
  if (usage) return <>{navigation}<Usage key={page} initial={page === '#usage/live' ? 'live' : page === '#usage/demo' ? 'demo' : 'examples'} /></>;
  if (page === 'Settings') return <>{navigation}<CostSettings /></>;
  if (page === 'MCP Tools') return <>{navigation}<Tools /></>;
  if (settings) return <>{navigation}<Settings key={page} agents={page === 'Agents'} createAgent={createAgent} /></>;
  if (executions) return <>{navigation}<Executions key={page} id={page.split('/')[1]} replay={page.split('/')[2] === 'replay'} /></>;
  if (approvals) return <>{navigation}<Approvals key={page} id={page.split('/')[1]} /></>;

  function closeDialog() {
    if (location.hash === '#workflows/new') {
      history.replaceState(null, '', '#workflows');
      // The palette opener may no longer exist after the route change.
      newWorkflow.current?.focus();
    }
    setDialog(null);
  }
  const create = (
    <button className="primary" ref={newWorkflow} onClick={() => setDialog('new')}>
      <Icon name="plus" size={19} />New workflow
    </button>
  );
  const builtins = items?.filter(item => demoWorkflowIds.has(item.id)) ?? [];
  const mine = items?.filter(item => !demoWorkflowIds.has(item.id)) ?? [];
  const workflows = items === undefined ? <p role="status">Loading workflows…</p> : items === null ? (
    <section className="panel empty" role="alert">
      <h2>Can’t load workflows</h2>
      <p>Check your local services and try again.</p>
      <button className="secondary" onClick={() => setAttempt(attempt + 1)}>Retry</button>
    </section>
  ) : dashboard ? (
    <section className="panel">
      <div className="panel-title">
        <h2>Recent workflows</h2>
        <a href="#workflows">View all <Icon name="arrow" size={16} /></a>
      </div>
      <WorkflowList items={items} dashboard open={setDialog} />
    </section>
  ) : <>
    <h2 className="section-label">My workflows · {mine.length}</h2>
    {mine.length ? <WorkflowList items={mine} dashboard={false} open={setDialog} />
      : <p className="scope-note">Create your own workflow or open an editable Demo below.</p>}
    <h2 className="section-label">Built-in Demo · {builtins.length}</h2>
    <p className="scope-note">These workflows are editable. Saving changes updates your local copy.</p>
    <WorkflowList items={builtins} dashboard={false} open={setDialog} />
  </>;
  return (
    <>
      {navigation}
      <main className="container">
        {dashboard ? <>
          <div className="hero">
            <Artwork />
            <div>
              <h1>Dashboard</h1>
              {items && <p>{items.length} workflows · {builtins.length} built-in Demo · {mine.length} in My workflows</p>}
            </div>
            <div className="hero-actions">
              <a href="#executions">View executions <Icon name="arrow" /></a>{create}
            </div>
          </div>
          <Dashboard workflows={items ?? []} />
          <div className="overview">{workflows}<SystemStatus health={health} /></div>
        </> : <>
          <div className="page-title"><h1>{page}</h1>{items && create}</div>
          {workflows}
        </>}
      </main>
      {dialog && (
        <WorkflowDialog
          value={dialog}
          close={closeDialog}
          saved={workflow => {
            setItems(previous => [workflow, ...(previous ?? [])]);
            closeDialog();
          }}
        />
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
