import { useEffect, useRef, useState } from 'react';
import { shortId } from './history.js';
import { Icon } from './icons.js';
import { createNotificationCenter, type NotificationFeed } from './notifications.js';
import './notifications.css';

const kinds = {
  completed: ['Execution completed', 'check'],
  failed: ['Execution failed', 'failed'],
  approval_required: ['Approval required', 'approval'],
  resumed: ['Execution resumed', 'play'],
  provider_connection_failed: ['Provider connection failed', 'server'],
} as const;
const sources = { examples: 'Demo example', demo: 'Demo', live: 'Live' };
const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'medium' });

export function NotificationCenter() {
  const [center] = useState(createNotificationCenter);
  const [feed, setFeed] = useState<NotificationFeed>();
  const [error, setError] = useState(false);
  const [version, setVersion] = useState(0);
  const [open, setOpen] = useState(false);
  const bell = useRef<HTMLButtonElement>(null);
  const refresh = () => setVersion(n => n + 1);

  useEffect(() => {
    const request = new AbortController();
    let timer: number;
    async function load() {
      try {
        const next = await center.refresh(request.signal);
        if (request.signal.aborted) return;
        setFeed(next);
        setError(false);
      } catch {
        if (request.signal.aborted) return;
        setError(true);
      }
      timer = window.setTimeout(load, 3000);
    }
    if (!document.hidden) void load();
    window.addEventListener('online', refresh);
    window.addEventListener('storage', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      request.abort();
      window.clearTimeout(timer);
      window.removeEventListener('online', refresh);
      window.removeEventListener('storage', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [center, version]);

  const count = feed ? `${feed.unread} unread` : error ? 'Unavailable' : 'Loading…';
  return <>
    <button className="notification-bell" ref={bell} aria-haspopup="dialog"
      aria-label={`Notifications, ${count}${error && feed ? ', update failed' : ''}`}
      onClick={() => {
        setOpen(true);
        refresh();
      }}>
      <Icon name="bell" size={21} />
      {!!feed?.unread && <span>{feed.unread > 99 ? '99+' : feed.unread}</span>}
      {error && <b>!</b>}
    </button>
    {open && <NotificationPanel feed={feed} count={count} error={error} refresh={refresh}
      markRead={ids => setFeed(center.markRead(ids))} close={() => {
        setOpen(false);
        bell.current?.focus();
      }} />}
  </>;
}

function NotificationPanel({ feed, count, error, refresh, markRead, close }: {
  feed?: NotificationFeed; count: string; error: boolean; refresh: () => void;
  markRead: (ids: string[]) => void; close: () => void;
}) {
  const [limit, setLimit] = useState(25);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog className="notifications" aria-labelledby="notifications-title" ref={dialog}
      onKeyDown={event => event.stopPropagation()} onClose={close}>
      <div className="notification-title">
        <h2 id="notifications-title">Notifications</h2>
        <button aria-label="Close notifications" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
      </div>
      <div className="notification-actions">
        <span aria-live="polite">{count}</span>
        <button aria-disabled={!feed?.unread} onClick={() => {
          if (feed?.unread) markRead(feed.items.map(item => item.id));
        }}>Mark all as read</button>
      </div>
      {error && <div role="alert">Couldn’t refresh notifications. <button onClick={() => {
        dialog.current?.querySelector('button')?.focus();
        refresh();
      }}>Retry</button></div>}
      {feed && !feed.items.length && <p>No notifications yet.</p>}
      {feed && feed.items.length > 0 && <div className="notification-list">
        <ul>
          {feed.items.slice(0, limit).map(item => {
            const [label, icon] = kinds[item.type];
            const target = item.type === 'approval_required' ? 'approvals' : 'executions';
            return <li key={item.id} data-read={item.read} data-kind={item.type}>
              <a href={`#${target}/${item.executionId}`} onClick={() => dialog.current?.close()}>
                <span className="notification-icon"><Icon name={icon} /></span>
                <span>
                  <strong>{label}</strong>
                  <small>{sources[item.source]} · Run {shortId(item.executionId)}</small>
                  <time dateTime={item.at}>{date.format(new Date(item.at))}</time>
                </span>
              </a>
              {!item.read && <button aria-label="Mark as read" title="Mark as read" onClick={event => {
                event.currentTarget.parentElement?.querySelector('a')?.focus();
                markRead([item.id]);
              }}><Icon name="check" size={20} /></button>}
            </li>;
          })}
        </ul>
        {limit < feed.items.length && <button onClick={() => setLimit(n => n + 25)}>Show more</button>}
      </div>}
    </dialog>
  );
}
