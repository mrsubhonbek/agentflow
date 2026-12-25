import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';

const port = Number(process.env.AGENTFLOW_PORT || 43180);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
const origin = `http://127.0.0.1:${port}`;
const health = await fetch(`${origin}/api/health`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
assert.equal(health.status, 200);
assert.deepEqual((await health.json()).runtime, { mode: 'demo', externalCalls: false });

async function exercise(page, mobile) {
  const errors = [];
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

  await page.goto(`${origin}/#workflows`);
  const name = `Parallel notes ${randomUUID().slice(0, 8)}`;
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
} finally {
  await browser.close();
}
