import type { ExecutionDetail } from './execution';
import type { ModelBinding } from './models';

// USD per million tokens, with up to six decimal places. Monetary amounts
// travel as decimal strings so even a single token need not round to $0.00.
export type Rates = { input: number; output: number };
export type Receipt = {
  input: number | null;
  output: number | null;
  total: number | null;
  cost: string | null;
  source: 'provider' | 'estimate' | 'unknown';
};
export type UsageStep = {
  nodeId: string;
  provider: string | null;
  model: string | null;
  kind: ModelBinding['kind'] | null;
  receipt: Receipt | null;
};

export function detailUsage(run: ExecutionDetail): UsageStep[] {
  const started = new Set<string>();
  const receipts = new Map<string, Receipt>();
  for (const event of run.events) {
    if (event.nodeId && event.status === 'running') started.add(event.nodeId);
    if (event.status === 'usage') receipts.set(event.nodeId, event.usage);
  }
  return run.graph.nodes.filter(n => started.has(n.id) && (n.type === 'agent' || n.type === 'llm')).map(({ id }) => {
    const binding = run.models && Object.hasOwn(run.models.bindings, id) ? run.models.bindings[id] : undefined;
    return {
      nodeId: id, provider: binding?.provider ?? null, model: binding?.model ?? null, kind: binding?.kind ?? null,
      receipt: receipts.get(id) ?? null,
    };
  });
}

export function dollars(units: bigint) {
  const digits = units.toString().padStart(13, '0');
  return `${digits.slice(0, -12)}.${digits.slice(-12).replace(/0+$/, '').padEnd(2, '0')}`;
}

function units(amount: string) {
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole + fraction.padEnd(12, '0'));
}

// Only live steps enter monetary and token totals. Missing fields are counted
// separately: a known subtotal (even $0) is not a complete total.
export function summarize(steps: UsageStep[]) {
  function tokens(key: 'input' | 'output' | 'total') {
    let known = 0, sum = 0n;
    for (const { receipt } of steps) {
      const value = receipt?.[key];
      if (value != null) { known++; sum += BigInt(value); }
    }
    return { value: known ? sum.toString() : null, missing: steps.length - known };
  }
  let actual = 0n, estimate = 0n, reported = 0, estimated = 0;
  for (const { receipt } of steps) {
    if (receipt?.cost == null) continue;
    if (receipt.source === 'provider') { actual += units(receipt.cost); reported++; }
    if (receipt.source === 'estimate') { estimate += units(receipt.cost); estimated++; }
  }
  return {
    steps: steps.length, input: tokens('input'), output: tokens('output'), total: tokens('total'),
    cost: reported + estimated ? dollars(actual + estimate) : null,
    actual: reported ? dollars(actual) : null, estimate: estimated ? dollars(estimate) : null,
    unpriced: steps.length - reported - estimated,
  };
}
