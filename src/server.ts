import { app } from './app.js';
import { db } from './config/db.js';
import { env } from './config/env.js';
import { startSeatLockJob, stopSeatLockJob } from './jobs/seatLock.job.js';
import { closeLiveConnections } from './realtime/liveEvents.js';

startSeatLockJob();

const server = app.listen(env.PORT, () => {
  console.log(`Safar Backend running on http://localhost:${env.PORT} (${env.NODE_ENV})`);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}, shutting down gracefully...`);
  stopSeatLockJob();
  server.close(async () => {
    try {
      await db.close();
    } catch (err) {
      console.error('Error closing database pool:', err);
    }
    process.exit(0);
  });
  closeLiveConnections();
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
