import { useEffect, useRef, useState } from 'react';
import { Background, BackgroundVariant, ReactFlow } from '@xyflow/react';
import { parseGraph, type TemplateSummary, type Workflow, type WorkflowGraph, type WorkflowTemplate } from '@agentflow/shared';
import { edgeOptions, nodeTypes, verticalNodeTypes } from './editor/blocks.js';
import { Icon } from './icons.js';
import './templates.css';

type Category = TemplateSummary['category'];
const icons = {
  Marketing: 'marketing', Development: 'terminal', Business: 'business', Research: 'research',
  Support: 'support', Productivity: 'check', Data: 'data', HR: 'people',
} as const;

export function filterTemplates(items: TemplateSummary[], search: string, category: Category | 'All') {
  const query = search.trim().toLowerCase();
  return items.filter(item => (category === 'All' || category === item.category) &&
    `${item.name} ${item.description} ${item.category}`.toLowerCase().includes(query));
}

function useTemplates<T extends TemplateSummary[] | WorkflowTemplate>(id?: string) {
  const [data, setData] = useState<T | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    async function load() {
      try {
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
        const response = await fetch(id ? `/api/templates/${encodeURIComponent(id)}` : '/api/templates', { signal });
        if (!response.ok) throw new Error();
        const result: T = await response.json();
        if (Array.isArray(result)) {
          if (id || result.some(t => !t.id || !t.name || !t.description || !Object.hasOwn(icons, t.category))) throw new Error();
        } else if (!id || result.id !== id || 'error' in parseGraph(result.graph) || !result.graph.nodes.length) {
          throw new Error();
        }
        if (!request.signal.aborted) setData(result);
      } catch {
        if (!request.signal.aborted) setData(null);
      }
    }
    void load();
    return () => request.abort();
  }, [attempt, id]);
  return { data, retry() { setData(undefined); setAttempt(n => n + 1); } };
}

// Keep the editor's columns and branch order. On narrow screens the same
// columns become rows so labels stay readable without pinch-zooming.
export function previewLayout({ nodes }: WorkflowGraph, width: number) {
  const columns = [...new Set(nodes.map(n => n.position.x))].sort((a, b) => a - b);
  const vertical = width < columns.length * 180;
  const rows = nodes.map(n => n.position.y);
  const lanes = Math.max(...rows) - Math.min(...rows);
  const center = Math.min(...rows) + lanes / 2;
  const size = vertical ? Math.min(182, Math.floor((width - 44) / 2)) : Math.min(192, Math.floor(width / columns.length) - 40);
  const step = vertical ? 130 : Math.min(size + 72, width / columns.length);
  const height = vertical ? columns.length * step : 240 + lanes;
  return {
    vertical, height,
    nodes: nodes.map(node => {
      const column = columns.indexOf(node.position.x) - (columns.length - 1) / 2;
      const lane = node.position.y - center;
      const x = vertical ? (lanes ? lane / lanes * (size + 18) : 0) : column * step;
      const y = vertical ? column * step : lane;
      return { ...node, style: { width: size }, position: { x: (width - size) / 2 + x, y: (height - 84) / 2 + y } };
    }),
  };
}

function GraphPreview({ graph }: { graph: WorkflowGraph }) {
  const canvas = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = canvas.current!;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const layout = previewLayout(graph, width);
  return <div className="canvas template-graph" ref={canvas} style={{ height: layout.height }}>
    {width > 0 && <ReactFlow key={String(layout.vertical)} nodes={layout.nodes} edges={graph.edges}
      nodeTypes={layout.vertical ? verticalNodeTypes : nodeTypes} forceColorMode="dark" defaultEdgeOptions={edgeOptions}
      nodesDraggable={false} nodesConnectable={false} edgesReconnectable={false} elementsSelectable={false}
      nodesFocusable={false} edgesFocusable={false} deleteKeyCode={null} selectionKeyCode={null}
      panOnDrag={false} zoomOnScroll={false} zoomOnPinch={false} zoomOnDoubleClick={false} preventScrolling={false}>
      <Background variant={BackgroundVariant.Dots} gap={22} size={2} color="#3c3b50" />
    </ReactFlow>}
  </div>;
}

function Preview({ item, close }: { item: TemplateSummary; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const posting = useRef(false);
  const [state, setState] = useState<'ready' | 'copying' | 'error'>('ready');
  const { data, retry } = useTemplates<WorkflowTemplate>(item.id);
  const copying = state === 'copying';

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  async function copy() {
    if (!data || posting.current) return;
    posting.current = true;
    setState('copying');
    try {
      const response = await fetch(`/api/templates/${encodeURIComponent(item.id)}/use`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error();
      const workflow: Workflow = await response.json();
      if (!workflow.id) throw new Error();
      // A late response must never pull the user out of another editor.
      if (dialog.current?.open && location.hash === '#templates') location.hash = `workflows/${workflow.id}`;
    } catch {
      posting.current = false;
      setState('error');
    }
  }

  return <dialog className="template-preview" aria-labelledby="preview-title" data-category={item.category}
    ref={dialog} onClose={close} onCancel={event => { if (copying) event.preventDefault(); }}>
    <div className="dialog-heading">
      <span className="template-icon"><Icon name={icons[item.category]} size={23} /></span>
      <div><small>{item.category} · Read-only preview</small><h2 id="preview-title">{item.name}</h2></div>
      <button className="close" aria-label="Close preview" disabled={copying} onClick={() => dialog.current?.close()}><Icon name="close" /></button>
    </div>
    <section className="preview-content" aria-label="Workflow preview" tabIndex={0}>
      <p>{item.description}</p>
      {data === undefined ? <p role="status">Loading preview…</p> : data === null ?
        <p role="alert">Couldn’t load the preview. <button onClick={event => {
          event.currentTarget.closest('section')?.focus();
          retry();
        }}>Retry</button></p> : <>
          <div className="preview-stats">{data.graph.nodes.length} blocks · {data.graph.edges.length} connections
            {data.graph.nodes.some(n => n.type === 'approval') && <span><Icon name="approval" size={16} />Human approval</span>}
          </div>
          <GraphPreview graph={data.graph} />
        </>}
    </section>
    <div className="preview-actions">
      {state === 'error'
        ? <p role="alert">Couldn’t confirm creation. Check <a href="#workflows">Workflows</a> before retrying.</p>
        : <p>Creates an editable copy in My workflows. Demo only.</p>}
      <button className="primary" disabled={!data || copying} onClick={copy}>
        {copying ? 'Creating copy…' : 'Use template'}<Icon name="arrow" />
      </button>
    </div>
  </dialog>;
}

export function Templates() {
  const { data: items, retry } = useTemplates<TemplateSummary[]>();
  const [selected, select] = useState<TemplateSummary>();
  const [search, setSearch] = useState('');
  const searchBox = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState<Category | 'All'>('All');
  const categories = new Set(items?.map(item => item.category));
  const results = filterTemplates(items ?? [], search, category);
  return <main className="container templates">
    <div className="page-title">
      <div><h1>Templates</h1><p>Explore ready-to-run Demo workflows and make your own editable copy.</p></div>
      <div className="template-search"><Icon name="search" />
        <input ref={searchBox} type="search" placeholder="Search templates…" aria-label="Search templates"
          value={search} onChange={event => setSearch(event.target.value)} />
      </div>
    </div>
    {items === undefined ? <p role="status">Loading templates…</p> : items === null ?
      <p role="alert">Couldn’t load templates. <button onClick={() => {
        searchBox.current?.focus();
        retry();
      }}>Retry</button></p> : <>
        <div className="template-filters" role="group" aria-label="Template categories">
          {(['All', ...categories] as const).map(key =>
            <button key={key} aria-pressed={category === key} onClick={() => setCategory(key)}>{key}</button>)}
        </div>
        <p role="status">{results.length} {results.length === 1 ? 'template' : 'templates'}</p>
        {!results.length && <section className="panel empty">
          <Icon name="search" size={28} /><h2>{items.length ? 'No matching templates' : 'No templates available'}</h2>
          {!!items.length && <button className="secondary" onClick={() => {
            setSearch('');
            setCategory('All');
            searchBox.current?.focus();
          }}>Clear filters</button>}
        </section>}
        <ul className="template-grid">{results.map(item =>
          <li key={item.id} data-category={item.category}>
            <button className="panel template-card" aria-haspopup="dialog" aria-label={`Preview ${item.name}`} onClick={() => select(item)}>
              <span className="template-kind"><span className="template-icon"><Icon name={icons[item.category]} size={22} /></span>
                {item.category}</span>
              <strong>{item.name}</strong>
              <span className="template-description">{item.description}</span>
              <span className="preview-link">Preview <Icon name="arrow" size={16} /></span>
            </button>
          </li>)}</ul>
      </>}
    {selected && <Preview item={selected} close={() => select(undefined)} />}
  </main>;
}
