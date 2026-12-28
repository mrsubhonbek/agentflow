import { blockLabelLimit, blocks, configLimit, type Catalog, type GraphEdge } from '@agentflow/shared';
import { Icon } from '../icons.js';
import { sampleArguments } from '../demo.js';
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

export function Inspector({ state, catalog }: { state: EditorState; catalog?: Catalog | null }) {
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
  const binding = type === 'agent' ? 'agentId' : type === 'llm' ? 'providerId' : undefined;
  const options = type === 'agent' ? catalog?.agents : catalog?.providers;
  const builtins = type === 'agent' ? catalog?.demo.agents : catalog?.demo.providers;
  const tool = type === 'mcp' && data.config.arguments !== undefined
    ? catalog?.demo.tools.find(t => t.id === data.config.tool) ??
      catalog?.tools.find(t => t.connected && t.id === data.config.tool) : undefined;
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
      {binding && <>
        <label>{type === 'agent' ? 'Agent configuration' : 'AI provider & model'}
          <select disabled={!catalog} value={data.config[binding] ?? ''} onChange={event => {
            const config = { ...data.config };
            if (event.target.value) config[binding] = event.target.value;
            else delete config[binding];
            update(id, { ...data, config });
          }}>
            <option value="">Unbound · Demo only</option>
            {data.config[binding] && !options?.some(o => o.id === data.config[binding]) &&
              !builtins?.some(o => o.id === data.config[binding]) &&
              <option value={data.config[binding]}>Unavailable configuration</option>}
            <optgroup label="Built-in Demo">
              {builtins?.map(o => <option key={o.id} value={o.id}>{o.name} · {o.model}</option>)}
            </optgroup>
            {!!options?.length && <optgroup label="My workspace">
              {options.map(o => <option key={o.id} value={o.id}>{o.name}{'model' in o && ` · ${o.model}`}</option>)}
            </optgroup>}
          </select>
        </label>
        {catalog === null && <p role="alert">Could not load model settings.</p>}
        <a className="config-link" href={type === 'agent' ? '#agents' : '#providers'}>
          Manage {type === 'agent' ? 'Agents' : 'AI Providers'} →
        </a>
      </>}
      {type === 'mcp' && <>
        <label>MCP tool
          <select disabled={!catalog} value={data.config.arguments !== undefined ? data.config.tool : ''} onChange={event => {
            const selected = event.target.value;
            const demo = catalog?.demo.tools.find(t => t.id === selected);
            update(id, { ...data, config: selected ? { tool: selected, arguments: demo ? sampleArguments(demo) : '{}' } : { tool: '' } });
          }}>
            <option value="">Unbound · Demo only</option>
            {data.config.arguments !== undefined && !tool && <option value={data.config.tool}>Unavailable tool</option>}
            <optgroup label="Built-in Demo">
              {catalog?.demo.tools.map(t => <option key={t.id} value={t.id}>{t.name} · Demo</option>)}
            </optgroup>
            {catalog?.tools.some(t => t.connected) && <optgroup label="Connected tools">
              {catalog.tools.filter(t => t.connected).map(t =>
                <option key={t.id} value={t.id}>{t.id} · {t.name}</option>)}
            </optgroup>}
          </select>
        </label>
        <a className="config-link" href="#tools">Manage MCP Tools →</a>
        {tool && <>
          <p>{'description' in tool ? `Demo · ${tool.description}` : tool.readOnly ? 'Read only' : 'Approval required'}</p>
          <details><summary>Input schema</summary><pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre></details>
        </>}
        {data.config.arguments !== undefined && <>
          {catalog && !tool && <p role="alert">Tool disconnected. Reconnect or select another tool.</p>}
          <label>Arguments (JSON)
            <textarea rows={6} maxLength={configLimit} value={data.config.arguments}
              onChange={e => configure('arguments', e.target.value)} />
          </label>
          <p className="privacy">{'Use "{{input.topic}}" or "{{context.notes}}" for dynamic values.'}</p>
        </>}
        {catalog === null && <p role="alert">Could not load tools.</p>}
      </>}
      {!(type === 'mcp' && data.config.arguments !== undefined) && Object.entries(spec.fields).map(([key, title]) => (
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
