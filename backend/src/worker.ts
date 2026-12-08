import { getEnv } from './config/env.js';
import { getLogger } from './config/logger.js';
import { closePool, checkDatabaseHealth } from './database/pool.js';
import { createIngestionWorker } from './workers/ingestion.worker.js';

async function startWorker(): Promise<void> {
  const env = getEnv();
  const logger = getLogger();

  await checkDatabaseHealth();
  const { worker, connection } = createIngestionWorker();
  await worker.waitUntilReady();

  logger.info(
    {
      nodeEnv: env.NODE_ENV,
      concurrency: env.WORKER_CONCURRENCY,
    },
    'Hybrid RAG ingestion worker started and connected to PostgreSQL and Redis',
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down ingestion worker gracefully');
    try {
      await worker.close();
      await connection.quit();
      await closePool();
      logger.info('Ingestion worker stopped cleanly');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'Error during ingestion worker shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

startWorker().catch((err) => {
  const logger = getLogger();
  logger.fatal({ err }, 'Failed to start ingestion worker');
  process.exit(1);
});
