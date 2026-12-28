import { useEffect, useRef, useState } from 'react';
import { demoCatalog } from '@agentflow/shared';
import { Icon } from './icons.js';
import { playgroundLimits, streamPlayground, type PlaygroundMessage } from './playground.js';
import './playground.css';

const { agents, providers } = demoCatalog;
type Agent = typeof agents[number];
type Model = typeof providers[number];
type Turn = { question: string; answer: Awaited<ReturnType<typeof streamPlayground>> };
const contextTurns = (playgroundLimits.messages - 1) / 2;

function Conversation({ agent, model, temperature }: { agent: Agent; model: Model; temperature: number }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [partial, setPartial] = useState<string>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const streaming = partial !== undefined;

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, partial]);

  function stop(reset: boolean) {
    active.current?.abort();
    active.current = null;
    setPartial(undefined);
    setError('');
    if (reset) {
      setTurns([]);
      setDraft('');
    }
    setNotice(reset ? 'Chat reset.' : 'Response cancelled. Your draft is ready to edit.');
    input.current?.focus();
  }

  async function send() {
    if (active.current || !draft.trim()) return;
    const request = new AbortController();
    active.current = request;
    const question = draft.trim();
    const messages = turns.slice(-contextTurns).flatMap<PlaygroundMessage>(({ question, answer }) => [
      { role: 'user', text: question }, { role: 'assistant', text: answer.text },
    ]);
    messages.push({ role: 'user', text: question });
    setError('');
    setNotice('');
    setPartial('');
    try {
      const answer = await streamPlayground({
        agentId: agent.id, providerId: model.id, demoTemperature: temperature, messages,
      }, delta => {
        if (!request.signal.aborted) setPartial(text => (text ?? '') + delta);
      }, request.signal);
      if (request.signal.aborted) return;
      setTurns(previous => [...previous, { question, answer }]);
      setDraft('');
    } catch (reason) {
      if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not generate a Demo response.');
    } finally {
      if (active.current === request) {
        active.current = null;
        setPartial(undefined);
      }
    }
  }

  return <section className="panel conversation" aria-label="Conversation" onKeyDown={event => {
    if (event.key === 'Escape' && streaming && !event.nativeEvent.isComposing) stop(false);
  }}>
    <div className="panel-title">
      <div className="chat-identity">
        <span className="agent-symbol" style={{ color: agent.color }}><Icon name={agent.icon} size={21} /></span>
        <div><h2>{agent.name}</h2><p>{agent.description}</p></div>
      </div>
      <button className="secondary" onClick={() => stop(true)}><Icon name="refresh" size={16} />Reset chat</button>
    </div>
    <div ref={log} className="chat-log" role="log" aria-label="Chat messages" aria-busy={streaming} tabIndex={0}>
      {!turns.length && !streaming && <div className="chat-welcome">
        <span className="agent-symbol" style={{ color: agent.color }}><Icon name={agent.icon} size={39} /></span>
        <h2>Chat with {agent.name}</h2>
        <p>{agent.system}</p>
      </div>}
      {turns.map(({ question, answer }, index) => <div className="chat-turn" key={index}>
        <p className="chat-question">{question}</p>
        <p className="chat-answer">{answer.text}</p>
        <div className="chat-metrics">
          <span><Icon name="layers" size={15} />{answer.demoTokens.total} Demo tokens</span>
          <span>{answer.demoTokens.input} in · {answer.demoTokens.output} out</span>
          <span><Icon name="clock" size={15} />{answer.durationMs} ms</span>
        </div>
      </div>)}
      {streaming && <div className="chat-turn">
        <p className="chat-question">{draft.trim()}</p>
        <p className="chat-answer streaming">{partial}</p>
      </div>}
    </div>
    <div className="chat-controls">
      {error && <p className="error" role="alert">{error}</p>}
      <p className="chat-status" role="status">{streaming ? 'Generating a Demo response… Esc to cancel.' : notice}</p>
      <div className="chat-compose">
        <textarea ref={input} rows={2} aria-label="Message" placeholder={`Message ${agent.name}…`}
          spellCheck={false} autoComplete="off" autoCorrect="off" maxLength={playgroundLimits.characters}
          readOnly={streaming} value={streaming ? '' : draft}
          onChange={event => { setDraft(event.target.value); setNotice(''); setError(''); }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!event.repeat) void send();
            }
          }} />
        {streaming
          ? <button className="secondary" onClick={() => stop(false)}><Icon name="close" />Cancel</button>
          : <button className="primary" disabled={!draft.trim()} onClick={() => void send()}>Send<Icon name="arrow" /></button>}
      </div>
      <div className="chat-hints">
        <span>Enter to send · Shift + Enter for a new line</span>
        <span>{streaming ? 0 : draft.length} / {playgroundLimits.characters}</span>
      </div>
    </div>
  </section>;
}

export function Playground() {
  const [agent, setAgent] = useState<Agent>(agents[0]);
  const [model, setModel] = useState<Model>(providers.find(p => p.id === agent.providerId)!);
  const [temperature, setTemperature] = useState(0.5);
  const style = temperature < 1 / 3 ? 'Concrete check' : temperature < 2 / 3 ? 'Follow-up question' : 'Alternative approach';
  return <main className="container playground">
    <div className="page-title">
      <div><h1>Agent Playground</h1><p>Try a built-in agent in a private Demo chat. No workflow required.</p></div>
      <span className="demo">Demo only</span>
    </div>
    <div className="playground-layout">
      <section className="panel chat-settings" aria-label="Chat settings">
        <h2><Icon name="settings" />Chat settings</h2>
        <label>Agent
          <select value={agent.id} onChange={event => {
            const next = agents.find(a => a.id === event.target.value)!;
            setAgent(next);
            setModel(providers.find(p => p.id === next.providerId)!);
          }}>
            {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label>Demo model
          <select value={model.id} onChange={event => setModel(providers.find(p => p.id === event.target.value)!)}>
            {providers.map(p => <option key={p.id} value={p.id}>{p.model}</option>)}
          </select>
        </label>
        <p>Changing agent or model starts a new chat.</p>
        <div className="chat-temperature">
          <label htmlFor="demo-temperature">Demo temperature <strong>{temperature.toFixed(1)}</strong></label>
          <input type="range" id="demo-temperature" min={0} max={1} step={0.1} value={temperature}
            aria-valuetext={`${temperature.toFixed(1)} · ${style}`} onChange={event => setTemperature(event.target.valueAsNumber)} />
          <p>Simulated style · <b>{style}</b></p>
        </div>
        <div className="chat-privacy">
          <h3><Icon name="check" size={17} />Local simulation</h3>
          <p>Messages stay on this page. No Live calls, tools, charges or saved history.</p>
          <p>Context: last {contextTurns} turns.</p>
        </div>
      </section>
      <Conversation key={`${agent.id}/${model.id}`} agent={agent} model={model} temperature={temperature} />
    </div>
  </main>;
}
