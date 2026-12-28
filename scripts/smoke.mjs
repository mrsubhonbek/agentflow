import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const origin = `http://127.0.0.1:${process.env.AGENTFLOW_PORT || 43180}`;
const get = (path) => fetch(origin + path, { signal: AbortSignal.timeout(5000), redirect: 'error' });
const compose = (...args) => execFileSync('docker', ['compose', ...args], { encoding: 'utf8' });

const page = await get('/');
assert.equal(page.status, 200);
const html = await page.text();
assert.match(html, /<title>AgentFlow<\/title>/);
const bundle = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
assert.ok(bundle, 'Missing web entry point');
const script = await get(bundle);
assert.equal(script.status, 200);
assert.match(script.headers.get('content-type'), /javascript/);
console.log('Web and React bundle available:', origin, bundle);

const health = await get('/api/health');
assert.equal(health.status, 200);
const report = await health.json();
assert.deepEqual(report, {
  status: 'ok',
  postgres: true,
  redis: true,
  runtime: { mode: 'demo', externalCalls: false },
});
console.log('API health:', report);

async function api(path) {
  const response = await get(`/api/${path}`);
  assert.equal(response.status, 200, path);
  return response.json();
}

const workflows = await api('workflows');
assert.ok(Array.isArray(workflows), 'Expected the saved workflow list');
const { demo, live } = await api('models');
assert.equal(live, false);
assert.equal(demo.readOnly, true);
for (const [group, count] of [['agents', 12], ['providers', 5], ['tools', 12]]) {
  const ids = demo[group].map(item => item.id);
  assert.equal(ids.length, count, group);
  assert.equal(new Set(ids).size, count, group);
  assert.ok(ids.every(id => id.startsWith('demo:')), group);
}
console.log('Read-only Demo catalog: 12 agents, 5 providers, 12 tools');

// Saved workflows may have been edited and example requests may already be decided.
const examples = await api('executions?examples=true');
const ids = new Set(examples.map(run => run.id));
assert.equal(examples.length, 180);
assert.equal(ids.size, 180);
assert.equal(new Set(examples.map(run => run.createdAt.slice(0, 10))).size, 30);
assert.ok(examples.every(run => run.example && !run.live));
const steps = examples.flatMap(run => run.usage);
assert.ok(steps.length && steps.every(step => step.demo && step.receipt === null));
const workflowIds = new Set(examples.map(run => run.workflowId));
assert.equal(workflowIds.size, 6);
for (const id of workflowIds) {
  assert.ok(workflows.some(item => item.id === id), id);
  assert.equal((await api(`workflows/${id}/graph`)).id, id);
}
const requests = await api('approvals?examples=true');
assert.ok(requests.length && requests.every(item => item.example && !item.live && ids.has(item.executionId)));
assert.ok((await api('executions')).every(run => !run.example && !ids.has(run.id)));
assert.ok((await api('approvals')).every(item => !item.example && !ids.has(item.executionId)));
console.log('6 saved Demo workflows, 180 examples over 30 days, separate user history and approvals');

assert.match(compose('ps', '--status=running', '--services'), /^worker$/m);
assert.match(compose('logs', '--no-color', 'worker'), /BullMQ worker connected/);
console.log('Worker running and connected to Redis');
