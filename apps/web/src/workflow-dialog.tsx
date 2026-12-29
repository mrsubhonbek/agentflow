import { useEffect, useRef, useState, type FormEvent } from 'react';
import { descriptionLimit, nameLimit, parseWorkflow, type Workflow } from '@agentflow/shared';
import { Icon } from './icons.js';

export function WorkflowDialog({ value, close, saved }: {
  value: Workflow | 'new';
  close: () => void;
  saved: (item: Workflow) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector('input')?.focus();
    return () => element.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const input = parseWorkflow(Object.fromEntries(new FormData(event.currentTarget)));
    if ('error' in input) {
      setError(input.error);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/workflows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error();
      const workflow = await response.json();
      dialog.current?.close();
      saved(workflow);
    } catch {
      setError('Couldn’t confirm the save. Check your connection and workflow list before retrying.');
      setSaving(false);
    }
  }

  return (
    <dialog aria-labelledby="dialog-title" ref={dialog} onClose={close} onCancel={event => {
      if (saving) event.preventDefault();
    }}>
      <div className="dialog-heading">
        <span className="tile"><Icon name="flow" size={21} /></span>
        <h2 id="dialog-title">{value === 'new' ? 'New workflow' : 'Workflow details'}</h2>
        <button className="close" aria-label="Close" disabled={saving} onClick={() => dialog.current?.close()}><Icon name="close" /></button>
      </div>
      {value === 'new' ? (
        <form noValidate onSubmit={submit} onInput={() => setError('')}>
          <label>
            Workflow name
            <input name="name" required maxLength={nameLimit} placeholder="e.g. Weekly research digest" disabled={saving} />
          </label>
          <label>
            Description <span>(optional)</span>
            <textarea name="description" rows={4} maxLength={descriptionLimit}
              placeholder="What should this workflow do?" disabled={saving} />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="actions">
            <button type="button" className="secondary" disabled={saving} onClick={() => dialog.current?.close()}>Cancel</button>
            <button className="primary" disabled={saving}>{saving ? 'Saving…' : 'Create workflow'}</button>
          </div>
        </form>
      ) : (
        <article>
          <h3 dir="auto">{value.name}</h3>
          <p dir="auto">{value.description || 'No description'}</p>
          <time dateTime={value.createdAt}>Created {new Date(value.createdAt).toLocaleString('en-US')}</time>
          <div className="actions">
            <a className="primary" href={`#workflows/${value.id}`}>Open editor <Icon name="arrow" /></a>
          </div>
        </article>
      )}
    </dialog>
  );
}
