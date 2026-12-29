import { afterEach, expect, test, vi } from 'vitest';
import { createCommands } from '../src/commands.js';
import { loadWorkflows } from '../src/workflows.js';

const workflows = Array.from({ length: 5 }, (_, i) => ({
  id: `00000000-0000-4000-8000-00000000000${5 - i}`, name: 'Release notes',
  createdAt: '2026-03-01T10:00:00Z', description: 'private description',
}));
const saved = workflows[1];
const graph = { nodes: [{ id: 'start', type: 'trigger', position: { x: 0, y: 0 },
  data: { label: 'Trigger', config: { input: 'saved input' } } }], edges: [] };
const selected = `run:${saved.id}`;

function setup() {
  const request = vi.fn();
  const confirm = vi.fn(() => true);
  const unsaved = { current: false };
  const controller = new AbortController();
  const location = new URL('http://localhost/#workflows');
  vi.stubGlobal('location', location);
  vi.stubGlobal('window', { confirm });
  vi.stubGlobal('fetch', request);
  const commands = createCommands(workflows, unsaved);
  const run = () => commands.execute(selected, controller.signal);
  return { request, confirm, unsaved, controller, location, commands, run };
}
afterEach(() => vi.unstubAllGlobals());

test('opening and searching do not execute; empty history keeps form and navigation commands', () => {
  const { commands, request, confirm, location } = setup();
  const empty = createCommands([], { current: false });
  expect(empty.search('  ').map(item => item.id)).toEqual([
    'new-workflow', 'new-agent', 'templates', 'executions', 'settings',
  ]);
  expect(empty.search('run')).toEqual([]);
  expect(commands.search('  AgENt   create ').map(item => item.id)).toEqual(['new-agent']);
  expect(commands.search('NEW work').map(item => item.id)).toEqual(['new-workflow']);
  expect(commands.search('exec').map(item => item.id)).toEqual(['executions']);
  expect(commands.search('unknown')).toEqual([]);
  const recent = commands.search('  NOTES demo   run ');
  expect(commands.search('run recent workflow')).toEqual(recent);
  expect(recent.map(item => item.workflowId)).toEqual(workflows.slice(0, 4).map(w => w.id));
  expect(commands.search(saved.id)).toEqual([recent[1]]);
  expect(new Set(recent.map(item => item.id)).size).toBe(4);
  expect(JSON.stringify(commands.search(''))).not.toContain('private');
  expect(request).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect(location.hash).toBe('#workflows');
});

test.each([
  ['new-workflow', '#workflows/new'], ['new-agent', '#agents/new'], ['templates', '#templates'],
  ['executions', '#executions'], ['settings', '#settings'],
])('%s requests only normal hash navigation, never saving or starting anything', async (id, hash) => {
  const { commands, request, location, controller } = setup();
  expect(await commands.execute(id, controller.signal)).toBe('dispatched');
  expect(location.hash).toBe(hash);
  expect(request).not.toHaveBeenCalled();
});

test('only the selected saved ID is loaded; no editor input or Live flag can reach launch', async () => {
  const { commands, request, run, confirm, location } = setup();
  const visible = commands.search(saved.id)[0];
  visible.workflowId = workflows[0].id;
  request.mockResolvedValueOnce(Response.json({ ...saved, graph, live: true }))
    .mockResolvedValueOnce(Response.json({ id: 'run-id', workflowId: saved.id, live: false }));
  expect(await run()).toBe('dispatched');
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0][0]).toBe(`/api/workflows/${saved.id}/graph`);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining(saved.id));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Demo'));
  const [url, options] = request.mock.calls[1];
  expect(url).toBe(`/api/workflows/${saved.id}/executions`);
  expect(options.method).toBe('POST');
  expect(JSON.parse(options.body)).toEqual({ graph });
  expect(location.hash).toBe('#executions/run-id');
});

test('unknown, non-recent, aborted and dirty editor actions cannot dispatch a run', async () => {
  const { commands, run, unsaved, controller, request, location } = setup();
  for (const id of ['run:unknown', `run:${workflows[4].id}`, 'live', '#agents/new']) {
    expect(await commands.execute(id, controller.signal)).toBe('cancelled');
  }
  unsaved.current = true;
  expect(await run()).toMatchObject({ message: expect.stringContaining('Save') });
  expect(unsaved.current).toBe(true);
  unsaved.current = false;
  controller.abort();
  expect(await run()).toBe('cancelled');
  expect(await commands.execute('new-workflow', controller.signal)).toBe('cancelled');
  expect(request).not.toHaveBeenCalled();
  expect(location.hash).toBe('#workflows');
});

test.each(['decline', 'close', 'edit', 'leave'])('no write on %s while preparing a Demo run', async mode => {
  const { request, controller, confirm, location, unsaved, run } = setup();
  request.mockResolvedValueOnce(Response.json({ ...saved, graph }));
  const pending = run();
  if (mode === 'decline') confirm.mockReturnValue(false);
  if (mode === 'close') controller.abort();
  if (mode === 'edit') unsaved.current = true;
  if (mode === 'leave') location.hash = '#agents';
  const result = await pending;
  if (mode === 'edit') expect(result).toHaveProperty('message');
  else expect(result).toBe('cancelled');
  expect(confirm).toHaveBeenCalledTimes(mode === 'decline' ? 1 : 0);
  expect(request).toHaveBeenCalledTimes(1);
  expect(location.hash).toBe(mode === 'leave' ? '#agents' : '#workflows');
});

test.each(['missing', 'wrong ID', 'invalid graph', 'offline'])('refuses %s without falling back to rerun', async mode => {
  const { request, run, confirm } = setup();
  if (mode === 'offline') request.mockRejectedValueOnce(new Error('private network error'));
  else if (mode === 'missing') request.mockResolvedValueOnce(new Response(null, { status: 404 }));
  else request.mockResolvedValueOnce(Response.json(mode === 'wrong ID' ? { ...workflows[0], graph } : saved));
  const result = await run();
  expect(result).toHaveProperty('message');
  expect(JSON.stringify(result)).not.toContain('private');
  expect(confirm).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(1);
});

test.each([400, 409, 503])('launch refusal %i does not retry or leave the originating page', async status => {
  const { request, location, run } = setup();
  request.mockResolvedValueOnce(Response.json({ ...saved, graph }))
    .mockResolvedValueOnce(Response.json({ message: 'Workflow is not runnable.' }, { status }));
  const result = await run();
  expect(result).toHaveProperty('message');
  if (status === 409) expect(result).toEqual({ message: 'Saved workflow changed. Reload before running.' });
  expect(request).toHaveBeenCalledTimes(2);
  expect(location.hash).toBe('#workflows');
});

test('double activation submits once; edits made after POST are not discarded', async () => {
  const { request, unsaved, run, location } = setup();
  request.mockResolvedValueOnce(Response.json({ ...saved, graph })).mockImplementationOnce(() => {
    unsaved.current = true;
    return Response.json({ id: 'started' });
  });
  const first = run();
  expect(await run()).toBe('cancelled');
  expect(await first).toBe('dispatched');
  expect(location.hash).toBe('#workflows');
  expect(unsaved.current).toBe(true);
  expect(request).toHaveBeenCalledTimes(2);
});

test('a disconnected POST is not retried or presented as a cancellation', async () => {
  const { request, run, location } = setup();
  request.mockResolvedValueOnce(Response.json({ ...saved, graph })).mockRejectedValueOnce(new Error('private error'));
  expect(await run()).toEqual({ message: 'Could not confirm launch. Check Executions before retrying.' });
  expect(location.hash).toBe('#workflows');
  expect(request).toHaveBeenCalledTimes(2);
});

test('the shared list loader fetches summaries only and reports unavailability', async () => {
  const { request, controller } = setup();
  request.mockResolvedValueOnce(Response.json(workflows)).mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect(await loadWorkflows(controller.signal)).toEqual(workflows);
  await expect(loadWorkflows(controller.signal)).rejects.toThrow('Can’t load workflows.');
  expect(request.mock.calls.every(([url]) => url === '/api/workflows')).toBe(true);
});
