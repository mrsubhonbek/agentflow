import { useEffect, useState } from 'react';
import { canResume, type Execution, type ExecutionDetail, type ExecutionEvent, type WorkflowGraph } from '@agentflow/shared';

export type LaunchError = { message: string; nodeId?: string };

export async function launch(id: string, graph?: WorkflowGraph, live = false): Promise<Execution | LaunchError> {
  const url = graph ? `/api/workflows/${id}/executions` : `/api/executions/${id}/rerun`;
  try {
    const response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ graph, live: live || undefined }), signal: AbortSignal.timeout(10000),
    });
    if (response.ok) return await response.json();
    if (response.status === 400) {
      const { issues, message } = await response.json();
      const issue = issues?.find((item: LaunchError) => item.nodeId) ?? issues?.[0];
      return issue ?? { message: message || 'Check the workflow settings.' };
    }
    if (response.status === 409) return { message: graph ? 'Saved workflow changed. Reload before running.' : 'Original run mode unavailable.' };
  } catch {
    // A disconnected POST may already be committed. Never automatically repeat it.
  }
  return { message: 'Could not confirm launch. Check Executions before retrying.' };
}

export function appendEvent(run: ExecutionDetail, event: ExecutionEvent): ExecutionDetail {
  if (event.seq <= run.events.length) return run;
  if (event.seq !== run.events.length + 1) throw new Error('Missing execution event');
  return {
    ...run, events: [...run.events, event],
    status: event.nodeId === null ? event.status : run.status,
  };
}

export function useExecution(id?: string, follow = true) {
  const [detail, setDetail] = useState<ExecutionDetail>();
  const [connection, setConnection] = useState<'open' | 'missing' | 'lost' | 'retrying'>('open');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    setConnection('open');
    if (!id) return;
    const request = new AbortController();
    let stream: EventSource | undefined;
    let timer: number;
    let run: ExecutionDetail;
    let failures = 0;
    function reconnect() {
      stream?.close();
      if (request.signal.aborted) return;
      if (++failures > 5) {
        setConnection('lost');
        return;
      }
      setConnection('retrying');
      timer = window.setTimeout(() => run ? subscribe() : load(), 750 * failures);
    }
    function subscribe() {
      if (!canResume(run.status)) return;
      const source = new EventSource(`/api/executions/${id}/events?after=${run.events.length}`);
      stream = source;
      source.onopen = () => setConnection('open');
      source.onmessage = event => {
        try {
          run = appendEvent(run, JSON.parse(event.data));
          failures = 0;
          setDetail(run);
          if (!canResume(run.status)) source.close();
        } catch {
          reconnect();
        }
      };
      source.onerror = reconnect;
    }
    async function load() {
      try {
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
        const response = await fetch(`/api/executions/${id}`, { signal });
        if (response.status === 404 || response.status === 400) return setConnection('missing');
        if (!response.ok) throw new Error();
        run = await response.json();
        if (request.signal.aborted) return;
        setDetail(run);
        setConnection('open');
        if (follow) subscribe();
      } catch {
        reconnect();
      }
    }
    void load();
    return () => {
      request.abort();
      stream?.close();
      window.clearTimeout(timer);
    };
  }, [id, retry, follow]);
  return {
    run: detail?.id === id ? detail : undefined,
    notice: { open: '', missing: 'Execution not found.', lost: 'Connection lost.', retrying: 'Reconnecting…' }[connection],
    missing: connection === 'missing',
    reconnect: connection === 'lost' ? () => setRetry(value => value + 1) : undefined,
  };
}

export type StepEvent = Extract<ExecutionEvent, { nodeId: string }>;

export function stepEvents(run?: Pick<ExecutionDetail, 'events'>) {
  const steps = new Map<string, StepEvent>();
  for (const event of run?.events ?? []) {
    if (event.nodeId && event.status !== 'delta' && event.status !== 'usage') steps.set(event.nodeId, event);
  }
  return steps;
}

export function eventText(event: ExecutionEvent) {
  if (event.status === 'usage') return `${event.usage.total ?? 'Unknown'} tokens · ${
    event.usage.cost === null ? 'Cost unknown' : `$${event.usage.cost} (${event.usage.source})`}`;
  if (event.nodeId === null || event.status === 'delta' || event.status === 'calling') return event.message;
  const step = event.result;
  if (step?.status === 'failed') return step.message;
  if (step?.status === 'waiting') return step.request;
  if (step?.status === 'completed') {
    if (step.branch) return `Branch: ${step.branch}`;
    return typeof step.output === 'string' ? step.output : JSON.stringify(step.output);
  }
}
