import { afterEach, expect, test, vi } from 'vitest';
import type { ExecutionNotification } from '@agentflow/shared';
import { createNotificationCenter } from '../src/notifications.js';

function item(executionId: string, seq: number, historical = false): ExecutionNotification {
  return { executionId, seq, historical, id: `${executionId}:${seq}`, at: '2026-03-01T10:00:00Z',
    type: 'completed', source: 'examples' };
}
const feed = (items: ExecutionNotification[]) => new Response(JSON.stringify(items));
afterEach(() => vi.unstubAllGlobals());

test('180 seeds start read; new events on the same examples survive reconnect and page reload without duplicates', async () => {
  const initial = Array.from({ length: 180 }, (_, i) => item(`sample-${i}`, 25, true));
  const entries = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => entries.get(key),
    setItem: (key: string, value: string) => entries.set(key, value),
  });
  const request = vi.fn().mockResolvedValueOnce(feed(initial));
  vi.stubGlobal('fetch', request);
  const center = createNotificationCenter();
  expect((await center.refresh()).unread).toBe(0);
  expect(entries.size).toBe(0);
  const a = item('sample-1', 26), b = item('sample-2', 26);
  const updated = [a, a, b, ...initial];
  request.mockResolvedValueOnce(feed(updated));
  const fresh = await center.refresh();
  expect(fresh.items).toHaveLength(182);
  expect(fresh.unread).toBe(2);
  const seen = center.markRead([b.id, b.id, 'unknown']);
  expect(seen.unread).toBe(1);
  expect(entries.size).toBe(1);
  expect([...entries.values()]).toEqual(['1']);
  request.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(center.refresh()).rejects.toThrow('Notifications unavailable.');
  expect(center.snapshot()).toEqual(seen);
  request.mockResolvedValueOnce(feed(updated)).mockResolvedValueOnce(feed(updated));
  expect(await center.refresh()).toEqual(seen);
  const reloaded = createNotificationCenter();
  expect(await reloaded.refresh()).toEqual(seen);
  expect(reloaded.markRead(seen.items.map(n => n.id)).unread).toBe(0);
  expect(entries.size).toBe(2);
  expect(request.mock.calls.every(([url]) => url === '/api/notifications')).toBe(true);
});

test('late responses cannot roll back newer events or reads, even with browser storage disabled', async () => {
  const a = item('a', 1), b = item('b', 1);
  let release!: (response: Response) => void;
  const late = new Promise<Response>(resolve => { release = resolve; });
  const denied = () => { throw new Error('Storage disabled'); };
  vi.stubGlobal('localStorage', { getItem: denied, setItem: denied });
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(late).mockResolvedValueOnce(feed([b, a])).mockResolvedValueOnce(feed([b, a])));
  const center = createNotificationCenter();
  const older = center.refresh();
  expect((await center.refresh()).unread).toBe(2);
  const seen = center.markRead([a.id]);
  release(feed([a]));
  expect(await older).toEqual(seen);
  expect(await center.refresh()).toEqual(seen);
  expect(seen.unread).toBe(1);
});
