import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { pinoHttp } from 'pino-http';
import { getLogger } from '../config/logger.js';
import { httpRequestDurationSeconds } from '../config/metrics.js';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

export function createRequestLogger() {
  const logger = getLogger();
  return pinoHttp({
    logger,
    genReqId: (req) => {
      const headerId = req.headers['x-request-id'];
      const id = typeof headerId === 'string' && headerId.length > 0 ? headerId : randomUUID();
      (req as Request).requestId = id;
      return id;
    },
    customLogLevel: (_req, res, err) => {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url,
          remoteAddress: req.remoteAddress,
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  });
}

export function requestMetricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
    const route = req.route?.path
      ? `${req.baseUrl || ''}${String(req.route.path)}`
      : req.path || 'unknown';
    httpRequestDurationSeconds.observe(
      {
        method: req.method,
        route,
        status_code: String(res.statusCode),
      },
      durationSec,
    );
  });
  next();
}
