import { Handle, MarkerType, Position, type NodeProps } from '@xyflow/react';
import { blocks, type BlockType } from '@agentflow/shared';
import { Icon } from '../icons.js';
import type { CanvasNode } from './store.js';

const groups: [string, BlockType[]][] = [
  ['Core', ['trigger', 'agent', 'llm', 'mcp']],
  ['Flow control', ['condition', 'parallel', 'merge']],
  ['Data & review', ['context', 'approval', 'output']],
];

export function Palette({ add }: { add: (type: BlockType) => void }) {
  return (
    <>
      <h2><Icon name="layers" />Blocks <small>{Object.keys(blocks).length}</small></h2>
      {groups.map(([group, types]) => (
        <section key={group}>
          <h3>{group}</h3>
          {types.map(type => (
            <button key={type} className="add-block" data-block={type} onClick={() => add(type)}>
              <span className="block-icon"><Icon name={type} /></span>
              {blocks[type].title}
              <Icon name="plus" size={15} />
            </button>
          ))}
        </section>
      ))}
    </>
  );
}

export function portName(node: CanvasNode, port: string) {
  if (port === 'a' || port === 'b') {
    return node.data.config[`branch${port.toUpperCase()}`] || port.toUpperCase();
  }
  return port;
}

function Block({ data, type, vertical, isConnectable }: NodeProps<CanvasNode> & { vertical?: boolean }) {
  const spec = blocks[type];
  return (
    <div className="block" data-block={type}>
      <span className="block-icon"><Icon name={type} size={21} /></span>
      <div className="block-text">
        <small>{spec.title}</small>
        <strong dir="auto">{data.label || 'Untitled'}</strong>
      </div>
      {([spec.inputs, spec.outputs] as const).map((ports, side) => ports.map((port, index) => (
        <Handle key={port} type={side ? 'source' : 'target'} id={port} isConnectable={isConnectable}
          position={vertical ? (side ? Position.Bottom : Position.Top) : (side ? Position.Right : Position.Left)}
          style={{ [vertical ? 'left' : 'top']: `${100 * (index + 1) / (ports.length + 1)}%` }}
          title={`${side ? 'Output' : 'Input'}: ${port}`}>
          {ports.length > 1 && <span>{port}</span>}
        </Handle>
      )))}
    </div>
  );
}

export const nodeTypes = Object.fromEntries(Object.keys(blocks).map(type => [type, Block]));
function VerticalBlock(props: NodeProps<CanvasNode>) {
  return <Block {...props} vertical />;
}
export const verticalNodeTypes = Object.fromEntries(Object.keys(blocks).map(type => [type, VerticalBlock]));
export const edgeOptions = {
  markerEnd: { type: MarkerType.ArrowClosed, color: '#b6a4ff', width: 18, height: 18 },
  interactionWidth: 24,
};
