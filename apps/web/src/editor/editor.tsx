import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  Background, BackgroundVariant, Controls, MarkerType, ReactFlow, type ReactFlowInstance,
} from '@xyflow/react';
import { useStore } from 'zustand';
import { parseGraph, type Workflow, type WorkflowGraph } from '@agentflow/shared';
import { Icon, Mark } from '../icons.js';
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
  const [failure, setFailure] = useState<{ snapshot: string; message: string }>();
  const [drawer, setDrawer] = useState<'blocks' | 'inspector' | null>(null);
  const flow = useRef<Flow | null>(null);
  const graph = graphOf(state);
  const snapshot = JSON.stringify(graph);
  const error = failure?.snapshot === snapshot ? failure.message : '';
  const dirty = saved !== snapshot;
  const { nodes, edges } = state;
  const count = useRef(nodes.length);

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
        <span className="demo">Demo mode</span>
        <span className="save-state">{saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'Saved'}</span>
        <button className="primary" disabled={saving || !dirty} onClick={save}>
          <Icon name="save" />{saving ? 'Saving…' : 'Save'}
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
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} forceColorMode="dark"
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
        <Inspector state={state} />
      </aside>
      <section className="console" aria-label="Editor console">
        <div>
          <h2><Icon name="terminal" size={16} />Console</h2>
          <span>{nodes.length} block{nodes.length === 1 ? '' : 's'} · {edges.length} connection{edges.length === 1 ? '' : 's'}</span>
        </div>
        <p role={error ? 'alert' : 'status'} className={error ? 'error' : undefined}>
          {error || (saving ? 'Saving workflow…' : dirty ? 'Unsaved changes · Save to keep your edits.'
            : 'Workflow saved · Editing only. No execution in this workspace.')}
        </p>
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
