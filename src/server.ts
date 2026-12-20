import { createApp } from './app.js';
import { env } from './config/env.js';
import { startSeatLockJob } from './jobs/seatLock.job.js';

const app = createApp();

startSeatLockJob();

app.listen(env.PORT, () => {
  console.log(`Safar_Backend listening on http://localhost:${env.PORT}`);
});
