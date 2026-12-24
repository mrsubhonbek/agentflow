import { blockLabelLimit, blocks, configLimit, type GraphEdge } from '@agentflow/shared';
import { Icon } from '../icons.js';
import { portName } from './blocks.js';
import { canConnect, type CanvasNode, type EditorState } from './store.js';

function describe(nodes: CanvasNode[], edge: Omit<GraphEdge, 'id'>) {
  const from = nodes.find(node => node.id === edge.source)!;
  const to = nodes.find(node => node.id === edge.target)!;
  return `${from.data.label} · ${portName(from, edge.sourceHandle)} → ${portName(to, edge.targetHandle)}`;
}

function Dependencies({ node, state }: { node: CanvasNode; state: EditorState }) {
  const { nodes, edges, connect, removeEdge } = state;
  const inputs = blocks[node.type].inputs;
  if (!inputs.length) return null;
  const incoming = edges.filter(edge => edge.target === node.id);
  const choices = nodes.flatMap(source => blocks[source.type].outputs.flatMap(sourceHandle =>
    inputs.map(targetHandle => ({ source: source.id, sourceHandle, target: node.id, targetHandle })),
  )).filter(link => canConnect(edges, link));
  return (
    <section className="dependencies">
      <h3>Dependencies · {incoming.length}</h3>
      {incoming.map(edge => (
        <div className="dependency" key={edge.id}>
          <span>{describe(nodes, edge)}</span>
          <button className="close" aria-label={`Remove ${describe(nodes, edge)}`} onClick={() => removeEdge(edge.id)}>
            <Icon name="close" size={16} />
          </button>
        </div>
      ))}
      {choices.length > 0 ? (
        <select aria-label="Add dependency" value="" onChange={event => connect(choices[Number(event.target.value)])}>
          <option value="" disabled>Add dependency…</option>
          {choices.map((link, index) => <option value={index} key={index}>{describe(nodes, link)}</option>)}
        </select>
      ) : !incoming.length && <p>Add another block with an output to connect it here.</p>}
    </section>
  );
}

export function Inspector({ state }: { state: EditorState }) {
  const { nodes, edges, update, removeNode, removeEdge } = state;
  const node = nodes.find(n => n.selected);
  const edge = edges.find(e => e.selected);
  if (!node) {
    if (edge) {
      return (
        <section className="edge-info">
          <h3>Connection</h3>
          <p>From <strong>{nodes.find(n => n.id === edge.source)?.data.label}</strong> · {edge.sourceHandle}</p>
          <p>To <strong>{nodes.find(n => n.id === edge.target)?.data.label}</strong> · {edge.targetHandle}</p>
          <button className="danger" onClick={() => removeEdge(edge.id)}>
            <Icon name="trash" />Delete connection
          </button>
        </section>
      );
    }
    return (
      <div className="inspector-empty">
        <Icon name="settings" size={26} />
        <strong>No selection</strong>
        <p>Select a block or connection on the canvas to inspect it.</p>
      </div>
    );
  }
  const { data, id, type } = node;
  const spec = blocks[type];
  function configure(key: string, value: string) {
    update(id, { ...data, config: { ...data.config, [key]: value } });
  }
  return (
    <div key={id} data-block={type}>
      <div className="inspect-title"><span className="block-icon"><Icon name={type} /></span>{spec.title}</div>
      <label>Block name
        <input required value={data.label} maxLength={blockLabelLimit}
          onChange={event => update(id, { ...data, label: event.target.value })} />
      </label>
      {Object.entries(spec.fields).map(([key, title]) => (
        <label key={key}>{title}
          {key === 'strategy' ? (
            <select value={data.config[key]} onChange={event => configure(key, event.target.value)}>
              <option value="all">All inputs</option>
              <option value="any">Any input</option>
            </select>
          ) : (
            <textarea rows={type === 'parallel' || type === 'mcp' ? 2 : 5}
              maxLength={configLimit} value={data.config[key]} placeholder={`Enter ${title.toLowerCase()}…`}
              onChange={event => configure(key, event.target.value)} />
          )}
        </label>
      ))}
      <p className="privacy">Do not enter keys, passwords or tokens.</p>
      <Dependencies node={node} state={state} />
      <button className="danger" onClick={() => removeNode(id)}><Icon name="trash" />Delete block</button>
    </div>
  );
}
