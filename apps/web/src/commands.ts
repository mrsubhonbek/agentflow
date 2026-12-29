import type { Workflow } from '@agentflow/shared';
import { launch } from './execution.js';
import { loadWorkflow, recentWorkflows } from './workflows.js';

const destinations = [
  { id: 'new-workflow', label: 'Create workflow', hash: '#workflows/new' },
  { id: 'new-agent', label: 'Create agent', hash: '#agents/new' },
  { id: 'templates', label: 'Open Templates', hash: '#templates' },
  { id: 'executions', label: 'Open Executions', hash: '#executions' },
  { id: 'settings', label: 'Open Settings', hash: '#settings' },
] as const;

export type Command = { id: string; label: string; workflowId?: string };
export type CommandResult = 'dispatched' | 'cancelled' | { message: string };

// One instance per opening. The caller supplies saved summaries and the
// editor's live dirty/saving ref, never an editor graph or a launch mode.
export function createCommands(items: readonly Workflow[], unsaved: { readonly current: boolean }) {
  const recent = recentWorkflows(items).map(({ id, name }) => ({
    id: `run:${id}`, label: `Run ${name} in Demo`, workflowId: id,
  }));
  const commands: Command[] = [...destinations.map(({ id, label }) => ({ id, label })), ...recent];
  let starting = false;

  function search(query: string): Command[] {
    const terms = query.toLowerCase().trim().split(/\s+/);
    return commands.filter(({ id, label, workflowId }) => {
      const text = `${label} ${id}${workflowId ? ' recent workflow' : ''}`.toLowerCase();
      return terms.every(term => text.includes(term));
    }).map(item => ({ ...item }));
  }

  async function execute(id: string, signal: AbortSignal): Promise<CommandResult> {
    if (signal.aborted || starting) return 'cancelled';
    const destination = destinations.find(item => item.id === id);
    if (destination) {
      // Normal hash navigation owns the discard prompt and form lifecycle.
      location.hash = destination.hash;
      return 'dispatched';
    }

    const command = recent.find(item => item.id === id);
    if (!command) return 'cancelled';
    const blocked = { message: 'Save your workflow changes before running in Demo.' };
    if (unsaved.current) return blocked;
    const origin = location.href;
    const cancelled = () => signal.aborted || location.href !== origin;
    starting = true;
    try {
      const saved = await loadWorkflow(command.workflowId, signal);
      if (cancelled()) return 'cancelled';
      if (!saved) return { message: 'Workflow not found.' };
      if (unsaved.current) return blocked;
      if (!window.confirm(`Run saved workflow “${saved.name}” (${saved.id}) in Demo mode?`)) return 'cancelled';
      if (cancelled()) return 'cancelled';
      if (unsaved.current) return blocked;
      // launch sends the persisted graph as a version check. Once submitted,
      // a disconnected POST may have committed; never resend it automatically.
      const result = await launch(saved.id, saved.graph, false);
      if (!('id' in result)) return { message: result.message };
      if (!cancelled() && !unsaved.current) location.hash = `#executions/${result.id}`;
      return 'dispatched';
    } catch {
      return cancelled() ? 'cancelled' : { message: 'Can’t load this workflow.' };
    } finally {
      starting = false;
    }
  }

  return { search, execute };
}
