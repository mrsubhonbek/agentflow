import type { RunContext, Value } from './types';

type Predicate = (input: Value, context: RunContext) => boolean;

export function lookup(path: string, input: Value, context: RunContext): Value | undefined {
  const keys = path.split('.');
  let value: Value = keys[0] === 'context' ? context : input;
  if (keys[0] === 'input' || keys[0] === 'context') keys.shift();
  for (const key of keys) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, Value>)[key];
  }
  return value;
}

// A condition is a boolean, a data path, or a single comparison with a JSON scalar.
// No calls, computed properties, variables outside the run, or coercive comparisons.
export function parseCondition(expression: string): Predicate | undefined {
  const source = expression.trim();
  if (source === 'true' || source === 'false') return () => source === 'true';
  const match = /^([a-zA-Z_][\w.-]*)\s*(?:(===|!==|==|!=|>=|<=|>|<)\s*(.+))?$/.exec(source);
  if (!match) return;
  const [, path, operator, literal] = match;
  if (path.split('.').some(key => !key || ['__proto__', 'constructor', 'prototype'].includes(key))) return;
  if (!operator) return (input, context) => Boolean(lookup(path, input, context));

  let right: unknown;
  try {
    right = JSON.parse(literal);
  } catch {
    return;
  }
  if (right !== null && typeof right === 'object') return;
  if (typeof right === 'number' && !Number.isFinite(right)) return;
  if (/[<>]/.test(operator) && typeof right !== 'number') return;

  return (input, context) => {
    const left = lookup(path, input, context);
    if (left === undefined) return false;
    if (operator === '==' || operator === '===') return left === right;
    if (operator === '!=' || operator === '!==') return left !== right;
    if (typeof left !== 'number' || typeof right !== 'number') return false;
    switch (operator) {
      case '>': return left > right;
      case '<': return left < right;
      case '>=': return left >= right;
      default: return left <= right;
    }
  };
}

export function render(template: string, input: Value, context: RunContext) {
  return template.replace(/\{\{\s*((?:input|context)(?:\.[\w-]+)*)\s*\}\}/g, (_, path: string) => {
    const value = lookup(path, input, context);
    if (value === undefined) return '';
    return typeof value === 'string' ? value : JSON.stringify(value);
  });
}
