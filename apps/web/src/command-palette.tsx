import { useEffect, useRef, useState } from 'react';
import { createCommands } from './commands.js';
import { Icon } from './icons.js';
import { loadWorkflows } from './workflows.js';
import './command-palette.css';

type Props = { unsaved: { readonly current: boolean }; localOnly?: boolean };
const icons: Record<string, Parameters<typeof Icon>[0]['name']> = {
  'new-workflow': 'flow', 'new-agent': 'agent', templates: 'layers', executions: 'history', settings: 'settings',
};

export function CommandPalette(props: Props) {
  const [open, setOpen] = useState(false);
  // Closing can cancel graph loading, but not a POST already sent. Keep the
  // lock across a quick close/reopen until that request settles.
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const previous = useRef<HTMLElement | null>(null);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.key.toLowerCase() !== 'k' ||
          event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role=textbox]'))) return;
      event.preventDefault();
      if (event.repeat) return;
      previous.current = target instanceof HTMLElement && target !== document.body ? target : trigger.current;
      setOpen(true);
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  return <>
    <button className="command-trigger" ref={trigger} aria-label="Command palette" aria-keyshortcuts="Control+k"
      title="Command palette (Ctrl+K)" aria-haspopup="dialog" onClick={() => {
        previous.current = trigger.current;
        setOpen(true);
      }}>
      <Icon name="search" size={20} /><kbd>Ctrl K</kbd>
    </button>
    {open && <PaletteDialog {...props} busy={busy} setBusy={setBusy} close={() => {
      setOpen(false);
      previous.current?.focus();
    }} />}
  </>;
}

function PaletteDialog({ unsaved, localOnly, busy, setBusy, close }: Props & {
  busy: boolean; setBusy: (value: boolean) => void; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [controller] = useState(() => new AbortController());
  const [commands, setCommands] = useState(() => createCommands([], unsaved));
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(!localOnly);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const results = commands.search(query);
  const active = results[index];

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    input.current?.focus();
    return () => {
      controller.abort();
      element.close();
    };
  }, [controller]);

  useEffect(() => {
    if (localOnly) return;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
    loadWorkflows(signal).then(items => {
      if (!controller.signal.aborted) setCommands(createCommands(items, unsaved));
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
  }, [attempt, controller, localOnly, unsaved]);

  useEffect(() => {
    dialog.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [active?.id]);

  function dismiss() {
    controller.abort();
    dialog.current?.close();
    close();
  }

  async function choose(id: string) {
    if (busy || controller.signal.aborted) return;
    setBusy(true);
    setError('');
    const result = await commands.execute(id, controller.signal);
    setBusy(false);
    if (controller.signal.aborted) return;
    if (result === 'dispatched') return dismiss();
    if (result !== 'cancelled') setError(result.message);
    input.current?.focus();
  }

  return (
    <dialog ref={dialog} className="command-palette" aria-label="Command palette"
      onCancel={event => { event.preventDefault(); dismiss(); }} onKeyDown={event => event.stopPropagation()}>
      <div className="command-search">
        <Icon name="search" size={22} />
        <input ref={input} role="combobox" aria-label="Search commands" autoComplete="off" placeholder="Search commands…"
          aria-controls="command-results" aria-expanded="true" aria-autocomplete="list"
          aria-activedescendant={active && `command-${index}`} readOnly={busy} value={query}
          onChange={event => { setQuery(event.target.value); setIndex(0); setError(''); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || busy || !active) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const step = event.key === 'ArrowDown' ? 1 : -1;
              setIndex((index + step + results.length) % results.length);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              if (!event.repeat) void choose(active.id);
            }
          }} />
        <button aria-label="Close command palette" onClick={dismiss}><Icon name="close" /></button>
      </div>
      {failed && <div role="alert">Couldn’t load recent workflows. <button onClick={() => {
        setFailed(false);
        setLoading(true);
        setAttempt(n => n + 1);
        input.current?.focus();
      }}>Retry</button></div>}
      {error && <div role="alert">{error}</div>}
      <div id="command-results" role="listbox" aria-label="Commands">
        {results.map((item, i) => <button key={item.id} id={`command-${i}`} role="option" tabIndex={-1}
          aria-selected={i === index} disabled={busy} onClick={() => { setIndex(i); void choose(item.id); }}>
          <Icon name={item.workflowId ? 'play' : icons[item.id]} />
          <span>{item.label}{item.workflowId && <code>{item.workflowId}</code>}</span>
          {i === index && <kbd aria-hidden="true">↵</kbd>}
        </button>)}
      </div>
      {loading && <p role="status">Loading recent workflows…</p>}
      {!loading && !active && <p role="status">No matching commands.</p>}
      {busy && <p role="status">Preparing Demo run…</p>}
      <footer><span>↑ ↓ Navigate</span><span>Enter Select</span><span>Esc Close</span></footer>
    </dialog>
  );
}
