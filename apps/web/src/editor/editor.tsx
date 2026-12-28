import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  Background, BackgroundVariant, Controls, MarkerType, ReactFlow, type ReactFlowInstance,
} from '@xyflow/react';
import { useStore } from 'zustand';
import { hasDemoBindings, isActive, parseGraph, type Workflow, type WorkflowGraph } from '@agentflow/shared';
import { eventText, launch, stepEvents, useExecution, type LaunchError } from '../execution.js';
import { Icon, Mark } from '../icons.js';
import { useCatalog } from '../models.js';
import { nodeTypes, Palette } from './blocks.js';
import { Inspector } from './inspector.js';
import { canConnect, createEditor, graphOf, type EditorState } from './store.js';
import '@xyflow/react/style.css';
import './editor.css';

type WorkflowDocument = Workflow & { graph: WorkflowGraph };
type Guard = RefObject<boolean>;
type Flow = ReactFlowInstance<EditorState['nodes'][number], EditorState['edges'][number]>;
const fit = { padding: 32, maxZoom: 1 };
const edgeOptions = {
  markerEnd: { type: MarkerType.ArrowClosed, color: '#b6a4ff', width: 18, height: 18 },
  interactionWidth: 24,
};

function Workspace({ workflow, unsaved }: { workflow: WorkflowDocument; unsaved: Guard }) {
  const [store] = useState(() => createEditor(workflow.graph));
  const state = useStore(store);
  const [saved, setSaved] = useState(() => JSON.stringify(graphOf(store.getState())));
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<LaunchError & { snapshot: string }>();
  const [executionId, setExecutionId] = useState<string | undefined>(() => history.state?.executionId);
  const [starting, setStarting] = useState(false);
  const { catalog } = useCatalog();
  const { run, notice, reconnect, missing } = useExecution(executionId);
  const log = useRef<HTMLUListElement>(null);
  const [drawer, setDrawer] = useState<'blocks' | 'inspector' | null>(null);
  const flow = useRef<Flow | null>(null);
  const graph = graphOf(state);
  const canRunLive = catalog?.live && !hasDemoBindings(graph) &&
    graph.nodes.some(n => n.type === 'agent' || n.type === 'llm' || n.type === 'mcp');
  const snapshot = JSON.stringify(graph);
  const error = failure?.snapshot === snapshot ? failure.message : '';
  const dirty = saved !== snapshot;
  const { nodes, edges } = state;
  const active = starting || Boolean(executionId && (run ? isActive(run.status) : !missing));
  const matches = run && JSON.stringify(graphOf(run.graph)) === snapshot;
  const steps = stepEvents(matches ? run : undefined);
  const labels = new Map(run?.graph.nodes.map(node => [node.id, node.data.label]));
  const problem = error && failure?.nodeId;
  const canvasNodes = nodes.map(node => {
    const status = node.id === problem ? 'invalid' : steps.get(node.id)?.status;
    return status ? { ...node, className: `step-${status}` } : node;
  });
  const canvasEdges = edges.map(edge => {
    const source = steps.get(edge.source);
    if (source?.status !== 'completed' || !source.nodeId || steps.get(edge.target)?.status !== 'running') return edge;
    const result = source.result;
    if (result?.status === 'completed' && result.branch && edge.sourceHandle !== result.branch) return edge;
    return { ...edge, animated: true };
  });
  const count = useRef(nodes.length);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [run]);

  useEffect(() => {
    if (!run?.id) return;
    // Refit once after the console opens, including after focusing an invalid block.
    const frame = requestAnimationFrame(() => { void flow.current?.fitView(fit); });
    return () => cancelAnimationFrame(frame);
  }, [run?.id]);

  useEffect(() => {
    if (nodes.length > count.current) void flow.current?.fitView(fit);
    count.current = nodes.length;
  }, [nodes.length]);

  useEffect(() => {
    unsaved.current = dirty || saving;
    if (!unsaved.current) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, saving, unsaved]);

  async function start(live = false) {
    if (live && !canRunLive) return;
    if (live && !window.confirm('Send data to live providers and tools? This may incur charges.')) return;
    setStarting(true);
    setFailure(undefined);
    const origin = location.href;
    const result = await launch(workflow.id, graph, live);
    setStarting(false);
    if (location.href !== origin) return;
    if ('id' in result) {
      history.replaceState({ executionId: result.id }, '');
      setExecutionId(result.id);
      setDrawer(null);
    } else {
      const problemNode = nodes.find(node => node.id === result.nodeId);
      setFailure({
        ...result, snapshot, message: problemNode ? `${problemNode.data.label}: ${result.message}` : result.message,
      });
      if (problemNode) {
        store.setState(state => ({
          nodes: state.nodes.map(node => ({ ...node, selected: node.id === problemNode.id })),
          edges: state.edges.map(edge => ({ ...edge, selected: false })),
        }));
        void flow.current?.fitView({ ...fit, nodes: [problemNode] });
      }
    }
  }

  async function save() {
    const fail = (message: string) => setFailure({ snapshot, message });
    const parsed = parseGraph(graph);
    if ('error' in parsed) {
      fail(parsed.error);
      return;
    }
    setSaving(true);
    setFailure(undefined);
    try {
      const response = await fetch(`/api/workflows/${workflow.id}/graph`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: snapshot, signal: AbortSignal.timeout(10000),
      });
      if (response.status === 413) fail('Graph too large. Reduce block content before saving.');
      else if (response.status === 404) fail('This workflow no longer exists.');
      else if (!response.ok) throw new Error();
      else setSaved(snapshot);
    } catch {
      fail('Save failed. Your edits are still here. Check your connection and retry.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="editor" data-drawer={drawer}>
      <header className="editor-bar">
        <a className="brand" href="#dashboard" aria-label="AgentFlow dashboard"><Mark /></a>
        <a className="back" href="#workflows" aria-label="Back to workflows">
          <Icon name="back" /><span>Workflows</span>
        </a>
        <h1 title={workflow.name} dir="auto">{workflow.name}</h1>
        <span className="demo">{run?.live ? 'Live run' : 'Demo mode'}</span>
        <span className="save-state">{saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'Saved'}</span>
        <a href="#executions" className="back" aria-label="Executions"><Icon name="history" /><span>Executions</span></a>
        <button className="secondary" disabled={saving || !dirty} onClick={save}>
          <Icon name="save" />{saving ? 'Saving…' : 'Save'}
        </button>
        {canRunLive &&
          <button className="secondary live-button" disabled={saving || dirty || active} onClick={() => start(true)}>Run live</button>}
        <button className="primary" disabled={saving || dirty || active} onClick={() => start()}
          title={dirty ? 'Save changes before running' : 'Run saved workflow in Demo mode'}>
          <Icon name="play" />{starting ? 'Starting…' : active ? 'Running' : canRunLive ? 'Demo' : 'Run'}
        </button>
      </header>
      <div className="mobile-tabs">
        <button aria-expanded={drawer === 'blocks'} onClick={() => setDrawer(drawer === 'blocks' ? null : 'blocks')}>
          <Icon name="layers" />Blocks
        </button>
        <button aria-expanded={drawer === 'inspector'} onClick={() => setDrawer(drawer === 'inspector' ? null : 'inspector')}>
          <Icon name="settings" />Inspector
        </button>
      </div>
      <aside className="palette">
        <Palette add={type => { state.add(type); setDrawer(null); }} />
      </aside>
      <section className="canvas" aria-label="Workflow canvas">
        <ReactFlow nodes={canvasNodes} edges={canvasEdges} nodeTypes={nodeTypes} forceColorMode="dark"
          onNodesChange={state.onNodesChange} onEdgesChange={state.onEdgesChange}
          onConnect={state.connect} isValidConnection={link => canConnect(edges, link)}
          defaultEdgeOptions={edgeOptions} onInit={instance => { flow.current = instance; }}
          multiSelectionKeyCode={null} selectionKeyCode={null} deleteKeyCode={['Backspace', 'Delete']}
          fitView fitViewOptions={fit} minZoom={0.1} maxZoom={2}
          onPaneClick={() => setDrawer(null)}>
          <Background variant={BackgroundVariant.Dots} gap={22} size={2} color="#3c3b50" />
          <Controls showInteractive={false} fitViewOptions={fit} orientation="horizontal" />
        </ReactFlow>
        {!nodes.length && (
          <div className="canvas-empty">
            <div className="empty-art"><Icon name="flow" size={27} /></div>
            <h2>Start your workflow</h2>
            <p>Choose a block from the library, then drag between ports to connect blocks.</p>
            <button className="secondary" onClick={() => state.add('trigger')}><Icon name="plus" />Add trigger</button>
          </div>
        )}
      </section>
      <aside className="inspector">
        <h2><Icon name="settings" />Inspector</h2>
        <Inspector state={state} catalog={catalog} />
      </aside>
      <section className="console" aria-label="Editor console">
        <div>
          <h2><Icon name="terminal" size={16} />Console
            <span className="mobile-mode" data-live={!!run?.live}>{run?.live ? 'Live' : 'Demo'}</span>
          </h2>
          {run ? <>
            <span className="run-status" data-status={run.status}>{run.status}</span>
            {run.status === 'waiting' && <a className="review-link" href={`#approvals/${run.id}`}>Review</a>}
            <a href={`#executions/${run.id}`}>Run details <Icon name="external" size={14} /></a>
          </> : <span>{nodes.length} block{nodes.length === 1 ? '' : 's'} · {edges.length} connection{edges.length === 1 ? '' : 's'}</span>}
        </div>
        {run && <ul ref={log} className="run-log" role="log">
          {run.events.map(event => (
            <li key={event.seq} data-status={event.status}>
              <time>{new Date(event.at).toLocaleTimeString('en-GB')}</time>
              <b>{event.status}</b>
              <span>{event.nodeId ? labels.get(event.nodeId) : run.live ? 'Live run' : 'Demo run'} {eventText(event)}</span>
            </li>
          ))}
        </ul>}
        {(error || notice || saving || dirty || !run || !matches) && (
          <p role={error ? 'alert' : 'status'} className={error ? 'error' : undefined}>
            {error || notice || (saving ? 'Saving workflow…' : dirty ? 'Unsaved changes · Save before running.'
              : run ? 'Showing the previous snapshot.' : executionId || starting ? 'Connecting…' : 'Saved · Ready to run in Demo mode.')}
            {reconnect && <button onClick={reconnect}>Retry</button>}
          </p>
        )}
      </section>
    </div>
  );
}

export function Editor({ id, unsaved }: { id: string; unsaved: Guard }) {
  const [workflow, setWorkflow] = useState<WorkflowDocument>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    document.title = 'Workflow editor · AgentFlow';
    const request = new AbortController();
    setError('');
    fetch(`/api/workflows/${id}/graph`, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]) })
      .then(async response => {
        if (response.status === 404) return setError('Workflow not found.');
        if (!response.ok) throw new Error();
        const result: WorkflowDocument = await response.json();
        if (result.id !== id || 'error' in parseGraph(result.graph)) throw new Error();
        if (!request.signal.aborted) setWorkflow(result);
      })
      .catch(() => { if (!request.signal.aborted) setError('Can’t load this workflow.'); });
    return () => request.abort();
  }, [id, attempt]);
  if (workflow) return <Workspace workflow={workflow} unsaved={unsaved} />;
  return (
    <main className="container empty">
      <h2 role={error ? 'alert' : 'status'}>{error || 'Loading workflow…'}</h2>
      <div className="actions">
        <a href="#workflows">Back to workflows</a>
        {error && <button className="primary" onClick={() => setAttempt(attempt + 1)}>Retry</button>}
      </div>
    </main>
  );
}
