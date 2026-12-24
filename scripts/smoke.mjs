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

const workflows = await get('/api/workflows');
assert.equal(workflows.status, 200);
assert.ok(Array.isArray(await workflows.json()), 'Expected the saved workflow list');
console.log('Workflow storage available');

assert.match(compose('ps', '--status=running', '--services'), /^worker$/m);
assert.match(compose('logs', '--no-color', 'worker'), /BullMQ worker connected/);
console.log('Worker running and connected to Redis');
