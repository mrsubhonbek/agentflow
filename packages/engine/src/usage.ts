import { dollars, type ModelBinding, type Receipt } from '@agentflow/shared';

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function sum(base: unknown, ...extra: unknown[]) {
  let total = count(base);
  for (const value of extra) {
    if (value == null) continue;
    const n = count(value);
    if (total === null || n === null) return null;
    total = count(total + n);
  }
  return total;
}

function reportedCost(data: Fields) {
  // An unqualified "cost" may be credits or a different currency.
  const usd = data.cost_usd ?? (data.currency === 'USD' ? data.cost : null);
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0 || usd > 1e9) return null;
  const decimal = usd.toFixed(12);
  return Number(decimal) === usd ? dollars(BigInt(decimal.replace('.', ''))) : null;
}

export function meter({ kind, rates }: ModelBinding) {
  let input: number | null = null, output: number | null = null, total: number | null = null;
  let cost: string | null = null;
  let start: Fields = {};
  function observe(frame: Fields) {
    let data = fields(frame.usage);
    if (kind === 'anthropic') {
      if (frame.type === 'message_start') {
        start = fields(fields(frame.message).usage);
        input = sum(start.input_tokens, start.cache_creation_input_tokens, start.cache_read_input_tokens);
        return; // initial output_tokens is not the final generated count
      }
      if (frame.type !== 'message_delta') return;
      const merged = { ...start, ...data };
      input = sum(merged.input_tokens, merged.cache_creation_input_tokens, merged.cache_read_input_tokens);
      output = count(data.output_tokens); // cumulative, not increments
    } else if (kind === 'gemini') {
      data = fields(frame.usageMetadata);
      input = sum(data.promptTokenCount, data.toolUsePromptTokenCount);
      output = sum(data.candidatesTokenCount, data.thoughtsTokenCount);
      total = count(data.totalTokenCount);
    } else if (kind === 'ollama') {
      if (frame.done !== true) return;
      input = count(frame.prompt_eval_count);
      output = count(frame.eval_count);
    } else {
      if (!frame.usage) return;
      input = count(data.prompt_tokens);
      output = count(data.completion_tokens);
      total = count(data.total_tokens);
    }
    cost = reportedCost(data);
  }
  function receipt(): Receipt {
    const combined = input !== null && output !== null ? count(input + output) : null;
    // A total smaller than its own components cannot be used to claim zero
    // consumption. A larger total can include categories not priced here.
    const inconsistent = total !== null && total < (input ?? 0) + (output ?? 0);
    const tokens = { input, output, total: inconsistent ? null : total ?? combined };
    if (cost !== null) return { ...tokens, source: 'provider', cost };
    if (rates && input !== null && output !== null && combined !== null && combined === tokens.total) {
      const amount = BigInt(input) * BigInt(Math.round(rates.input * 1e6)) +
        BigInt(output) * BigInt(Math.round(rates.output * 1e6));
      return { ...tokens, source: 'estimate', cost: dollars(amount) };
    }
    return { ...tokens, source: 'unknown', cost: null };
  }
  return { observe, receipt };
}
