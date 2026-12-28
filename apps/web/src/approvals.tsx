import { useState } from 'react';
import { blocks, type ApprovalEntry, type Decision } from '@agentflow/shared';
import { More, shortId, useCollection } from './history.js';
import { Icon } from './icons.js';
import './approvals.css';

const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'medium' });

function Mode({ live }: { live: boolean }) {
  return <strong className="approval-mode" data-live={live}>
    {live ? 'Live · Real actions possible' : 'Demo · Simulation only'}
  </strong>;
}

function Request({ item }: { item: ApprovalEntry }) {
  return (
    <div className="request">
      <div className="request-heading">
        <span className="tile"><Icon name="approval" size={22} /></span>
        <div><h3>{item.label}</h3>
          <a href={`#executions/${item.executionId}`}>{item.workflow} · Run {shortId(item.executionId)} · Node {item.nodeId} ↗</a>
        </div>
        <time dateTime={item.requestedAt}>{date.format(new Date(item.requestedAt))}</time>
      </div>
      <div className="request-mode" data-live={item.live}>
        <Mode live={item.live} />
        {item.live ? 'Approval can trigger real external calls, change data or incur charges.'
          : 'No external calls or charges. The action is simulated.'}
      </div>
      <div className="workflow-message">
        <small>Workflow message</small>
        <p className="request-question" dir="auto">{item.request.trim() || 'No message provided.'}</p>
      </div>
      <div className="request-data">
        <div>
          <h4>Protected actions</h4>
          {item.actions.map(action => (
            <section key={`${action.id}-${action.port}`}>
              <strong><Icon name={action.type} size={16} />{blocks[action.type].title} · {action.label}</strong>
              <small>Node {action.id} · Input {action.port}</small>
              {action.parameters.destination && action.parameters.arguments ? <>
                <pre>{action.parameters.tool} · {action.parameters.destination}</pre>
                <h4>Actual arguments</h4><pre>{action.parameters.arguments}</pre>
              </> : <pre>{JSON.stringify(action.parameters, null, 2)}</pre>}
            </section>
          ))}
        </div>
        <div>
          <h4>Input & context</h4>
          <pre>{JSON.stringify({ input: item.input, context: item.context }, null, 2)}</pre>
        </div>
      </div>
    </div>
  );
}

export function Approvals({ id }: { id?: string }) {
  const examples = useCollection<ApprovalEntry>('/api/approvals?examples=true');
  const user = useCollection<ApprovalEntry>('/api/approvals');
  const [mine, setMine] = useState(false);
  const [sending, setSending] = useState('');
  const [notice, setNotice] = useState('');
  const [limit, setLimit] = useState(12);
  const source = id ? [user, examples].find(s => s.items?.some(row => row.executionId === id)) : mine ? user : examples;
  const entries = source ? source.items?.filter(row => !id || row.executionId === id)
    : user.items && examples.items ? [] : undefined;
  const error = source ? source.error : user.error || examples.error;
  function refresh() {
    examples.refresh();
    user.refresh();
  }

  async function decide(item: ApprovalEntry, decision: Decision) {
    setSending(item.key);
    setNotice('');
    try {
      const response = await fetch(`/api/executions/${item.executionId}/approvals/${item.nodeId}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: item.key, decision }), signal: AbortSignal.timeout(10000),
      });
      if (response.status === 409) setNotice('This request has changed or was already decided. Check the latest details.');
      else if (!response.ok) throw new Error();
      else setNotice(decision === 'approved' ? 'Approved. Execution will resume.' : 'Rejected. The protected action will not run.');
    } catch {
      setNotice('Could not confirm the decision. Check history before trying again.');
    } finally {
      // Do not re-enable a stale decision while the authoritative list reloads.
      (item.example ? examples : user).invalidate();
      setSending('');
    }
  }
  const pending = entries?.filter(item => !item.decision);
  const history = entries?.filter(item => item.decision).sort((a, b) => Date.parse(b.decidedAt!) - Date.parse(a.decidedAt!));
  return (
    <main className="container approvals">
      <div className="page-title">
        <h1>Approvals</h1>
        {id ? <a className="secondary" href={`#executions/${id}`}>Run {shortId(id)} <Icon name="arrow" /></a>
          : <button className="secondary" onClick={refresh}><Icon name="history" />Refresh</button>}
      </div>
      {id ? <a className="all-requests" href="#approvals">All approvals {source && `· ${source === examples ? 'Demo example' : 'My run'}`}</a>
        : <div className="switcher">
          {[examples, user].map(s => <button key={s === user ? 'mine' : 'examples'} aria-pressed={s === source}
            disabled={!!sending} onClick={() => { setMine(s === user); setNotice(''); setLimit(12); }}>
            {s === user ? 'My runs' : 'Demo examples'} · {s.error ? '—' : s.items?.filter(a => !a.decision).length ?? '…'}
          </button>)}
        </div>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">Could not refresh approvals. <button onClick={refresh}>Retry</button></p>}
      {!entries && !error && <p role="status">Loading approvals…</p>}
      {pending && <>
        <h2>Pending review <span>{pending.length}</span></h2>
        {!pending.length && <section className="panel empty"><Icon name="approval" size={28} /><p>No pending requests.</p></section>}
        {pending.map(item => (
          <article className="panel" key={item.key}>
            <details open={!!id || item === pending[0]} className="pending">
              <summary>{item.workflow} · {shortId(item.executionId)} <Mode live={item.live} /></summary>
              <Request item={item} />
              <footer>
                <span><Mode live={item.live} />One decision for this run and these parameters only.</span>
                <button className="secondary" disabled={!!sending || error} onClick={() => decide(item, 'rejected')}>Reject</button>
                <button className="primary" disabled={!!sending || error} onClick={() => decide(item, 'approved')}>Approve</button>
              </footer>
            </details>
          </article>
        ))}
      </>}
      {history && <>
        <h2>Decision history <span>{history.length}</span></h2>
        <section className="panel">
          {!history.length && <p className="no-decisions">No decisions yet.</p>}
          {history.slice(0, limit).map(item => (
            <details key={item.key} className="decision">
              <summary>
                <span className="run-status" data-status={item.decision}>{item.decision}</span>
                <div><Mode live={item.live} /><strong>{item.label}</strong></div>
                <span>{item.workflow} · {shortId(item.executionId)}</span>
                <time dateTime={item.decidedAt!}>{date.format(new Date(item.decidedAt!))}</time>
                <Icon name="next" size={16} />
              </summary>
              <Request item={item} />
            </details>
          ))}
          <More shown={limit} total={history.length} next={() => setLimit(limit + 20)} />
        </section>
      </>}
    </main>
  );
}
