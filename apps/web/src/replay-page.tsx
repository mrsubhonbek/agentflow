import { useEffect, useRef, useState } from 'react';
import { Background, BackgroundVariant, Controls, ReactFlow, type Edge, type ReactFlowInstance } from '@xyflow/react';
import { blocks, type ExecutionDetail, type ExecutionEvent, type Value } from '@agentflow/shared';
import { edgeOptions, nodeTypes } from './editor/blocks.js';
import type { CanvasNode } from './editor/store.js';
import { duration, shortId } from './history.js';
import { Icon } from './icons.js';
import { prepareReplay, replaySpeeds, type ReplayNode, type ReplaySpeed } from './replay.js';
import './replay.css';

type Cursor = { offsetMs: number; seq?: number; playing: boolean };
const fit = { padding: 26, maxZoom: 1 };

function clock(ms: number) {
  return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

function Field({ label, value }: { label: string; value?: Value }) {
  return <div><h3>{label}</h3>{value === undefined ? <p>Not available</p> :
    <pre dir="auto">{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>}</div>;
}

function NodeDetails({ state, events }: { state: ReplayNode; events: ExecutionEvent[] }) {
  const { step, input, stream, decision, durationMs, waitingMs } = state;
  const result = step?.result;
  const deltas = events.flatMap(e => e.status === 'delta' && e.nodeId === step?.nodeId ? [e] : []);
  return <>
    <div className="replay-facts">
      <span className="run-status" data-status={state.status}>{state.status}</span>
      {durationMs !== undefined && <span>{duration(durationMs)} elapsed</span>}
      {waitingMs !== undefined && <span>{duration(waitingMs)} waiting</span>}
    </div>
    {decision && <Field label="Decision" value={decision} />}
    {result?.status === 'failed' && <Field label="Error" value={result.message} />}
    {result?.status === 'waiting' && <Field label="Request" value={result.request} />}
    {step?.status === 'calling' && <Field label="Tool" value={step.message} />}
    {stream !== undefined && <Field label="Streaming" value={stream} />}
    {result?.status === 'completed' && result.branch && <Field label="Branch" value={result.branch} />}
    <Field label="Input" value={input} />
    <Field label="Output" value={result?.status === 'completed' ? result.output : undefined} />
    {deltas.length > 0 && <details>
      <summary>Stream deltas · {deltas.length}</summary>
      {deltas.map(e => <pre key={e.seq} dir="auto">{e.message}</pre>)}
    </details>}
  </>;
}

export function Replay({ run }: { run: ExecutionDetail }) {
  const [replay] = useState(() => prepareReplay(run));
  const [cursor, setCursor] = useState<Cursor>({ offsetMs: 0, playing: false });
  const [speed, setSpeed] = useState<ReplaySpeed>(1);
  const [picked, setPicked] = useState('');
  const canvas = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance<CanvasNode, Edge> | null>(null);
  const { graph, moments, durationMs } = replay;
  const { playing } = cursor;
  const frame = replay.frameAt(Math.floor(cursor.offsetMs), cursor.seq);
  const count = frame.events.length;
  const last = moments[count - 1];
  const previous = moments[count - (last?.offsetMs === frame.positionMs ? 2 : 1)];
  const next = moments[count];

  useEffect(() => {
    const observer = new ResizeObserver(() => { void flow.current?.fitView(fit); });
    observer.observe(canvas.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!playing) return;
    let prior = performance.now();
    let animation = requestAnimationFrame(tick);
    function tick(now: number) {
      const elapsed = now - prior;
      if (elapsed >= 32) {
        prior = now;
        setCursor(current => {
          if (!current.playing) return current;
          const offsetMs = replay.advance(current.offsetMs, elapsed, speed);
          return { offsetMs, playing: offsetMs < replay.durationMs };
        });
      }
      animation = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(animation);
  }, [playing, speed, replay]);

  function toggle() {
    if (playing) setCursor({ ...cursor, playing: false });
    else setCursor({ offsetMs: next ? frame.positionMs : 0, playing: true });
  }
  const nodes: CanvasNode[] = graph.nodes.map(node => {
    const status = frame.nodes.get(node.id)!.status;
    return { ...node, selected: node.id === picked, className: `step-${status}` };
  });
  const edges: Edge[] = graph.edges.map(edge => ({ ...edge, animated: frame.activeEdgeIds.has(edge.id) }));
  function inspect(id: string) {
    setPicked(id);
    const node = nodes.find(n => n.id === id);
    if (canvas.current && canvas.current.clientWidth < 600) {
      void flow.current?.fitView(node ? { ...fit, nodes: [node] } : fit);
    }
  }
  const latest = frame.events.slice().reverse().find(e => e.nodeId)?.nodeId;
  const inspected = nodes.find(node => node.id === (picked || latest)) ?? nodes[0];
  const active = nodes.filter(node => ['running', 'calling', 'waiting'].includes(frame.nodes.get(node.id)!.status));
  return <>
    <a className="back" href={`#executions/${run.id}`}><Icon name="back" />Execution details</a>
    <div className="page-title">
      <div><h1>Execution Replay</h1><p>{run.name} · {shortId(run.id)}</p></div>
      <span className="demo">Read-only snapshot</span>
    </div>
    <section className="panel replay-player" aria-label="Playback">
      <div className="replay-transport">
        <button className="primary" onClick={toggle} disabled={!durationMs}>
          {playing ? <span className="pause-icon" /> : <Icon name="play" />}{playing ? 'Pause' : 'Play'}
        </button>
        <button className="secondary" aria-label="Previous event" disabled={!previous && !frame.positionMs}
          onClick={() => setCursor({ offsetMs: previous?.offsetMs ?? 0, seq: previous?.seq, playing: false })}><Icon name="next" /></button>
        <button className="secondary" aria-label="Next event" disabled={!next}
          onClick={() => setCursor({ ...next, playing: false })}><Icon name="next" /></button>
        <span className="replay-clock">{clock(frame.positionMs)} <span>/ {clock(durationMs)}</span></span>
        <div className="switcher" role="group" aria-label="Playback speed">
          {replaySpeeds.map(rate => <button key={rate} aria-pressed={rate === speed}
            onClick={() => setSpeed(rate)}>{rate}x</button>)}
        </div>
      </div>
      <input type="range" min={0} max={durationMs} value={frame.positionMs} disabled={!durationMs}
        aria-label="Replay time" aria-valuetext={clock(frame.positionMs)}
        onChange={event => setCursor({ offsetMs: Number(event.target.value), playing: false })} />
      <div className="replay-facts">
        <span className="run-status" data-status={frame.status}>{frame.status}</span>
        <span>Event {count} / {moments.length}</span>
        <span>{duration(frame.activeMs)} active</span>
        <span>{duration(frame.waitingMs)} waiting</span>
        {!next && <span>End of recording</span>}
      </div>
      {frame.message && <p role="alert">{frame.message}</p>}
    </section>
    <div className="replay-workspace">
      <section className="panel replay-graph" aria-label="Recorded graph">
        <div className="canvas" ref={canvas} data-playing={playing}>
          <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} forceColorMode="dark" defaultEdgeOptions={edgeOptions}
            onInit={instance => { flow.current = instance; }}
            nodesDraggable={false} nodesConnectable={false} edgesReconnectable={false} edgesFocusable={false}
            deleteKeyCode={null} multiSelectionKeyCode={null} selectionKeyCode={null}
            onNodesChange={changes => {
              if (changes.getByType('select').length) inspect(changes.applyTo(nodes).find(n => n.selected)?.id ?? '');
            }}
            fitView fitViewOptions={fit} minZoom={0.05} maxZoom={2} zoomOnScroll={false} preventScrolling={false}>
            <Background variant={BackgroundVariant.Dots} gap={22} size={2} color="#3c3b50" />
            <Controls showInteractive={false} fitViewOptions={fit} orientation="horizontal" />
          </ReactFlow>
        </div>
        <div className="replay-active">
          {active.length ? active.map(node => <button key={node.id} className="run-status"
            data-status={frame.nodes.get(node.id)!.status} onClick={() => inspect(node.id)}>{node.data.label}</button>) :
            <span>No active nodes</span>}
        </div>
      </section>
      {inspected && <section className="panel replay-inspect" aria-label="Node details">
        <select aria-label="Inspect node" value={picked} onChange={event => inspect(event.target.value)}>
          <option value="">Follow latest event</option>
          {nodes.map(node => <option key={node.id} value={node.id}>{node.data.label} · {frame.nodes.get(node.id)!.status}</option>)}
        </select>
        <small>{blocks[inspected.type].title}</small>
        <h2>{inspected.data.label}</h2>
        <NodeDetails key={inspected.id} state={frame.nodes.get(inspected.id)!} events={frame.events} />
      </section>}
    </div>
  </>;
}
