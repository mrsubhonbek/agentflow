import { Worker } from 'bullmq';

// Connect both BullMQ clients without claiming jobs before a processor exists.
const worker = new Worker('agentflow', null, {
  connection: { host: 'redis' },
  autorun: false,
});
worker.on('error', () => console.error('BullMQ connection error'));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void worker.close());
}

worker.waitUntilReady().then(
  () => console.log('BullMQ worker connected'),
  async () => {
    console.error('BullMQ startup failed');
    process.exitCode = 1;
    await worker.close();
  },
);
