import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';

const port = Number(process.env.AGENTFLOW_PORT || 43180);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
const origin = `http://127.0.0.1:${port}`;
const health = await fetch(`${origin}/api/health`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
assert.equal(health.status, 200);
assert.deepEqual((await health.json()).runtime, { mode: 'demo', externalCalls: false });

// Exercise the saved graph, not a client-supplied binding. A generic "Live
// unavailable" response would not prove the Demo binding guard ran.
const workflows = await fetch(`${origin}/api/workflows`, { redirect: 'error' });
assert.equal(workflows.status, 200);
const support = (await workflows.json()).find(item => item.name === 'Support triage · Demo');
const denied = await fetch(`${origin}/api/workflows/${support.id}/executions`, {
  method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ live: true }), signal: AbortSignal.timeout(5000),
});
assert.equal(denied.status, 400);
assert.equal((await denied.json()).message, 'Demo bindings cannot run live.');
console.log('PASS API rejects Live for a graph with Demo bindings');

async function exercise(page, mobile) {
  const errors = [];
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push(`Unexpected request: ${route.request().url()}`);
    return route.abort();
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', r => {
    if (r.status() >= 400 || new URL(r.url()).origin !== origin) errors.push(`${r.status()} ${r.url()}`);
  });
  const press = locator => mobile ? locator.tap() : locator.click();
  const button = name => press(page.getByRole('button', { name, exact: true }));
  const link = name => press(page.getByRole('link', { name, exact: true }));
  const open = name => press(page.locator('.workflow').filter({ hasText: name }));
  const status = (scope, value) => page.locator(`${scope} .run-status[data-status="${value}"]`).waitFor();
  const row = id => page.locator(`.run-row[href="#executions/${id}"]`);
  const trace = label => page.locator('.trace-step').filter({ hasText: label });
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const field = palette.getByRole('combobox', { name: 'Search commands' });
  const opener = page.getByRole('button', { name: 'Command palette', exact: true });
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  async function commands(query = '') {
    if (mobile) await opener.tap();
    else await page.keyboard.press('Control+k');
    await field.waitFor();
    assert.ok(await focused(field));
    assert.equal(await field.inputValue(), '');
    await field.fill(query);
  }
  async function closePalette() {
    if (mobile) await button('Close command palette');
    else await page.keyboard.press('Escape');
    await palette.waitFor({ state: 'detached' });
  }
  async function localCommands() {
    await commands();
    assert.equal(await palette.getByRole('option').count(), 5);
    await closePalette();
  }
  async function selectCommand(query) {
    await commands(query);
    await palette.getByRole('option').waitFor();
    if (mobile) await palette.getByRole('option').tap();
    else await field.press('Enter');
  }

  await page.goto(`${origin}/#workflows`);
  const name = `Parallel notes ${randomUUID().slice(0, 8)}`;
  const create = page.getByRole('button', { name: 'New workflow', exact: true });
  await press(create);
  await page.getByLabel('Workflow name').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.ok(await focused(create));
  await button('New workflow');
  await page.getByLabel('Workflow name').fill(name);
  await button('Create workflow');
  await open(name);
  // Use the same accessible port selector on touch screens and desktops.
  async function add(type, text, ...inputs) {
    if (mobile) await button('Blocks');
    await press(page.locator(`.add-block[data-block="${type}"]`));
    if (mobile) await button('Inspector');
    if (text) await page.locator('.inspector textarea').fill(text);
    for (const label of inputs) await page.getByLabel('Add dependency').selectOption({ label });
    if (mobile) await button('Inspector');
  }
  await add('trigger', 'Atlas');
  await add('parallel', null, 'Trigger · out → in');
  await add('agent', 'Brief for {{input}}', 'Parallel · A → in');
  await add('llm', 'Checklist for {{input}}', 'Parallel · B → in');
  await add('merge', null, 'AI Agent · out → A', 'LLM · out → B');
  await add('output', '{{input.a.text}} / {{input.b.text}}', 'Merge · out → in');
  await button('Save');
  await page.getByText('Saved · Ready to run in Demo mode.').waitFor();
  await page.reload();
  await page.getByText('6 blocks · 6 connections').waitFor();
  await button('Run');
  await status('.console', 'completed');
  await page.locator('.run-log li[data-status="completed"]').filter({ hasText: /Output .*Brief for Atlas.*Checklist for Atlas/ }).waitFor();
  console.log('PASS create, wire, save, reload, run and merge', name);

  await link('Back to workflows');
  await open('Release brief · Demo');
  await page.getByText('11 blocks · 11 connections').waitFor();
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().resourceType() === 'eventsource'),
    button('Run'),
  ]);
  assert.match(response.headers()['content-type'], /^text\/event-stream/);
  await status('.console', 'waiting');
  const events = await page.locator('.run-log li').evaluateAll(rows =>
    rows.map(row => `${row.dataset.status} ${row.querySelector('span').textContent}`));
  function index(prefix) {
    const i = events.findIndex(event => event.startsWith(prefix));
    assert.notEqual(i, -1, prefix);
    return i;
  }
  const branches = ['Write brief', 'Check rollout'];
  const lastStart = Math.max(...branches.map(label => index(`running ${label}`)));
  for (const label of branches) {
    assert.ok(lastStart < index(`completed ${label}`));
    assert.ok(index(`completed ${label}`) < index('running Combine drafts'));
    assert.ok(events.filter(event => event.startsWith(`delta ${label}`)).length >= 2);
  }
  assert.ok(!events.some(event => event.startsWith('running Post update')));
  await link('Review');
  await page.locator('.workflow-message').getByText('Share the release brief and checklist in #releases?', { exact: true }).waitFor();
  const demoMode = 'Demo · Simulation only';
  await page.locator('.request-mode').getByText(demoMode).waitFor();
  await page.locator('.approvals footer').getByText(demoMode).waitFor();
  const first = page.url().split('/').at(-1);
  assert.ok(response.url().includes(`/executions/${first}/events`));
  await button('Approve');
  await status('.decision', 'approved');
  await page.locator('.decision summary').getByText(demoMode).waitFor();
  await press(page.locator('.decision summary'));
  await page.locator('.decision .request-mode').filter({ hasText: 'No external calls or charges' }).waitFor();
  await link(`Run ${first.slice(0, 8)}`);
  await status('.run-meta', 'completed');
  await press(trace('Post preview').locator('summary'));
  await trace('Post preview').locator('pre').filter({ hasText: /simulated MCP Tool.*#releases.*Atlas 2\.4.*airplane mode/ }).waitFor();
  console.log('PASS parallel branches, SSE deltas, approval and simulated result', first);

  await button('Rerun snapshot');
  await status('.run-meta', 'waiting');
  const second = page.url().split('/').at(-1);
  assert.notEqual(first, second);
  assert.equal(await page.locator('.decision-note').count(), 0);
  await trace('Post update').locator('[data-status="blocked"]').waitFor();
  await link('Review requests →');
  await button('Reject');
  await status('.decision', 'rejected');
  await page.locator('.decision summary').getByText(demoMode).waitFor();
  await link(`Run ${second.slice(0, 8)}`);
  await status('.run-meta', 'failed');
  await trace('Post update').locator('[data-status="blocked"]').waitFor();
  await trace('Post preview').locator('[data-status="blocked"]').waitFor();
  await press(page.locator('nav').getByText('Executions'));
  await row(first).locator('[data-status="completed"]').waitFor();
  await row(second).locator('[data-status="failed"]').waitFor();
  assert.match(await row(second).innerText(), /Rerun · Demo/);
  await press(row(first));
  await status('.decision-note', 'approved');
  await page.getByText('Simulation · No charges').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS fresh approval on rerun, rejection blocks tool and output, history preserved', second);

  const nav = name => press(page.locator('nav').getByText(name, { exact: true }));
  for (const [section, count] of [['Agents', 12], ['AI Providers', 5], ['MCP Tools', 12]]) {
    await nav(section);
    await page.getByRole('heading', { name: section, level: 1 }).waitFor();
    await page.locator('.builtins article').first().waitFor();
    assert.equal(await page.locator('.builtins article').count(), count);
    assert.equal(await page.locator('.builtins input, .builtins button').count(), 0);
  }
  // Both viewports share a fresh volume; desktop consumes two waiting examples.
  const waiting = mobile ? 4 : 6;
  const requests = [];
  const record = request => requests.push(new URL(request.url()).pathname);
  page.on('request', record);
  const [snapshot] = await Promise.all([
    page.waitForResponse(r => r.url() === `${origin}/api/dashboard?scope=examples`),
    nav('Dashboard'),
  ]);
  const data = await snapshot.json();
  const kpis = page.getByRole('region', { name: 'Run metrics' });
  await kpis.waitFor();
  // The seed ends two minutes before startup. Across UTC midnight the
  // first five examples can be outside the dashboard, but not Usage.
  const rolledOver = data.activity.at(-1).runs === 0;
  assert.equal(data.runs, rolledOver ? 175 : 180);
  if (!rolledOver) assert.equal(data.completed, mobile ? 154 : 153);
  assert.equal(data.waiting, waiting);
  const ms = Math.round(data.averageDurationMs);
  const average = ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.floor(ms / 1000) % 60} s`;
  assert.deepEqual(await kpis.locator('strong').allTextContents(),
    [String(data.runs), `${(data.successRate * 100).toFixed(1)}%`, average, String(waiting)]);
  await kpis.getByText(`${data.completed} completed`, { exact: false }).waitFor();
  await page.locator('.spend').getByText('Demo · Simulated costs').waitFor();
  assert.equal(await page.locator('.spend-total strong').innerText(), `$${data.costs.cost}`);
  const slider = page.getByRole('slider', { name: 'Activity by day' });
  await slider.press('Home');
  assert.match(await slider.getAttribute('aria-valuetext'), rolledOver ? /9 runs$/ : /5 runs$/);
  assert.equal(await page.locator('.cells i').count(), 720);
  await page.getByLabel('Heatmap date').selectOption('0');
  await page.getByLabel('Heatmap hour UTC').selectOption('0');
  assert.match(await page.locator('.heat output').innerText(), new RegExp(`^${data.activity[0].hours[0]} runs?$`));
  page.off('request', record);
  assert.ok(!requests.some(path => ['/api/executions', '/api/approvals'].includes(path)));
  // The compact summary intentionally omits tokens; keep the exact AF11
  // token and cost checks on the linked, scoped usage page.
  await press(page.locator('.spend').getByRole('link', { name: 'Usage & Costs' }));
  const metrics = page.getByRole('region', { name: 'Demo · Simulated costs' });
  await metrics.waitFor();
  assert.deepEqual(await metrics.locator('strong').allTextContents(),
    ['180', mobile ? '154' : '153', '81,867', '$0.139617']);
  await metrics.getByText(`${waiting} waiting`, { exact: false }).waitFor();
  await nav('Dashboard');
  await kpis.waitFor();
  console.log('PASS compact dashboard, daily chart, heatmap and linked AF11 totals');
  await link('View executions');
  async function decideExample(workflow, action, decision, result) {
    await button('Demo examples');
    await page.getByLabel('Example status').selectOption('waiting');
    await press(page.locator('.run-row').filter({ hasText: workflow }).first());
    await status('.run-meta', 'waiting');
    await page.getByText('Demo example', { exact: true }).waitFor();
    const id = page.url().split('/').at(-1);
    await link('Review requests →');
    await page.locator('.request-mode').getByText(demoMode).waitFor();
    await button(action);
    await status('.decision', decision);
    await press(page.locator(`.page-title a[href="#executions/${id}"]`));
    await status('.run-meta', result);
    await status('.decision-note', decision);
    return id;
  }
  await decideExample('Team planning · Demo', 'Reject', 'rejected', 'failed');
  await nav('Executions');
  const example = await decideExample(support.name, 'Approve', 'approved', 'completed');
  await nav('Approvals');
  await page.getByRole('button', { name: `Demo examples · ${waiting - 2}` }).waitFor();
  const saved = page.locator('.decision').filter({ has: page.locator(`a[href="#executions/${example}"]`) });
  await press(saved.locator('summary'));
  await press(saved.getByRole('link'));
  await status('.decision-note', 'approved');
  await button('Rerun snapshot');
  await status('.run-meta', 'waiting');
  const rerun = page.url().split('/').at(-1);
  assert.notEqual(rerun, example);
  await page.locator(`.run-meta a[href="#executions/${example}"]`).waitFor();
  await page.getByText('My run · Demo', { exact: true }).waitFor();
  assert.equal(await page.locator('.decision-note').count(), 0);
  await link('Review requests →');
  await button('Reject');
  await status('.decision', 'rejected');
  await link(`Run ${rerun.slice(0, 8)}`);
  await status('.run-meta', 'failed');
  await nav('Executions');
  await button('My runs');
  await row(rerun).locator('[data-status="failed"]').waitFor();
  assert.equal(await row(example).count(), 0);
  await nav('Usage & Costs');
  await metrics.getByText(`${waiting - 2} waiting`, { exact: false }).waitFor();
  await button('My Demo');
  await page.locator(`.usage-run[href="#executions/${rerun}"]`).waitFor();
  await button('Live');
  await page.getByText('No live model steps', { exact: true }).waitFor();
  assert.equal(await page.locator('.metrics strong').first().innerText(), '0');
  assert.deepEqual(errors, []);
  console.log('PASS catalog, example decisions, independent Demo rerun and usage scopes', example, rerun);

  const list = async () => (await fetch(`${origin}/api/workflows`)).json();
  const template = async () => (await fetch(`${origin}/api/templates/pull-request-summary`)).json();
  const original = await template();
  const before = await list();
  await nav('Templates');
  await page.getByText('16 templates', { exact: true }).waitFor();
  const search = page.getByRole('searchbox');
  await search.fill('no matching template');
  await button('Clear filters');
  assert.equal(await search.inputValue(), '');
  assert.ok(await focused(search));
  await search.fill('REVIEW');
  await button('Development');
  await page.getByText('2 templates', { exact: true }).waitFor();
  if (!mobile) {
    const card = page.getByRole('button', { name: 'Preview Code Review' });
    await card.press('Enter');
    await page.getByRole('dialog').locator('.block').first().waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    assert.ok(await card.evaluate(element => element === document.activeElement));
  }
  await button('Preview Pull Request Summary');
  const preview = page.getByRole('dialog');
  await preview.locator('.react-flow__edge').nth(original.graph.edges.length - 1).waitFor({ state: 'attached' });
  const lengths = await preview.locator('.react-flow__edge-path').evaluateAll(paths => paths.map(path => path.getTotalLength()));
  assert.equal(lengths.length, original.graph.edges.length);
  assert.ok(lengths.every(length => length > 0));
  assert.equal(await preview.locator('.block').count(), original.graph.nodes.length);
  assert.equal(await preview.locator('.draggable, .connectable, .react-flow__controls').count(), 0);
  assert.deepEqual(await list(), before);
  const [copy] = await Promise.all([
    page.waitForResponse(r => r.url() === `${origin}/api/templates/${original.id}/use`),
    button('Use template'),
  ]);
  assert.equal(copy.request().postData(), '{}');
  assert.equal(copy.status(), 201);
  const created = await copy.json();
  await page.getByRole('heading', { name: original.name, level: 1 }).waitFor();
  assert.equal(page.url(), `${origin}/#workflows/${created.id}`);
  assert.equal((await list()).length, before.length + 1);
  assert.ok(!before.some(item => item.id === created.id));
  await press(page.locator('.canvas .block[data-block="trigger"]'));
  if (mobile) await button('Inspector');
  const input = page.getByLabel('Sample input');
  const sample = JSON.parse(await input.inputValue());
  sample.change = name;
  await input.fill(JSON.stringify(sample));
  const editorUrl = page.url();
  page.once('dialog', dialog => dialog.dismiss());
  await page.evaluate(() => { location.hash = 'templates'; });
  await page.waitForURL(editorUrl);
  assert.equal(await input.inputValue(), JSON.stringify(sample));
  if (mobile) await button('Inspector');
  await button('Save');
  await page.getByText('Saved · Ready to run in Demo mode.').waitFor();
  await page.reload();
  await button('Run');
  await status('.console', 'completed');
  await page.locator('.run-log li[data-status="completed"]').filter({ hasText: 'Reviewer brief' }).filter({ hasText: name }).waitFor();
  assert.deepEqual(await template(), original);
  assert.deepEqual(errors, []);
  console.log('PASS template search, category, preview, independent copy, edit, save, reload, run', created.id);

  await link('Back to workflows');
  await page.getByText('Built-in Demo · 6').waitFor();
  const chatRequests = [];
  page.on('request', request => chatRequests.push(request.url()));
  await nav('Playground');
  await page.getByRole('heading', { name: 'Agent Playground' }).waitFor();
  await localCommands();
  const agent = page.getByRole('combobox', { name: 'Agent' });
  const model = page.getByRole('combobox', { name: 'Demo model' });
  assert.equal(await agent.locator('option').count(), 12);
  assert.equal(await model.locator('option').count(), 5);
  await agent.selectOption({ label: 'Orion' });
  assert.equal(await model.inputValue(), 'demo:provider:ollama');
  await model.selectOption({ label: 'Demo Gemini' });
  await page.getByRole('slider').press('End');
  const message = page.getByRole('textbox', { name: 'Message' });
  const send = async text => {
    await message.fill(text);
    if (mobile) await button('Send');
    else await message.press('Enter');
  };
  const answers = page.locator('.chat-answer');
  const chatMetrics = page.locator('.chat-metrics');
  await send('[25,50,75]');
  await chatMetrics.first().waitFor();
  assert.match(await answers.first().innerText(), /Orion · Demo Gemini.*mean 50[\s\S]*competing explanations/);
  assert.match(await chatMetrics.first().innerText(), /\d+ Demo tokens[\s\S]*\d+ ms/);
  await send('What was the mean?');
  await chatMetrics.nth(1).waitFor();
  assert.match(await answers.nth(1).innerText(), /What was the mean\? — \[25,50,75\].*mean 50/);
  await send('Cancel this turn '.repeat(15));
  await page.locator('.chat-answer.streaming').filter({ hasText: 'Orion' }).waitFor();
  await button('Cancel');
  assert.equal(await answers.count(), 2);
  await button('Reset chat');
  assert.equal(await message.inputValue(), '');
  await send('Fresh conversation · Привет');
  await chatMetrics.first().waitFor();
  assert.equal(await answers.count(), 1);
  assert.match(await answers.innerText(), /No numeric series supplied/);
  assert.doesNotMatch(await answers.innerText(), /Previous reply|Cancel this|25,50,75/);
  assert.deepEqual(chatRequests, []);
  assert.deepEqual(errors, []);
  console.log('PASS local Playground, model and temperature, context, streaming, cancel, reset, no requests');

  // Change only our new template copy, after its run. Replay must never read
  // the changed workflow, subscribe to live events, or dispatch another action.
  const api = async path => {
    const response = await fetch(`${origin}/api/${path}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  const runs = await api('executions');
  const savedRun = runs.find(run => run.workflowId === created.id);
  const graphPath = `workflows/${created.id}/graph`;
  const { graph } = await api(graphPath);
  const trigger = graph.nodes.find(n => n.type === 'trigger');
  const oldLabel = trigger.data.label;
  trigger.data.label = 'Changed after execution';
  const edit = await fetch(`${origin}/api/${graphPath}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(graph),
  });
  assert.equal(edit.status, 200);
  assert.deepEqual((await api(graphPath)).graph, graph);
  const details = await Promise.all([first, second, savedRun.id].map(id => api(`executions/${id}`)));
  const [approved, rejected, historical] = details;
  const replayRequests = [];
  const capture = request => replayRequests.push(`${request.method()} ${request.url()}`);
  const timeline = page.getByRole('slider', { name: 'Replay time' });
  const inspect = page.getByLabel('Inspect node');
  const panel = page.locator('.replay-inspect');
  async function replay(run) {
    await nav('Executions');
    await press(row(run.id));
    await status('.run-meta', run.status);
    page.on('request', capture);
    await link('Replay');
    await page.getByRole('heading', { name: 'Execution Replay' }).waitFor();
    await page.locator('.replay .block').first().waitFor();
    assert.equal(await page.locator('.replay .block').count(), run.graph.nodes.length);
    assert.equal(await page.locator('.replay .react-flow__node.draggable, .replay .connectable').count(), 0);
    assert.equal(await timeline.inputValue(), '0');
  }
  function readOnly(run) {
    page.off('request', capture);
    assert.deepEqual(replayRequests.splice(0), [`GET ${origin}/api/executions/${run.id}`]);
  }
  const seek = event => timeline.fill(String(Date.parse(event.at) - Date.parse(approved.createdAt)));
  await replay(approved);
  await localCommands();
  await button('0.5x');
  await button('Play');
  await status('.replay-player', 'running');
  await button('Pause');
  const paused = await timeline.inputValue();
  assert.ok(Number(paused) > 0);
  await button('2x');
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 150)));
  assert.equal(await timeline.inputValue(), paused);
  await seek(approved.events.filter(e => ['brief', 'check'].includes(e.nodeId) && e.status === 'running').at(-1));
  await page.locator('.replay .step-running').nth(1).waitFor();
  assert.equal(await page.locator('.replay .react-flow__edge.animated').count(), 2);
  await button('Write brief');
  assert.equal(await inspect.inputValue(), 'brief');
  assert.match(await panel.innerText(), /Atlas/);
  await seek(approved.events.find(e => e.nodeId === 'brief' && e.status === 'delta'));
  await panel.getByText('Streaming', { exact: true }).waitFor();
  await seek(approved.events.find(e => e.nodeId === null && e.status === 'waiting'));
  await status('.replay-player', 'waiting');
  await inspect.selectOption('review');
  assert.match(await panel.innerText(), /Share the release brief/);
  assert.doesNotMatch(await panel.innerText(), /approved|Decision/i);
  await button('Next event');
  await status('.replay-inspect', 'approved');
  await button('Previous event');
  await status('.replay-inspect', 'waiting');
  await button('4x');
  await button('Play');
  await status('.replay-player', 'completed');
  await page.getByRole('button', { name: 'Play', exact: true }).waitFor();
  assert.equal(await timeline.inputValue(), await timeline.getAttribute('max'));
  assert.match(await panel.innerText(), /Decision\s+approved/);
  await inspect.selectOption('sent');
  assert.match(await panel.innerText(), /airplane mode/);
  await timeline.press('Home');
  await status('.replay-inspect', 'pending');
  assert.doesNotMatch(await panel.innerText(), /airplane mode/);
  readOnly(approved);
  await replay(rejected);
  await timeline.press('End');
  await status('.replay-player', 'failed');
  await inspect.selectOption('review');
  assert.match(await panel.innerText(), /Decision\s+rejected[\s\S]*Rejected by reviewer/);
  await inspect.selectOption('post');
  await status('.replay-inspect', 'blocked');
  readOnly(rejected);
  await replay(historical);
  assert.equal(await page.locator('.replay .block[data-block="trigger"] strong').innerText(), oldLabel);
  await timeline.press('End');
  assert.doesNotMatch(await page.locator('.replay').innerText(), /Changed after execution/);
  readOnly(historical);
  assert.deepEqual(await api('executions'), runs);
  for (const run of details) assert.deepEqual(await api(`executions/${run.id}`), run);
  assert.deepEqual(await api(graphPath), await edit.json());
  assert.deepEqual(errors, []);
  console.log('PASS read-only Replay, timing, parallel streams, approval, rejection, original snapshot and unchanged history');

  await nav('Workflows');
  const notifications = await api('notifications');
  const unread = notifications.filter(item => !item.historical).length;
  const bell = page.getByRole('button', { name: /^Notifications,/ });
  const count = n => page.getByRole('button', { name: `Notifications, ${n} unread`, exact: true }).waitFor();
  const center = page.getByRole('dialog', { name: 'Notifications' });
  const show = async () => {
    if (mobile) await bell.tap();
    else await bell.press('Enter');
    await center.waitFor();
  };
  await count(unread);
  await show();
  assert.ok(await center.getByRole('button', { name: 'Close notifications' }).evaluate(el => el === document.activeElement));
  const visible = await center.locator('li').evaluateAll(rows => rows.map(item => [
    item.dataset.kind, item.querySelector('a').hash, item.querySelector('time').dateTime, item.dataset.read,
  ]));
  assert.deepEqual(visible, notifications.slice(0, 25).map(item => [
    item.type, `#${item.type === 'approval_required' ? 'approvals' : 'executions'}/${item.executionId}`,
    item.at, String(item.historical),
  ]));
  await press(center.getByRole('button', { name: 'Mark as read' }).first());
  await center.getByText(`${unread - 1} unread`, { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await center.waitFor({ state: 'detached' });
  assert.ok(await bell.evaluate(el => el === document.activeElement));
  await page.reload();
  await count(unread - 1);
  let offline = true;
  await page.route(`${origin}/api/notifications`, route => offline ? route.abort() : route.continue());
  await show();
  await center.getByRole('alert').waitFor();
  assert.equal(await center.locator('li').count(), visible.length);
  offline = false;
  await button('Retry');
  await center.getByRole('alert').waitFor({ state: 'detached' });
  await button('Mark all as read');
  await page.reload();
  await count(0);
  await show();
  await press(center.locator(`a[href="#approvals/${first}"]`).first());
  await page.waitForURL(`${origin}/#approvals/${first}`);
  await status('.decision', 'approved');
  await show();
  await press(center.locator(`a[href="#executions/${savedRun.id}"]`).first());
  await status('.run-meta', 'completed');
  assert.equal(page.url(), `${origin}/#executions/${savedRun.id}`);
  assert.deepEqual(await api('notifications'), notifications);
  assert.deepEqual(errors, []);
  console.log('PASS notifications, keyboard and touch, read persistence, retry, approval and execution links');

  // Demo CI never contacts a provider. Simulate only its safe feed entry
  // (delivered twice) while editing our own copy, leaving the server untouched.
  await link('Open workflow');
  await press(page.locator('.canvas .block[data-block="trigger"]'));
  if (mobile) await button('Inspector');
  await input.fill('Unsaved draft');
  await count(0);
  await page.evaluate(id => {
    const fetch = window.fetch.bind(window);
    const item = { id: `${id}:999`, executionId: id, seq: 999, type: 'provider_connection_failed',
      source: 'live', at: new Date().toISOString(), historical: false };
    window.fetch = async (path, options) => {
      const response = await fetch(path, options);
      if (path !== '/api/notifications') return response;
      return Response.json([item, item, ...await response.json()]);
    };
  }, second);
  await count(1);
  await show();
  const providerLink = center.locator(`a[href="#executions/${second}"]`).filter({ hasText: 'Provider connection failed' });
  assert.equal(await providerLink.count(), 1);
  assert.match(await providerLink.innerText(), /Live · Run/);
  page.once('dialog', dialog => dialog.dismiss());
  await press(providerLink);
  await page.waitForURL(editorUrl);
  assert.equal(await input.inputValue(), 'Unsaved draft');
  assert.deepEqual((await api(graphPath)).graph, graph);
  assert.deepEqual(errors, []);
  console.log('PASS notification polling, duplicate provider event and editor draft guard');

  const writes = [];
  page.on('request', request => {
    if (request.method() !== 'GET') writes.push(new URL(request.url()).pathname);
  });
  await input.press('Control+k');
  assert.equal(await palette.count(), 0);
  await press(opener);
  await field.fill(created.id);
  await palette.getByRole('option').waitFor();
  await field.press('Enter');
  await palette.getByText('Save your workflow changes before running in Demo.').waitFor();
  await closePalette();
  assert.ok(await focused(opener));
  page.once('dialog', dialog => dialog.dismiss());
  await selectCommand('templates');
  await page.waitForURL(editorUrl);
  assert.equal(await input.inputValue(), 'Unsaved draft');
  assert.deepEqual((await api(graphPath)).graph, graph);
  page.once('dialog', dialog => dialog.accept());
  await selectCommand('templates');
  await search.waitFor();
  await selectCommand('  EXECU  open ');
  await row(savedRun.id).waitFor();
  await selectCommand('settings');
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  console.log('PASS palette input exclusion, dirty run guard, discard cancellation and navigation');

  let unavailable = true;
  await page.route(`${origin}/api/workflows`, route => unavailable ? route.abort() : route.continue());
  await commands('no such command');
  await palette.getByRole('alert').waitFor();
  await field.press('Enter');
  unavailable = false;
  await button('Retry');
  await palette.getByRole('alert').waitFor({ state: 'detached' });
  await palette.getByText('No matching commands.').waitFor();
  await field.fill('create');
  await field.press('ArrowUp');
  const selected = palette.locator('[aria-selected=true]');
  assert.match(await selected.innerText(), /Create agent/);
  await field.press('ArrowDown');
  assert.match(await selected.innerText(), /Create workflow/);
  await field.press('Enter');
  await page.getByLabel('Workflow name').fill('Do not save');
  await page.getByRole('button', { name: 'Cancel' }).press('Control+k');
  assert.equal(await palette.count(), 0);
  await button('Cancel');
  await selectCommand('agent create');
  await page.getByText('Configure a provider and model first.').waitFor();
  assert.deepEqual(writes, []);
  await selectCommand('create workflow');
  await page.getByLabel('Workflow name').fill(original.name);
  await button('Create workflow');
  await page.waitForURL(`${origin}/#workflows`);
  const recent = (await list()).slice(0, 4).filter(item => item.name === original.name);
  assert.ok(recent.length >= 2);
  await commands(`run ${original.name}`);
  const ids = palette.locator('code');
  await ids.nth(1).waitFor();
  assert.deepEqual(await ids.allTextContents(), recent.map(item => item.id));
  const chosen = palette.getByRole('option').filter({ hasText: created.id });
  page.once('dialog', dialog => dialog.dismiss());
  await press(chosen);
  await palette.locator('[role=option]:enabled').first().waitFor();
  assert.deepEqual(writes, ['/api/workflows']);
  assert.deepEqual(await api('executions'), runs);
  await field.fill(created.id);
  let confirmation;
  page.once('dialog', dialog => {
    confirmation = dialog.message();
    return dialog.accept();
  });
  const [started] = await Promise.all([
    page.waitForResponse(r => r.url() === `${origin}/api/workflows/${created.id}/executions`),
    mobile ? chosen.tap() : field.press('Enter'),
  ]);
  assert.ok(confirmation.includes(created.id) && confirmation.includes('Demo'));
  assert.deepEqual(JSON.parse(started.request().postData()), { graph });
  const dispatched = await started.json();
  await status('.run-meta', 'completed');
  assert.equal(page.url(), `${origin}/#executions/${dispatched.id}`);
  assert.equal(dispatched.live, false);
  assert.deepEqual(writes, ['/api/workflows', `/api/workflows/${created.id}/executions`]);
  assert.deepEqual(errors, []);
  console.log('PASS command search, retry, keyboard and touch, native forms, duplicate names, cancel and saved Demo launch');
}

async function narrowScreen(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).origin !== origin || request.method() !== 'GET') errors.push(request.url());
  });
  const nav = async hash => {
    await page.locator(`nav a[href="#${hash}"]`).tap();
    await page.locator(`nav a[aria-current="page"][href="#${hash}"]`).waitFor();
    assert.equal(await page.locator('nav [aria-current]').count(), 1);
  };
  const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.goto(`${origin}/#executions`);
  await page.locator('.run-row').first().waitFor();
  assert.ok(await page.locator('.run-row strong, .run-row small').evaluateAll(nodes =>
    nodes.every(node => node.scrollWidth <= node.clientWidth)));
  await fits();
  await page.getByLabel('Example status').selectOption('queued');
  await page.getByText('No matching runs.').waitFor();
  await nav('workflows');
  const details = page.getByRole('button', { name: /^Details for / }).first();
  await details.press('Enter');
  await page.getByRole('dialog').waitFor();
  await fits();
  await page.getByRole('button', { name: 'Close', exact: true }).tap();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.ok(await details.evaluate(el => el === document.activeElement));

  let unavailable = true;
  await page.route(`${origin}/api/templates`, route => unavailable ? route.abort() : route.continue());
  await nav('templates');
  const retry = page.getByRole('alert').getByRole('button', { name: 'Retry' });
  await retry.waitFor();
  assert.ok(await retry.evaluate(el => el.offsetHeight >= 44 && el.offsetWidth >= 44));
  await fits();
  unavailable = false;
  await retry.tap();
  await page.getByText('16 templates', { exact: true }).waitFor();
  assert.ok(await page.getByRole('searchbox').evaluate(el => el === document.activeElement));
  await fits();
  await nav('usage');
  await page.getByRole('button', { name: 'Live', exact: true }).tap();
  await page.getByText('No live model steps').waitFor();
  await fits();
  assert.deepEqual(errors, []);
  console.log('PASS narrow navigation, readable runs, focus return, empty filter and touch retry');
}

const browser = await chromium.launch();
try {
  for (const mobile of [false, true]) {
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    console.log('Chromium', browser.version(), viewport);
    const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile });
    await exercise(page, mobile);
    await page.close();
  }
  const narrow = await browser.newPage({ viewport: { width: 320, height: 780 }, isMobile: true, hasTouch: true });
  await narrowScreen(narrow);
  await narrow.close();
} finally {
  await browser.close();
}
