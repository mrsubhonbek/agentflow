import { readFileSync } from 'node:fs';
import { Queue, Worker } from 'bullmq';
import { Pool } from 'pg';
import { processExecution } from './execution';

const postgres = new Pool({
  host: 'postgres', database: 'agentflow', user: 'agentflow',
  password: readFileSync('/run/agentflow/db-password', 'utf8').trim(),
  connectionTimeoutMillis: 2500, statement_timeout: 5000,
});
postgres.on('error', () => console.error('PostgreSQL connection lost'));

const queue = new Queue('agentflow', { connection: { host: 'redis', maxRetriesPerRequest: 1 } });
queue.on('error', () => console.error('BullMQ delivery unavailable'));
const worker = new Worker<{ id: string }>('agentflow', async job => {
  const client = await postgres.connect();
  client.on('error', () => console.error('Execution connection lost'));
  try {
    await processExecution(client, job.data.id);
  } finally {
    client.release(true);
  }
}, {
  connection: { host: 'redis' }, concurrency: 4, lockDuration: 10000, stalledInterval: 3000,
});
worker.on('failed', job => console.error('Execution delivery failed', job?.id));
worker.on('error', () => console.error('BullMQ connection error'));

// A Redis job carries only the durable ID. Reconcile unfinished rows even after
// Redis data loss; jobId coalesces outstanding deliveries, PostgreSQL fences work.
let stopping = false;
let timer: ReturnType<typeof setTimeout>;
async function dispatch() {
  try {
    const { rows } = await postgres.query<{ id: string }>(
      `SELECT id FROM executions WHERE status IN ('queued','running') ORDER BY created_at`);
    if (rows.length) await queue.addBulk(rows.map(({ id }) => ({
      name: 'demo', data: { id },
      opts: { jobId: id, attempts: 3, backoff: { type: 'exponential', delay: 500 },
        removeOnComplete: true, removeOnFail: true },
    })));
  } catch {
    console.error('Execution dispatch unavailable; pending rows retained');
  } finally {
    if (!stopping) timer = setTimeout(dispatch, 750);
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    stopping = true;
    clearTimeout(timer);
    await worker.close();
    await queue.close();
    await postgres.end();
  });
}

worker.on('ready', () => console.log('BullMQ worker connected'));
void dispatch();
