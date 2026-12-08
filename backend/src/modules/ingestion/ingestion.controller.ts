import type { NextFunction, Request, Response } from 'express';
import type { IngestionQueueClient } from '../../queues/ingestion.queue.js';
import { NotFoundError } from '../../utils/errors.js';

export class IngestionController {
  constructor(private readonly queue: IngestionQueueClient) {}

  getJob = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const status = await this.queue.getJobStatus(String(req.params.jobId));
      if (!status || status.data.tenantId !== req.user!.tenantId) {
        throw new NotFoundError('Ingestion job not found');
      }

      res.status(200).json({
        success: true,
        data: {
          jobId: status.jobId,
          documentId: status.data.documentId,
          state: status.state,
          progress: status.progress,
          attemptsMade: status.attemptsMade,
          failedReason: status.failedReason ?? null,
          timestamp: new Date(status.timestamp).toISOString(),
          processedOn: status.processedOn ? new Date(status.processedOn).toISOString() : null,
          finishedOn: status.finishedOn ? new Date(status.finishedOn).toISOString() : null,
        },
      });
    } catch (err) {
      next(err);
    }
  };

  getProgress = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const status = await this.queue.getJobStatus(String(req.params.jobId));
      if (!status || status.data.tenantId !== req.user!.tenantId) {
        throw new NotFoundError('Ingestion job not found');
      }

      const progress =
        typeof status.progress === 'number'
          ? { stage: status.state, percent: status.progress }
          : status.progress;

      res.status(200).json({
        success: true,
        data: {
          jobId: status.jobId,
          documentId: status.data.documentId,
          state: status.state,
          progress,
        },
      });
    } catch (err) {
      next(err);
    }
  };
}
