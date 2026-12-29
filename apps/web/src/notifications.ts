import type { ExecutionNotification } from '@agentflow/shared';

export type NotificationItem = ExecutionNotification & { read: boolean };
export type NotificationFeed = { items: NotificationItem[]; unread: number };

// Each read is monotonic. Independent keys also avoid overwriting another
// tab's reads. No event text or workflow data is stored in the browser.
const readKey = (id: string) => `agentflow.notification.read:${id}`;

export function createNotificationCenter() {
  let items = new Map<string, NotificationItem>();
  let generation = 0;

  function snapshot(): NotificationFeed {
    const list = [...items.values()];
    return { items: list, unread: list.filter(item => !item.read).length };
  }

  async function refresh(signal?: AbortSignal) {
    const request = ++generation;
    const timeout = AbortSignal.timeout(8000);
    const response = await fetch('/api/notifications', { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) throw new Error('Notifications unavailable.');
    const events: ExecutionNotification[] = await response.json();
    if (request !== generation || signal?.aborted) return snapshot();
    const next = new Map<string, NotificationItem>();
    for (const event of events) {
      if (next.has(event.id)) continue;
      let read = event.historical || items.get(event.id)?.read === true;
      try {
        read ||= localStorage.getItem(readKey(event.id)) === '1';
      } catch {
        // Storage may be disabled. Keep reads in this tab for its lifetime.
      }
      next.set(event.id, { ...event, read });
    }
    items = next;
    return snapshot();
  }

  function markRead(ids: readonly string[]) {
    for (const id of ids) {
      const item = items.get(id);
      if (!item || item.read) continue;
      items.set(id, { ...item, read: true });
      try {
        localStorage.setItem(readKey(id), '1');
      } catch {
        // The in-memory read still applies when persistence is unavailable.
      }
    }
    return snapshot();
  }

  return { refresh, markRead, snapshot };
}
